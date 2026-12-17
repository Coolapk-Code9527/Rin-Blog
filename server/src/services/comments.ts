import { desc, eq, and, isNull, sql } from "drizzle-orm";
import Elysia, { t } from "elysia";
import type { DB } from "../_worker";
import type { Env } from "../db/db";
import { comments, feeds, users } from "../db/schema";
import { setup } from "../setup";
import { ServerConfig, ClientConfig, PublicCache } from "../utils/cache";
import { Config } from "../utils/config";
import { getDB, getEnv } from "../utils/di";
import { notify } from "../utils/webhook";
import { safeParseId, validateStringLength, validateEmail, createSafeErrorResponse } from "../utils/validation";
import { validateCommentParent, PARENT_VALIDATION_MESSAGES } from "../utils/comment-parent";
import { buildCommentTree } from "../utils/public-pages";
import { maybeAutoCommentReply } from "./ai";
import { commentClientIp, commentRateLimiter } from "../utils/comment-rate-limit";

// 匿名评论时使用的系统用户ID，通常是第一个用户
const ANONYMOUS_USER_ID = 1;

// parent_id 外键兜底：校验与插入之间父评论被删时 FK 报错，转 400 而非 500
function isForeignKeyError(e: any): boolean {
    return typeof e?.message === 'string' && /FOREIGN KEY constraint failed/i.test(e.message);
}

