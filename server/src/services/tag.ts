import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import Elysia from "elysia";
import type { DB } from "../_worker";
import { feedHashtags, feeds, hashtags, users } from "../db/schema";
import { getDB } from "../utils/di";
import { setup } from "../setup";
import { backfillSummaryCover } from "../utils/feed-precompute";
import { t } from "elysia";
import { decodeSlashParam } from "../utils/public-pages";
import { getImageDims } from "./feed";

export function TagService() {
    const db: DB = getDB();
    return new Elysia({ aot: false })
        .use(setup())
        .group('/tag', (group) =>
            group
                .get('/', async ({ admin }) => {
                    // SQL 聚合计数（结构批）：旧实现全量拉标签-文章关联到
                    // 内存数。计数口径与单标签页一致：非管理员只数已发布
                    // 且列出的文章，草稿/未列出不撑大计数。走
                    // idx_feed_hashtags_hashtag_feed 复合索引。
                    const rows = await (db as any).all(sql`
                        SELECT h.id, h.name, h.description,
                               h.created_at AS createdAt, h.updated_at AS updatedAt,
                               COUNT(CASE WHEN f.id IS NOT NULL
                                           AND (${admin ? 1 : 0} = 1
                                                OR (f.draft = 0 AND f.listed = 1))
                                          THEN fh.feed_id END) AS feeds
                        FROM hashtags h
                        LEFT JOIN feed_hashtags fh ON fh.hashtag_id = h.id
                        LEFT JOIN feeds f ON f.id = fh.feed_id
                        GROUP BY h.id
                        ORDER BY h.id`);
                    return rows.map((tag: any) => ({
                        ...tag,
                        feeds: Number(tag.feeds) || 0,
                        createdAt: new Date(Number(tag.createdAt) * 1000),
                        updatedAt: new Date(Number(tag.updatedAt) * 1000),
                        description: tag.description || '',
                    }));
                })
                .get('/:name', async ({ admin, set, params: { name }, query }) => {
                    const nameDecoded = decodeSlashParam(name)
                    const tag = await db.query.hashtags.findFirst({
                        where: eq(hashtags.name, nameDecoded),
                        columns: { id: true, name: true, description: true, createdAt: true, updatedAt: true },
                    });
                    if (!tag) {
                        set.status = 404;
                        return 'Not found';
                    }
                    // SQL 分页（结构批）：排序/分页/计数全下推，只拉当页
                    // 限列行（不拉 content），旧实现全量关联+文章进内存
                    // 再排序分页。sort 口径与旧 sortAndPaginateTagFeeds 一致：
                    // old/oldest/asc 正序，其余倒序；同时间 id 次序。
                    const ascSort = query?.sort === 'old' || query?.sort === 'oldest' || query?.sort === 'asc';
                    const page = Math.max(1, Math.floor(query?.page || 1));
                    const limit = Math.max(1, Math.min(100, Math.floor(query?.limit || 10)));
                    const visibility = admin ? undefined
                        : and(eq(feeds.draft, 0), eq(feeds.listed, 1));
                    const where = and(eq(feedHashtags.hashtagId, tag.id), visibility);
                    const [countRows, pageRows] = await Promise.all([
                        db.select({ n: sql<number>`COUNT(*)` })
                            .from(feedHashtags)
                            .innerJoin(feeds, eq(feeds.id, feedHashtags.feedId))
                            .where(where),
                        db.select({
                            id: feeds.id, title: feeds.title, summary: feeds.summary,
                            cover: feeds.cover, createdAt: feeds.createdAt,
                            updatedAt: feeds.updatedAt,
                            userId: users.id, username: users.username, userAvatar: users.avatar,
                        })
                            .from(feedHashtags)
                            .innerJoin(feeds, eq(feeds.id, feedHashtags.feedId))
                            .leftJoin(users, eq(users.id, feeds.uid))
                            .where(where)
                            .orderBy(
                                ascSort ? asc(feeds.createdAt) : desc(feeds.createdAt),
                                ascSort ? asc(feeds.id) : desc(feeds.id),
                            )
                            .limit(limit + 1)
                            .offset((page - 1) * limit),
                    ]);
                    const size = Number(countRows[0]?.n) || 0;
                    const hasNext = pageRows.length > limit;
                    const pageFeeds = hasNext ? pageRows.slice(0, limit) : pageRows;
                    await backfillSummaryCover(db, pageFeeds as any);
                    // 当页文章的标签一次批量查（限列），不逐篇 N+1
                    const tagRows = pageFeeds.length ? await db.select({
                        feedId: feedHashtags.feedId,
                        id: hashtags.id, name: hashtags.name,
                    }).from(feedHashtags)
                        .innerJoin(hashtags, eq(hashtags.id, feedHashtags.hashtagId))
                        .where(inArray(feedHashtags.feedId, pageFeeds.map((f) => f.id))) : [];
                    const tagsByFeed = new Map<number, { id: number, name: string }[]>();
                    for (const r of tagRows) {
                        const list = tagsByFeed.get(r.feedId) || [];
                        list.push({ id: r.id, name: r.name });
                        tagsByFeed.set(r.feedId, list);
                    }
                    const coverDims = await getImageDims(db, pageFeeds.map((f: any) => f.cover));
                    const tagFeeds = pageFeeds.map((feed: any) => {
                        const { cover, userId, username, userAvatar, ...rest } = feed;
                        const dims = cover ? coverDims.get(cover) : undefined;
                        return {
                            ...rest,
                            user: userId == null ? null
                                : { id: userId, username, avatar: userAvatar },
                            avatar: cover ? cover : undefined,
                            coverWidth: dims?.width,
                            coverHeight: dims?.height,
                            hashtags: tagsByFeed.get(feed.id) || [],
                        }
                    });
                    return {
                        ...tag,
                        feeds: tagFeeds,
                        size,
                        page,
                        limit,
                        hasNext,
                        description: tag.description || ''
                    };
                }, {
                    query: t.Object({
                        page: t.Optional(t.Numeric()),
                        limit: t.Optional(t.Numeric()),
                        sort: t.Optional(t.String())
                    })
                })
                .post('/update-description', async ({ body, set, admin }) => {
                    if (!admin) {
                        set.status = 403;
                        return 'Permission denied';
                    }
                    const { name, description } = body;
                    if (!name) {
                        set.status = 400;
                        return 'Tag name required';
                    }
                    const tag = await db.query.hashtags.findFirst({ where: eq(hashtags.name, name) });
                    if (!tag) {
                        set.status = 404;
                        return 'Tag not found';
                    }
                    await db.update(hashtags).set({ description }).where(eq(hashtags.id, tag.id));

                    // 清理标签缓存，确保多用户缓存同步
                    const { PublicCache } = await import("../utils/cache");
                    const cache = PublicCache();
                    await cache.delete('tags_list', false);

                    // 设置HTTP缓存控制头，确保标签更新立即生效
                    set.headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
                    set.headers['Pragma'] = 'no-cache';
                    set.headers['Expires'] = '0';

                    return { success: true };
                }, {
                    body: t.Object({
                        name: t.String(),
                        description: t.String()
                    })
                })
        );
}


