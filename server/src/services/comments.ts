import { desc, eq, and, isNull } from "drizzle-orm";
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
import { buildCommentTree, paginateCommentRoots } from "../utils/public-pages";
import { maybeAutoCommentReply } from "./ai";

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
                    // 文章可见性：草稿/未列出文章的评论非管理员不可见
                    const feedRecord = await db.query.feeds.findFirst({ where: eq(feeds.id, feedId) });
                    if (!feedRecord) {
                        set.status = 404;
                        return 'Feed not found';
                    }
                    if (!admin && (feedRecord.draft !== 0 || feedRecord.listed !== 1)) {
                        set.status = 403;
                        return 'Permission denied';
                    }
                    try {
                        // 不再截断 200 条：全量建树后按根评论分页返回，
                        // >200 的新评论经分页/加载更多可见（旧实现 asc 取前 200，新评论永不可见）
                        const all_comments = await db.query.comments.findMany({
                            // AI 待审草稿（status=pending）仅管理员可见，访客只见已发布
                            where: admin ? eq(comments.feedId, feedId)
                                : and(eq(comments.feedId, feedId), eq(comments.status, "published")),
                            columns: { feedId: false },
                            with: {
                                user: {
                                    columns: { id: true, username: true, avatar: true, permission: true }
                                }
                            },
                            orderBy: [comments.createdAt],
                        });
                        const processedComments = all_comments.map(comment => {
                            if (comment.nickname) {
                                return {
                                    ...comment,
                                    nickname: comment.nickname.split('|')[0],
                                    userId: undefined,
                                    user: undefined
                                };
                            }
                            return comment;
                        });
                        const tree = buildCommentTree(processedComments as any);
                        // 带分页参数返回分页结构；无参数保持旧数组形态兼容
                        if (query?.page !== undefined || query?.limit !== undefined) {
                            return paginateCommentRoots(tree as any, query.page || 1, query.limit || 5, processedComments.length);
                        }
                        return tree;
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
                .post('/:feed', async ({ uid, admin, set, params: { feed }, body: { content, nickname, isAnonymous, email, parentId } }) => {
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
                    const exist = await db.query.feeds.findFirst({ where: eq(feeds.id, feedId) });
                    if (!exist) {
                        set.status = 400;
                        return 'Feed not found';
                    }
                    if (!admin && (exist.draft !== 0 || exist.listed !== 1)) {
                        set.status = 403;
                        return 'Permission denied';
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
                                const ins = await db.insert(comments).values(insertData).returning({ id: comments.id });
                                // AI 评论回复入队（档位>0 才生成，不阻塞发布）
                                await maybeAutoCommentReply(ins[0].id);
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
                    const comment = await db.query.comments.findFirst({ where: eq(comments.id, id_num) });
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