export function CommentService() {
    const db: DB = getDB();
    const env: Env = getEnv();
    return new Elysia({ aot: false })
        .use(setup())
        .group('/feed/comment', (group) =>
            group
                .get('/:feed', async ({ params: { feed }, admin, set, query }) => {
                    // 检查评论功能是否启用
                    const commentEnabled = await ClientConfig().getOrDefault('comment.enabled', true);
                    if (!commentEnabled) {
                        return [];
                    }

                    // 安全的feed ID解析
                    const parseResult = safeParseId(feed);
                    if (!parseResult.success) {
                        set.status = 400;
                        return `Invalid feed ID: ${parseResult.error}`;
                    }
                    const feedId = parseResult.value!;
                    // 文章可见性：草稿/未列出文章的评论非管理员不可见（限列，不拉正文）
                    const feedRecord = await db.query.feeds.findFirst({
                        where: eq(feeds.id, feedId),
                        columns: { id: true, draft: true, listed: true },
                    });
                    if (!feedRecord) {
                        set.status = 404;
                        return 'Feed not found';
                    }
                    if (!admin && (feedRecord.draft !== 0 || feedRecord.listed !== 1)) {
                        set.status = 403;
                        return 'Permission denied';
                    }
                    try {
                        const processRows = (rows: any[]) => rows.map((comment) => {
                            if (comment.nickname) {
                                return {
                                    ...comment,
                                    nickname: comment.nickname.split('|')[0],
                                    userId: undefined,
                                    user: undefined,
                                };
                            }
                            return comment;
                        });
                        // 带分页参数：SQL 根分页（结构批）。旧实现全量拉评论
                        // （含正文+作者 join）进内存建树再切页，成本随评论
                        // 总量线性增长。现根评论在 SQL 分页（走
                        // idx_comments_feed_status_parent_created），只递归
                        // 取当页根的子树，限列返回。根口径：parent 为空，或
                        // 父评论不可见（待审/跨文章/已删的孤儿提升为根，
                        // 与旧建树语义一致）；深回复留在子树内不提升。
                        if (query?.page !== undefined || query?.limit !== undefined) {
                            const page = Math.max(1, Math.floor(query.page || 1));
                            const limit = Math.max(1, Math.min(50, Math.floor(query.limit || 5)));
                            const visible = admin ? sql`1 = 1` : sql`c.status = 'published'`;
                            const visibleParent = admin ? sql`1 = 1` : sql`p.status = 'published'`;
                            const rootCond = sql`(c.parent_id IS NULL OR NOT EXISTS (
                                SELECT 1 FROM comments p
                                WHERE p.id = c.parent_id AND p.feed_id = c.feed_id
                                  AND ${visibleParent}))`;
                            const [countRows, rootRows] = await Promise.all([
                                (db as any).all(sql`
                                    SELECT COUNT(*) AS total,
                                           COALESCE(SUM(CASE WHEN ${rootCond} THEN 1 ELSE 0 END), 0) AS roots
                                    FROM comments c
                                    WHERE c.feed_id = ${feedId} AND ${visible}`),
                                (db as any).all(sql`
                                    SELECT c.id FROM comments c
                                    WHERE c.feed_id = ${feedId} AND ${visible} AND ${rootCond}
                                    ORDER BY c.created_at DESC, c.id DESC
                                    LIMIT ${limit} OFFSET ${(page - 1) * limit}`),
                            ]);
                            const total = Number(countRows[0]?.total) || 0;
                            const size = Number(countRows[0]?.roots) || 0;
                            const rootIds = rootRows.map((r: any) => Number(r.id));
                            let tree: any[] = [];
                            if (rootIds.length) {
                                const rows = await (db as any).all(sql`
                                    WITH RECURSIVE tree(id) AS (
                                        SELECT id FROM comments
                                        WHERE id IN (${sql.join(rootIds.map((id: number) => sql`${id}`), sql`, `)})
                                        UNION
                                        SELECT c.id FROM comments c
                                        JOIN tree t ON c.parent_id = t.id
                                        WHERE c.feed_id = ${feedId}
                                          AND (${admin ? 1 : 0} = 1 OR c.status = 'published')
                                    )
                                    SELECT c.id, c.user_id AS userId, c.parent_id AS parentId,
                                           c.nickname, c.status, c.source, c.content,
                                           c.created_at AS createdAtSec,
                                           u.id AS authorId, u.username, u.avatar, u.permission
                                    FROM comments c
                                    LEFT JOIN users u ON u.id = c.user_id
                                    WHERE c.id IN (SELECT id FROM tree)
                                    ORDER BY c.created_at ASC, c.id ASC`);
                                const shaped = rows.map((r: any) => {
                                    const { createdAtSec, authorId, username, avatar, permission, ...rest } = r;
                                    return {
                                        ...rest,
                                        createdAt: new Date(Number(createdAtSec) * 1000),
                                        user: authorId == null ? null
                                            : { id: authorId, username, avatar, permission },
                                    };
                                });
                                tree = buildCommentTree(processRows(shaped) as any, { maxDepth: Infinity });
                            }
                            return {
                                data: tree,
                                size, // 根评论总数（分页口径）
                                total, // 全部可见评论数（含回复）
                                page,
                                limit,
                                hasNext: page * limit < size,
                            };
                        }
                        // 无分页参数：保持旧数组形态兼容（全量建树），但限列
                        const all_comments = await db.query.comments.findMany({
                            // AI 待审草稿（status=pending）仅管理员可见，访客只见已发布
                            where: admin ? eq(comments.feedId, feedId)
                                : and(eq(comments.feedId, feedId), eq(comments.status, "published")),
                            columns: {
                                id: true, userId: true, parentId: true, nickname: true,
                                status: true, source: true, content: true, createdAt: true,
                            },
                            with: {
                                user: {
                                    columns: { id: true, username: true, avatar: true, permission: true }
                                }
                            },
                            orderBy: [comments.createdAt],
                        });
                        return buildCommentTree(processRows(all_comments as any[]) as any);
                    } catch (error: any) {
                        console.error("Error fetching comments:", error);
                        set.status = 500;
                        return 'Failed to fetch comments';
                    }
                }, {
                    query: t.Object({
                        page: t.Optional(t.Numeric()),
                        limit: t.Optional(t.Numeric())
                    })
                })
                .post('/:feed', async ({ uid, admin, set, headers, params: { feed }, body: { content, nickname, isAnonymous, email, parentId } }) => {
                    // 检查评论功能是否启用
                    const commentEnabled = await ClientConfig().getOrDefault('comment.enabled', true);
                    if (!commentEnabled) {
                        set.status = 403;
                        return 'Comment feature is disabled';
                    }

                    // 验证输入参数
                    const contentValidation = validateStringLength(content, 1, 500);
                    if (!contentValidation.valid) {
                        set.status = 400;
                        return contentValidation.error;
                    }

                    if (nickname) {
                        const nicknameValidation = validateStringLength(nickname, 1, 50);
                        if (!nicknameValidation.valid) {
                            set.status = 400;
                            return `Invalid nickname: ${nicknameValidation.error}`;
                        }
                    }

                    if (email) {
                        const emailValidation = validateEmail(email);
                        if (!emailValidation.valid) {
                            set.status = 400;
                            return emailValidation.error;
                        }
                    }

                    // 安全的feed ID解析
                    const feedParseResult = safeParseId(feed);
                    if (!feedParseResult.success) {
                        set.status = 400;
                        return `Invalid feed ID: ${feedParseResult.error}`;
                    }
                    const feedId = feedParseResult.value!;
                    const exist = await db.query.feeds.findFirst({
                        where: eq(feeds.id, feedId),
                        columns: { id: true, title: true, draft: true, listed: true },
                    });
                    if (!exist) {
                        set.status = 400;
                        return 'Feed not found';
                    }
                    if (!admin && (exist.draft !== 0 || exist.listed !== 1)) {
                        set.status = 403;
                        return 'Permission denied';
                    }

                    // 限流（防灾批）：非管理员按 IP+feed 与 IP 全站双桶滑动窗，
                    // 在父评论校验/落库前拦截，刷量不烧 D1 写；管理员豁免
                    if (!admin) {
                        const verdict = commentRateLimiter.check(commentClientIp(headers), feedId);
                        if (!verdict.allowed) {
                            set.status = 429;
                            set.headers['Retry-After'] = String(verdict.retryAfterSec);
                            return 'Too many comments, please try again later';
                        }
                    }

                    try {
                        // parent_id 校验（匿名/登录共用）：父评论必须存在、同文章、父链无环，
                        // 否则拒绝插入，防跨文章挂载与不可见幽灵回复（2026-12-14 审查 P0）
                        let parentCommentId: number | undefined;
                        if (parentId) {
                            const parentIdParseResult = safeParseId(parentId);
                            if (!parentIdParseResult.success) {
                                set.status = 400;
                                return `Invalid parent comment ID: ${parentIdParseResult.error}`;
                            }
                            parentCommentId = parentIdParseResult.value!;
                            const validation = await validateCommentParent(
                                parentCommentId,
                                feedId,
                                async (id) => db.query.comments.findFirst({
                                    where: eq(comments.id, id),
                                    columns: { id: true, feedId: true, parentId: true },
                                }),
                            );
                            if (!validation.ok) {
                                set.status = 400;
                                return PARENT_VALIDATION_MESSAGES[validation.reason];
                            }
                        }

                        // 处理匿名评论
                        if (isAnonymous) {
                            if (!nickname) {
                                set.status = 400;
                                return 'Nickname is required for anonymous comments';
                            }
                            
                            // 邮箱不再落库（服务端从不使用，历史 nickname|email 读取时剥离）；
                            // 昵称中的 | 一并去掉，防止伪造分隔符
                            const nicknameWithEmail = nickname.split('|')[0].trim() || nickname;
                            
                            // 尝试添加评论，使用系统用户ID作为匿名评论的用户ID
                            try {
                                const insertData: any = {
                                    feedId,
                                    userId: ANONYMOUS_USER_ID, // 使用系统用户ID
                                    nickname: nicknameWithEmail,
                                    content,
                                    ...(parentCommentId !== undefined ? { parentId: parentCommentId } : {}),
                                };
                                await db.insert(comments).values(insertData).returning({ id: comments.id });
                                // 匿名评论默认不自动触发 AI 生成（防灾批：防刷量烧
                                // AI 额度/模式2-3 自动发布）；主人可在评论区对单条
                                // 匿名评论手动点「AI 草稿」。登录用户评论仍按档位自动。
                            } catch (e: any) {
                                if (parentCommentId !== undefined && isForeignKeyError(e)) {
                                    set.status = 400;
                                    return PARENT_VALIDATION_MESSAGES.parent_not_found;
                                }
                                console.error("Failed to insert anonymous comment:", e);
                                set.status = 500;
                                return 'Database error: Failed to save anonymous comment';
                            }

                            const webhookUrl = await ServerConfig().get(Config.webhookUrl) || env.WEBHOOK_URL;
                            // 通知
                            await notify(webhookUrl, `${env.FRONTEND_URL}/feed/${feedId}\n匿名用户 ${nickname} 评论了: ${exist.title}\n${content}`);
                            return 'OK';
                        }
                        
                        // 处理登录用户评论
                        if (!uid) {
                            set.status = 401;
                            return 'Unauthorized';
                        }
                        
                        // 安全的用户ID解析
                        const userIdParseResult = safeParseId(uid);
                        if (!userIdParseResult.success) {
                            set.status = 400;
                            return `Invalid user ID: ${userIdParseResult.error}`;
                        }
                        const userId = userIdParseResult.value!;

                        const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
                        if (!user) {
                            set.status = 400;
                            return 'User not found';
                        }

                        const insertData: any = {
                            feedId,
                            userId,
                            content,
                            ...(parentCommentId !== undefined ? { parentId: parentCommentId } : {}),
                        };

                    try {
                        const ins = await db.insert(comments).values(insertData).returning({ id: comments.id });
                        if (!admin) await maybeAutoCommentReply(ins[0].id);
                    } catch (dbError: any) {
                        if (parentCommentId !== undefined && isForeignKeyError(dbError)) {
                            set.status = 400;
                            return PARENT_VALIDATION_MESSAGES.parent_not_found;
                        }
                        throw dbError;
                    }

                    const webhookUrl = await ServerConfig().get(Config.webhookUrl) || env.WEBHOOK_URL;
                        // 通知
                    await notify(webhookUrl, `${env.FRONTEND_URL}/feed/${feedId}\n${user.username} 评论了: ${exist.title}\n${content}`);

                    // 清理评论相关缓存，确保多用户缓存同步
                    const cache = PublicCache();
                    await cache.delete(`comments_feed:${feedId}`, false);

                    // 设置HTTP缓存控制头，确保评论发布立即生效
                    set.headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
                    set.headers['Pragma'] = 'no-cache';
                    set.headers['Expires'] = '0';

                    return 'OK';
                    } catch (error) {
                        console.error("Error posting comment:", error);
                        set.status = 500;
                        return 'Internal Server Error';
                    }
                }, {
                    body: t.Object({
                        content: t.String(),
                        nickname: t.Optional(t.String()),
                        isAnonymous: t.Optional(t.Boolean()),
                        email: t.Optional(t.String()),
                        parentId: t.Optional(t.String())
                    })
                })
        )
        .group('/comment', (group) =>
            group
                .delete('/:id', async ({ uid, admin, set, params: { id } }) => {
                    if (uid === undefined) {
                        set.status = 401;
                        return 'Unauthorized';
                    }
                    try {
                    const id_num = parseInt(id);
                    const comment = await db.query.comments.findFirst({
                        where: eq(comments.id, id_num),
                        columns: { id: true, feedId: true, userId: true },
                    });
                    if (!comment) {
                        set.status = 404;
                        return 'Not found';
                    }
                        
                        // 简化权限判断逻辑：管理员可以删除任何评论，普通用户只能删除自己的评论
                        // 匿名评论使用ANONYMOUS_USER_ID，普通用户不能删除这些评论
                        const userId = Number(uid);
                        if (!admin && comment.userId !== userId) {
                        set.status = 403;
                        return 'Permission denied';
                    }
                        
                    await db.delete(comments).where(eq(comments.id, id_num));

                    // 清理评论相关缓存，确保多用户缓存同步
                    const cache = PublicCache();
                    await cache.delete(`comments_feed:${comment.feedId}`, false);

                    // 设置HTTP缓存控制头，确保评论删除立即生效
                    set.headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
                    set.headers['Pragma'] = 'no-cache';
                    set.headers['Expires'] = '0';

                    return 'OK';
                    } catch (error) {
                        console.error("Error deleting comment:", error);
                        set.status = 500;
                        return 'Internal Server Error';
                    }
                })
        );
}