export async function bindTagToPost(db: DB, feedId: number, tags: string[]) {
    // 优化：限制标签数量，避免CPU超时
    const maxTags = 20;
    if (tags.length > maxTags) {
        console.warn(`标签数量过多 (${tags.length})，限制为 ${maxTags} 个`);
        tags = tags.slice(0, maxTags);
    }

    await db.delete(feedHashtags).where(
        eq(feedHashtags.feedId, feedId));

    // 优化：批量处理标签，减少数据库操作
    const tagIds: number[] = [];
    for (const tag of tags) {
        try {
            const tagId = await getTagIdOrCreate(db, tag);
            tagIds.push(tagId);
        } catch (e) {
            console.warn(`创建标签失败: ${tag}`, e);
            // 继续处理其他标签
        }
    }

    // 批量插入标签关联
    if (tagIds.length > 0) {
        const values = tagIds.map(tagId => ({
            feedId: feedId,
            hashtagId: tagId
        }));

        try {
            await db.insert(feedHashtags).values(values);
        } catch (e) {
            console.error('批量插入标签关联失败:', e);
            // 回退到逐个插入
            for (const tagId of tagIds) {
                try {
                    await db.insert(feedHashtags).values({
                        feedId: feedId,
                        hashtagId: tagId
                    });
                } catch (e) {
                    console.warn(`插入标签关联失败: ${tagId}`, e);
                }
            }
        }
    }
}

async function getTagByName(db: DB, name: string) {
    return await db.query.hashtags.findFirst({ where: eq(hashtags.name, name) });
}

async function getTagIdOrCreate(db: DB, name: string) {
    const tag = await getTagByName(db, name)
    if (tag) {
        return tag.id;
    } else {
        const result = await db.insert(hashtags).values({
            name
        }).returning({ insertedId: hashtags.id });
        if (result.length === 0) {
            throw new Error('Failed to insert');
        } else {
            return result[0].insertedId;
        }
    }
}