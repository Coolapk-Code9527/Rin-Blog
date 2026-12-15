import { and, eq } from "drizzle-orm";
import Elysia from "elysia";
import type { DB } from "../_worker";
import { feedHashtags, hashtags } from "../db/schema";
import { getDB } from "../utils/di";
import { setup } from "../setup";
import { backfillSummaryCover } from "../utils/feed-precompute";
import { t } from "elysia";
import { decodeSlashParam, sortAndPaginateTagFeeds, visibleTagCount } from "../utils/public-pages";
import { getImageDims } from "./feed";

export function TagService() {
    const db: DB = getDB();
    return new Elysia({ aot: false })
        .use(setup())
        .group('/tag', (group) =>
            group
                .get('/', async ({ admin }) => {
                    const tag_list = await db.query.hashtags.findMany({
                        with: {
                            feeds: {
                                columns: { feedId: true },
                                with: {
                                    feed: { columns: { draft: true, listed: true } }
                                }
                            }
                        }
                    });
                    // 计数口径与单标签页一致：非管理员只数已发布且列出的文章，
                    // 草稿/未列出不再把标签计数撑大（点进去却没文章）
                    return tag_list.map((tag) => {
                        return {
                            ...tag,
                            feeds: visibleTagCount(tag.feeds as any, !!admin),
                            description: tag.description || ''
                        }
                    })
                })
                .get('/:name', async ({ admin, set, params: { name }, query }) => {
                    const nameDecoded = decodeSlashParam(name)
                    const tag = await db.query.hashtags.findFirst({
                        where: eq(hashtags.name, nameDecoded),
                        with: {
                            feeds: {
                                with: {
                                    feed: {
                                        columns: {
                                            id: true, title: true, summary: true, cover: true, createdAt: true, updatedAt: true, // 不拉全文 content，CPU防护
                                            draft: false,
                                            listed: false
                                        },
                                        with: {
                                            user: {
                                                columns: { id: true, username: true, avatar: true }
                                            },
                                            hashtags: {
                                                columns: {},
                                                with: {
                                                    hashtag: {
                                                        columns: { id: true, name: true }
                                                    }
                                                }
                                            }
                                        },
                                        where: (feeds: any) => admin ? undefined : and(eq(feeds.draft, 0), eq(feeds.listed, 1)),
                                    } as any
                                }
                            }
                        }
                    });
                    if (!tag) {
                        set.status = 404;
                        return 'Not found';
                    }
                    // 全量先排序再分页（旧实现客户端只排当前页、服务端截 100 条）
                    const allFeeds = (tag.feeds || []).map((t: any) => t.feed).filter(Boolean);
                    const paged = sortAndPaginateTagFeeds(allFeeds, query?.sort, query?.page || 1, query?.limit || 10);
                    await backfillSummaryCover(db, paged.data);
                    const coverDims = await getImageDims(db, paged.data.map((f: any) => f.cover));
                    const tagFeeds = paged.data.map((feed: any) => {
                        const { cover, hashtags, ...rest } = feed;
                        const dims = cover ? coverDims.get(cover) : undefined;
                        return {
                            ...rest,
                            avatar: cover ? cover : undefined,
                            coverWidth: dims?.width,
                            coverHeight: dims?.height,
                            hashtags: hashtags.map((t: any) => t.hashtag)
                        }
                    });
                    return {
                        ...tag,
                        feeds: tagFeeds,
                        size: paged.size,
                        page: paged.page,
                        limit: paged.limit,
                        hasNext: paged.hasNext,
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