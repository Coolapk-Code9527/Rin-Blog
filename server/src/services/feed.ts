import {and, asc, count, desc, eq, gt, like, lt, or, inArray, sql} from "drizzle-orm";
import Elysia, {t} from "elysia";
import {XMLParser} from "fast-xml-parser";
import html2md from 'html-to-md';

// 单例XMLParser，避免重复实例化
let xmlParserInstance: XMLParser | null = null;

function getXMLParser(): XMLParser {
    if (!xmlParserInstance) {
        xmlParserInstance = new XMLParser();
    }
    return xmlParserInstance;
}

// 批量获取访问统计数据 - 性能优化版本，避免N+1查询问题
async function getBatchVisitStats(db: any, feedIds: number[]): Promise<Map<number, { pv: number, uv: number }>> {
    if (feedIds.length === 0) {
        return new Map();
    }

    // 数据一致性修复：分批处理而不是截断，确保所有数据都被处理
    const MAX_BATCH_SIZE = 50;
    const statsMap = new Map<number, { pv: number, uv: number }>();

    // 如果数据量大，分批处理以保证数据完整性
    if (feedIds.length > MAX_BATCH_SIZE) {
        for (let i = 0; i < feedIds.length; i += MAX_BATCH_SIZE) {
            const batchIds = feedIds.slice(i, i + MAX_BATCH_SIZE);
            const batchStats = await processBatchVisitStats(db, batchIds);
            // 合并批次结果
            for (const [id, stats] of batchStats) {
                statsMap.set(id, stats);
            }
        }
        return statsMap;
    }

    // 小批量直接处理
    return await processBatchVisitStats(db, feedIds);
}

// 处理单个批次的访问统计数据
async function processBatchVisitStats(db: any, feedIds: number[]): Promise<Map<number, { pv: number, uv: number }>> {

    const cache = PublicCache();
    const statsMap = new Map<number, { pv: number, uv: number }>();
    const uncachedIds: number[] = [];

    // 使用统一的缓存配置
    const CACHE_EXPIRE_TIME = SERVER_CACHE_CONFIG.STATS.VISITS; // 统一配置：15分钟缓存（访问统计数据）
    for (const feedId of feedIds) {
        const cacheKey = `visit_stats_${feedId}`;
        const cached = await cache.get(cacheKey);
        if (cached && cached.timestamp && (Date.now() - cached.timestamp < CACHE_EXPIRE_TIME)) {
            // 缓存有效，使用缓存数据
            statsMap.set(feedId, { pv: cached.pv, uv: cached.uv });
        } else {
            // 缓存过期或不存在，需要重新查询
            uncachedIds.push(feedId);
        }
    }

    // 如果所有数据都在缓存中，直接返回
    if (uncachedIds.length === 0) {
        return statsMap;
    }

    try {
        // 只查询未缓存的数据 - 使用标准Drizzle语法
        const stats = await db
            .select({
                feedId: visits.feedId,
                pv: sql<number>`COUNT(*)`,
                uv: sql<number>`COUNT(DISTINCT ${visits.ip})`
            })
            .from(visits)
            .where(inArray(visits.feedId, uncachedIds))
            .groupBy(visits.feedId);

        // 处理查询结果并缓存
        for (const stat of stats) {
            const feedId = stat.feedId as number;
            const visitStats = {
                pv: stat.pv as number,
                uv: stat.uv as number,
                timestamp: Date.now() // 添加时间戳用于过期检查
            };

            statsMap.set(feedId, { pv: visitStats.pv, uv: visitStats.uv });

            // 缓存访问统计，减少数据库压力
            const cacheKey = `visit_stats_${feedId}`;
            await cache.set(cacheKey, visitStats);
        }

        // 为没有访问记录的文章设置默认值并缓存
        for (const feedId of uncachedIds) {
            if (!statsMap.has(feedId)) {
                const defaultStats = {
                    pv: 0,
                    uv: 0,
                    timestamp: Date.now()
                };
                statsMap.set(feedId, { pv: 0, uv: 0 });

                // 缓存默认值
                const cacheKey = `visit_stats_${feedId}`;
                await cache.set(cacheKey, defaultStats);
            }
        }

        return statsMap;
    } catch (error) {
        // 发生错误时返回默认值
        for (const feedId of uncachedIds) {
            if (!statsMap.has(feedId)) {
                statsMap.set(feedId, { pv: 0, uv: 0 });
            }
        }
        return statsMap;
    }
}
import type {DB} from "../_worker";
import {feeds, visits, files, feedFiles} from "../db/schema";
import {setup} from "../setup";
import {ClientConfig, PublicCache, HttpCacheControl} from "../utils/cache";
import { decodeSlashParam } from "../utils/public-pages";
import { SERVER_CACHE_CONFIG } from "../utils/cacheConstants";
import { encodeFeedCursor, parseFeedCursor } from "../utils/feed-cursor";
import {getDB} from "../utils/di";
import {extractImage} from "../utils/image";
import {markdownToPlainText} from "../utils/markdown";
import {computeSummaryCover, backfillSummaryCover, resolveCover} from "../utils/feed-precompute";
import {bindTagToPost} from "./tag";
import {contentHash} from "../utils/ai";
import {maybeAutoSummary} from "./ai";
import {safeParseId, safeParseInt, safeParsePage, safeParseLimit, createSafeErrorResponse} from "../utils/validation";
import { getR2FileMeta, setR2FileMeta } from '../utils/s3';
import { getEnv } from '../utils/di';
import { normalizePath } from '../utils/s3';
import { canListFeedType, canViewFeed, isCacheableFeedSnapshot, isPublicFeed } from '../utils/visibility';

// 文章列表排序：latest=置顶优先+时间倒序（默认），oldest=置顶优先+时间正序，
// popular=置顶优先+访问量（visits 计数）倒序，time=旧 sortByTime 兼容（纯时间倒序，不看置顶）
type FeedListSort = 'latest' | 'oldest' | 'popular' | 'time';

function resolveFeedListSort(sort: string | undefined, sortByTime: boolean | undefined): FeedListSort {
    if (sort === 'latest' || sort === 'oldest' || sort === 'popular' || sort === 'time') return sort;
    return sortByTime ? 'time' : 'latest';
}

function feedListOrderBy(sort: FeedListSort) {
    switch (sort) {
        case 'oldest':
            return [desc(feeds.top), asc(feeds.createdAt), asc(feeds.id)];
        case 'popular':
            return [desc(feeds.top), desc(sql`(SELECT COUNT(*) FROM visits WHERE visits.feed_id = ${feeds.id})`), desc(feeds.createdAt), desc(feeds.id)];
        case 'time':
            return [desc(feeds.createdAt), desc(feeds.id)];
        default:
            return [desc(feeds.top), desc(feeds.createdAt), desc(feeds.id)];
    }
}



// 列表类查询只取预计算列，永不 select content（免费 CPU 预算下搬全文是主要浪费）
function feedListColumns(admin: boolean | undefined) {
    return {
        id: true, alias: true, title: true, summary: true, cover: true,
        top: true, uid: true, createdAt: true, updatedAt: true,
        draft: admin ? true : false, listed: admin ? true : false,
    } as const;
}
function toFeedListItem(row: any, stats?: { pv: number, uv: number }, dims?: Map<string, { width: number, height: number }>) {
    const { hashtags, cover, ...other } = row;
    const coverDims = cover ? dims?.get(cover) : undefined;
    return {
        ...other,
        summary: row.summary || '',
        hashtags: (hashtags || []).map(({ hashtag }: any) => hashtag),
        avatar: cover ? cover : undefined,
        // 封面原始宽高：卡片 img 带 width/height+aspect-ratio 预留比例防 CLS
        coverWidth: coverDims?.width,
        coverHeight: coverDims?.height,
        pv: stats?.pv ?? 0,
        uv: stats?.uv ?? 0,
    };
}

// 图片 URL -> files.path：本站文件 URL 的 pathname 即存储路径，外链查不到自然无 dims
export function imageUrlToFilePath(url: string): string | null {
    if (!url) return null;
    try {
        return decodeURIComponent(new URL(url).pathname);
    } catch {
        return url.startsWith('/') ? decodeURIComponent(url.split(/[?#]/)[0]) : null;
    }
}

// 批量按 URL 查图片宽高（一次 inArray 查询）：存量文件 width/height 为 NULL
// 时不返回，前端走原定高容器；失败不影响列表/详情返回
// dims isolate 内存缓存（含负缓存）：存量图片 width/height 为 NULL 时每次列表
// MISS 都白查一次 D1；5 分钟内同 path 直接命中内存，新上传图片最迟 5 分钟补上
const dimsCache = new Map<string, { dims: { width: number, height: number } | null, exp: number }>();
export async function getImageDims(db: any, urls: (string | null | undefined)[]): Promise<Map<string, { width: number, height: number }>> {
    const map = new Map<string, { width: number, height: number }>();
    const pathToUrl = new Map<string, string>();
    const now = Date.now();
    for (const url of urls) {
        if (!url || map.has(url)) continue;
        const path = imageUrlToFilePath(url);
        if (!path) continue;
        const hit = dimsCache.get(path);
        if (hit && hit.exp > now) {
            if (hit.dims) map.set(url, hit.dims);
        } else {
            pathToUrl.set(path, url);
        }
    }
    if (pathToUrl.size === 0) return map;
    try {
        const rows = await db.select({ path: files.path, width: files.width, height: files.height })
            .from(files).where(inArray(files.path, [...pathToUrl.keys()].slice(0, 200)));
        const found = new Set<string>();
        for (const row of rows) {
            const url = pathToUrl.get(row.path);
            if (url && row.width && row.height) {
                const dims = { width: row.width, height: row.height };
                map.set(url, dims);
                dimsCache.set(row.path, { dims, exp: now + 5 * 60 * 1000 });
                found.add(row.path);
            }
        }
        for (const path of pathToUrl.keys()) {
            if (!found.has(path)) dimsCache.set(path, { dims: null, exp: now + 5 * 60 * 1000 });
        }
        if (dimsCache.size > 1000) dimsCache.clear();
    } catch { /* dims 是增强信息，查失败不拖垮主接口 */ }
    return map;
}

// 正文图片 URL 提取（Markdown + HTML img），供详情接口附带 imageDims
export function extractContentImageUrls(content: string): string[] {
    const urls = new Set<string>();
    const re = /!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)|<img[^>]+src=["']([^"']+)["']/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content || '')) && urls.size < 100) {
        const url = m[1] || m[2];
        if (url) urls.add(url);
    }
    return [...urls];
}

export function FeedService() {
    // 搜索 handler：路径式 /search/:keyword（前端在用）与查询式
    // /search/?keyword=（手工/外部调用）共用，避免两入口行为不一致
    const searchHandler = async (admin: boolean | undefined, keywordRaw: string, page?: string | number, limit?: string | number) => {
        let keyword = keywordRaw || '';
        const db: DB = getDB();
        keyword = decodeSlashParam(keyword); // 路径参数未解码，中文须在此还原
        const cache = PublicCache();

        // 安全的分页参数解析
        const pageParseResult = safeParsePage(page || '1');
        const limitParseResult = safeParseLimit(limit || '20');

        if (!pageParseResult.success) {
            return createSafeErrorResponse(`Invalid page parameter: ${pageParseResult.error}`, 400);
        }

        if (!limitParseResult.success) {
            return createSafeErrorResponse(`Invalid limit parameter: ${limitParseResult.error}`, 400);
        }

        const page_num = pageParseResult.value! - 1; // 转换为0基索引
        const limit_num = Math.min(limitParseResult.value!, 50); // CPU防护：公开搜索钳制上限，防大limit反复打满免费CPU
        if (keyword === undefined || keyword.trim().length === 0) {
            return {
                size: 0,
                data: [],
                hasNext: false
            }
        }

        // 优化：进一步限制搜索关键词长度，避免复杂查询
        if (keyword.length > 50) {
            keyword = keyword.slice(0, 50);
        }

        // 修复：放宽关键词长度限制，支持单字符搜索（如中文）
        if (keyword.trim().length < 1) {
            return {
                size: 0,
                data: [],
                hasNext: false
            }
        }

        // 优化：改进缓存键，使用与客户端一致的格式，包含管理员状态
        const cacheKey = `search_keyword:${encodeURIComponent(keyword)}_page:${page_num}_limit:${limit_num}_admin:${admin ? 'true' : 'false'}`;
        const searchKeyword = `%${keyword.replace(/[%_\\]/g, '\\$&')}%`; // 转义 LIKE 通配符

        // 修复：恢复完整搜索范围，提高搜索精准度
        const whereClause = or(
            like(feeds.title, searchKeyword),
            like(feeds.alias, searchKeyword),
            like(feeds.summary, searchKeyword),
            like(feeds.content, searchKeyword)
        );

        // 优化：移除搜索结果限制，保持完整搜索功能
        // const maxSearchResults = 100; // 移除限制，保持搜索完整性

        // 修复：优化搜索查询，添加数据库级分页
        const searchResults = await cache.getOrSet(cacheKey, async () => {
            const baseWhere = admin ? whereClause : and(whereClause, eq(feeds.draft, 0), eq(feeds.listed, 1));

            // 获取总数（用于分页）
            const totalCount = await db
                .select({ count: sql<number>`count(*)` })
                .from(feeds)
                .where(baseWhere);

            // 获取分页数据
            const feedsData = await db.query.feeds.findMany({
                where: baseWhere,
                columns: feedListColumns(admin),
                with: {
                    hashtags: {
                        columns: {},
                        with: {
                            hashtag: {
                                columns: { id: true, name: true }
                            }
                        }
                    }, user: {
                        columns: { id: true, username: true, avatar: true }
                    }
                },
                // 优化搜索结果排序：优先显示置顶文章，然后按时间排序
                orderBy: [desc(feeds.top), desc(feeds.createdAt), desc(feeds.updatedAt)],
                limit: limit_num,
                offset: page_num * limit_num
            });

            return {
                total: totalCount[0].count,
                data: feedsData,
                hasNext: (page_num + 1) * limit_num < totalCount[0].count
            };
        }); // 搜索结果缓存

        await backfillSummaryCover(db, searchResults.data as any);
        const searchDims = await getImageDims(getDB(), searchResults.data.map((f: any) => f.cover));
        const feed_list = searchResults.data.map((row: any) => toFeedListItem(row, undefined, searchDims));

        // 修复：使用数据库级分页结果
        return {
            size: searchResults.total,
            data: feed_list,
            hasNext: searchResults.hasNext
        }
    };
    return new Elysia({ aot: false })
        .use(setup())
        .group('/feed', (group) =>
            group
                .get('/', async ({ admin, set, query: { page, limit, type, cursor, sort, sortByTime, lightweight }, request }) => {
                    const db: DB = getDB();
                    if (!canListFeedType(type, admin)) {
                        set.status = 403;
                        return 'Permission denied';
                    }
                    const cache = PublicCache();

                    // 安全的limit参数解析
                    const limitParseResult = safeParseLimit(limit || '20');
                    if (!limitParseResult.success) {
                        set.status = 400;
                        return `Invalid limit parameter: ${limitParseResult.error}`;
                    }
                    const limit_num = Math.min(limitParseResult.value!, 100); // 单页上限 100，防止一次拉取全量文章
                    const effectiveSort = resolveFeedListSort(sort, sortByTime);
                    
                    let cacheKey = '';
                    let size: any = null;
                    let hasNext = false;
                    let page_num = 0;
                    let feed_list = [];
                    
                    const where = type === 'draft' ? eq(feeds.draft, 1) : type === 'unlisted' ? and(eq(feeds.draft, 0), eq(feeds.listed, 0)) : and(eq(feeds.draft, 0), eq(feeds.listed, 1));
                    
                    // count 与列表查询互不依赖：惰性启动、与 findMany 并行，
                    // 且页码分支命中内存缓存时根本不查 count（原先串行挡在最前，
                    // 缓存命中也要先付一次 D1 往返）
                    let sizePromise: Promise<any> | null = null;
                    const getSize = () => (sizePromise ??= db.select({ count: count() }).from(feeds).where(where));
                    if (cursor) {
                        // 游标分页不使用缓存，因为数据是动态的
                        if (effectiveSort === 'popular') {
                            set.status = 400;
                            return 'Cursor pagination is not supported for popular sort, use page pagination';
                        }
                        const parsedCursor = parseFeedCursor(cursor);
                        if (!parsedCursor) {
                            set.status = 400;
                            return 'Invalid cursor format';
                        }
                        if (parsedCursor.legacy && effectiveSort === 'oldest') {
                            set.status = 400;
                            return 'Legacy cursor is not supported for oldest sort, restart from the first page';
                        }
                        const cursorTop = parsedCursor.top;
                        const cursorDate = new Date(parsedCursor.timestamp);
                        const cursorId = parsedCursor.id;

                        // keyset 条件必须与排序键完全同序，否则置顶/同时间文章会被跳过或重复
                        const cursorCondition = effectiveSort === 'time'
                            ? or(
                                lt(feeds.createdAt, cursorDate),
                                and(eq(feeds.createdAt, cursorDate), lt(feeds.id, cursorId))
                            )
                            : effectiveSort === 'oldest'
                                ? or(
                                    lt(feeds.top, cursorTop),
                                    and(eq(feeds.top, cursorTop), gt(feeds.createdAt, cursorDate)),
                                    and(eq(feeds.top, cursorTop), eq(feeds.createdAt, cursorDate), gt(feeds.id, cursorId))
                                )
                                : or(
                                    lt(feeds.top, cursorTop),
                                    and(eq(feeds.top, cursorTop), lt(feeds.createdAt, cursorDate)),
                                    and(eq(feeds.top, cursorTop), eq(feeds.createdAt, cursorDate), lt(feeds.id, cursorId))
                                );

                        // 优化：添加更严格的限制和超时保护
                        const maxLimit = limit_num + 1; // 移除限制：允许获取请求数量+1用于判断hasNext

                        const [size, feedsData] = await Promise.all([getSize(), db.query.feeds.findMany({
                            where: and(where, cursorCondition),
                            columns: feedListColumns(admin),
                            with: {
                                hashtags: {
                                    columns: {},
                                    with: {
                                        hashtag: {
                                            columns: { id: true, name: true }
                                        }
                                    }
                                }, user: {
                                    columns: { id: true, username: true, avatar: true }
                                }
                            },
                            orderBy: feedListOrderBy(effectiveSort),
                            limit: maxLimit,
                        })]);

                        // 访问统计与回填/dims 互不依赖，并行省一次 D1 往返
                        const feedIds = feedsData.map(f => f.id);
                        const [visitStatsMap, coverDims] = await Promise.all([
                            getBatchVisitStats(db, feedIds),
                            (async () => {
                                await backfillSummaryCover(db, feedsData as any);
                                return getImageDims(db, feedsData.map((f: any) => f.cover));
                            })(),
                        ]);
                        const processedFeeds = feedsData.map((row: any) => toFeedListItem(row, visitStatsMap.get(row.id), coverDims));

                        feed_list = processedFeeds;
                        
                        // 判断是否有更多结果
                        hasNext = feedsData.length > limit_num;
                        const data = {
                            size: size[0].count as number,
                            data: feed_list.slice(0, limit_num),
                            hasNext,
                            cursor: hasNext ? encodeFeedCursor(feed_list[limit_num - 1]) : null
                        };

                        // 添加HTTP缓存控制头
                        const maxAgeSeconds = Math.floor(SERVER_CACHE_CONFIG.FEEDS.LIST / 1000);
                        const headers = await HttpCacheControl.getFullCacheHeaders(data, maxAgeSeconds, true);
                        Object.entries(headers).forEach(([key, value]) => {
                            set.headers[key] = value;
                        });

                        return data;
                    } else {
                        // 安全的page参数解析
                        const pageParseResult = safeParsePage(page || '1');
                        if (!pageParseResult.success) {
                            set.status = 400;
                            return `Invalid page parameter: ${pageParseResult.error}`;
                        }

                        page_num = pageParseResult.value! - 1; // 转换为0基索引
                        cacheKey = `feeds_v2_type:${type}_page:${page_num}_limit:${limit_num}_sort:${effectiveSort}`;
                        
                        // 检查缓存是否存在（草稿/未列出列表不读公共缓存）
                        const isNormalType = type === undefined || type === 'normal' || type === '';
                        const cached = isNormalType ? await cache.get(cacheKey) : null;
                        
                        // 如果存在缓存，检查If-None-Match和ETag是否匹配
                        if (cached && cached.etag) {
                            // 添加HTTP缓存控制头
                            const maxAgeSeconds = Math.floor(SERVER_CACHE_CONFIG.FEEDS.LIST / 1000);
                            const headers = HttpCacheControl.getCacheControlHeaders(maxAgeSeconds, true);
                            headers['ETag'] = cached.etag;
                            
                            Object.entries(headers).forEach(([key, value]) => {
                                set.headers[key] = value;
                            });
                            
                            if (HttpCacheControl.isNotModified(request, cached.etag)) {
                                set.status = 304;
                                return null;
                            }
                            
                            return cached;
                        }

                        // 如果缓存不存在或已过期，从数据库获取（count 与列表并行）
                        const feedsDataPromise = db.query.feeds.findMany({
                        where: where,
                        columns: feedListColumns(admin),
                        with: {
                            hashtags: {
                                columns: {},
                                with: {
                                    hashtag: {
                                        columns: { id: true, name: true }
                                    }
                                }
                            }, user: {
                                columns: { id: true, username: true, avatar: true }
                            }
                        },
                            orderBy: feedListOrderBy(effectiveSort),
                        offset: page_num * limit_num,
                        limit: limit_num + 1,
                    });
                    const [sizeRows, feedsData] = await Promise.all([getSize(), feedsDataPromise]);
                    size = sizeRows;

                    // 访问统计与回填/dims 并行
                    const feedIds2 = feedsData.map(f => f.id);
                    const [visitStatsMap2, coverDims2] = await Promise.all([
                        getBatchVisitStats(db, feedIds2),
                        (async () => {
                            await backfillSummaryCover(db, feedsData as any);
                            return getImageDims(db, feedsData.map((f: any) => f.cover));
                        })(),
                    ]);
                    const processedFeeds2 = feedsData.map((row: any) => toFeedListItem(row, visitStatsMap2.get(row.id), coverDims2));

                    feed_list = processedFeeds2;
                    }
                    
                    let nextCursor = null;
                    if (feed_list.length === limit_num + 1) {
                        feed_list.pop();
                        hasNext = true;
                        nextCursor = effectiveSort === 'popular' ? null : encodeFeedCursor(feed_list[feed_list.length - 1]);
                    }
                    
                    const data = {
                        size: size[0].count,
                        data: feed_list,
                        hasNext,
                        cursor: nextCursor,
                        page: page_num + 1,
                        limit: limit_num
                    }
                    
                    // 添加缓存控制头
                    const result = {
                        size: size[0].count as number,
                        data: data.data,
                        hasNext: data.hasNext,
                        cursor: data.cursor,
                        page: data.page,
                        limit: data.limit
                    };

                    // 生成ETag并设置HTTP缓存控制头
                    const maxAgeSeconds = Math.floor(SERVER_CACHE_CONFIG.FEEDS.LIST / 1000);
                    // ETag 只用 id/更新时间/总数等小字段，不再对整页 JSON 做 SHA-1
                    const etag = await HttpCacheControl.generateETag({
                        ids: result.data.map((f: any) => f.id).join(','),
                        size: result.size,
                        latest: result.data.reduce((m: number, f: any) => Math.max(m, new Date(f.updatedAt || f.createdAt).getTime() || 0), 0),
                        pv: result.data.reduce((m: number, f: any) => m + (f.pv || 0), 0),
                    });
                    const headers = HttpCacheControl.getCacheControlHeaders(maxAgeSeconds, true);
                    headers['ETag'] = etag;
                    
                    Object.entries(headers).forEach(([key, value]) => {
                        set.headers[key] = value;
                    });

                    // 存储ETag到缓存中（仅公开列表进公共缓存）
                    if ((type === undefined || type === 'normal' || type === '') && cacheKey) {
                        const resultWithEtag = { ...result, etag };
                        await cache.set(cacheKey, resultWithEtag);
                    }

                    return result;
                }, {
                    query: t.Object({
                        page: t.Optional(t.Numeric()),
                        limit: t.Optional(t.Numeric()),
                        type: t.Optional(t.String()),
                        cursor: t.Optional(t.String()),
                        sort: t.Optional(t.String()),
                        sortByTime: t.Optional(t.Boolean()),
                        lightweight: t.Optional(t.Boolean())
                    })
                })
                .get('/timeline', async () => {
                    const db: DB = getDB();
                    const where = and(eq(feeds.draft, 0), eq(feeds.listed, 1));

                    return (await db.query.feeds.findMany({
                        where: where,
                        columns: {
                            id: true,
                            title: true,
                            createdAt: true,
                        },
                        orderBy: [desc(feeds.createdAt), desc(feeds.updatedAt)],
                        limit: 500, // CPU防护：时间轴只取最近500篇
                    }))
                })
                .post('/', async ({ admin, set, uid, body: { title, alias, listed, content, summary, summarySource, cover, coverSource, draft, tags, createdAt } }) => {
                    const db: DB = getDB();
                    if (!admin) {
                        set.status = 403;
                        return 'Permission denied';
                    }
                    if (!uid) {
                        set.status = 401;
                        return 'Unauthorized';
                    }
                    if (!title) {
                        set.status = 400;
                        return 'Title is required';
                    }
                    if (!content) {
                        set.status = 400;
                        return 'Content is required';
                    }

                    try {
                        if (alias) {
                            const existAlias = await db.query.feeds.findFirst({
                                where: eq(feeds.alias, alias)
                    });
                            if (existAlias) {
                        set.status = 400;
                                return 'Alias already exists';
                            }
                    }
                        
                    const date = createdAt ? new Date(createdAt) : new Date();
                    const precomputed = computeSummaryCover(content, summary);
                    // 来源：主人填的摘要=manual（永不被 AI 覆盖），写作页 AI 预览填入=ai，
                    // 留空自动截取=excerpt（可被 AI 摘要替换）
                    const resolvedSource = summary?.trim()
                        ? (summarySource === 'ai' ? 'ai' : 'manual') : 'excerpt';
                    const resolvedCover = resolveCover({ cover, coverSource, precomputedCover: precomputed.cover });
                    const result = await db.insert(feeds).values({
                        title,
                        content,
                        summary: precomputed.summary,
                        summarySource: resolvedSource,
                        contentHash: await contentHash(content),
                        aiSummaryStatus: resolvedSource === 'ai' ? 'done' : 'idle',
                        cover: resolvedCover.cover,
                        coverSource: resolvedCover.coverSource,
                        uid,
                        alias,
                        listed: listed ? 1 : 0,
                        draft: draft ? 1 : 0,
                        createdAt: date,
                        updatedAt: date
                    }).returning({ insertedId: feeds.id });
                        
                        if (tags && tags.length > 0) {
                    await bindTagToPost(db, result[0].insertedId, tags);
                        }

                    // 使用完整的缓存清理策略，确保多用户缓存同步
                    await clearFeedCache(result[0].insertedId, alias || null, alias || null);

                    if (result.length === 0) {
                        set.status = 500;
                        return 'Failed to insert';
                    } else {
                        // 自动同步文件引用，失败只记录日志不影响主流程
                        try {
                            await syncFeedFileReferences(db, result[0].insertedId, content, uid);
                        } catch (e: any) {
                            console.error('syncFeedFileReferences自动同步失败:', e);
                        }

                        // 发文自动 AI 摘要（异步入队，不阻塞发布；人工摘要跳过）
                        await maybeAutoSummary(result[0].insertedId, {
                            draft: !!draft, summarySource: resolvedSource, content,
                        });
                        // 设置HTTP缓存控制头，确保发布操作立即生效
                        set.headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
                        set.headers['Pragma'] = 'no-cache';
                        set.headers['Expires'] = '0';

                        return result[0];
                        }
                    } catch (error) {
                        console.error("Error creating feed:", error);
                        set.status = 500;
                        const err = error as any;
                        return err?.message ? `${err.message}\n${err.stack || ''}` : String(err);
                    }
                }, {
                    body: t.Object({
                        title: t.String(),
                        content: t.String(),
                        summary: t.String(),
                        summarySource: t.Optional(t.String()),
                        cover: t.Optional(t.String()),
                        coverSource: t.Optional(t.String()),
                        alias: t.Optional(t.String()),
                        draft: t.Boolean(),
                        listed: t.Boolean(),
                        createdAt: t.Optional(t.Date()),
                        tags: t.Array(t.String())
                    })
                })
                .get('/:id', async ({ params: { id }, set, headers, request, uid, admin }) => {
                    const db: DB = getDB();
                    
                    // 安全的ID解析
                    const parseResult = safeParseId(id);
                    let id_num: number | undefined;
 
                    if (parseResult.success) {
                        id_num = parseResult.value;
                    }

                    const cache = PublicCache();
                    const cacheKey = `feed_id:${id}`;
                    
                    // 检查缓存中是否已有数据
                    const cached = await cache.get(cacheKey);
                    
                    // 如果有缓存且包含etag，设置HTTP缓存控制头
                    // 仅公开文章缓存可直接返回；草稿/未列出/旧格式缓存一律回源判权限
                    if (isCacheableFeedSnapshot(cached)) {
                        const etag = (cached as any).etag;
                        // 添加HTTP缓存控制头
                        const maxAgeSeconds = Math.floor(SERVER_CACHE_CONFIG.FEEDS.SINGLE / 1000);
                        const cacheHeaders = HttpCacheControl.getCacheControlHeaders(maxAgeSeconds, true);
                        cacheHeaders['ETag'] = etag;
                        
                        Object.entries(cacheHeaders).forEach(([key, value]) => {
                            if (value) {
                                set.headers[key] = value;
                            }
                        });
                        
                        const ifNoneMatch = headers['if-none-match'];
                        if (ifNoneMatch && ifNoneMatch === etag) {
                            set.status = 304;
                            return null;
                        }
                        
                        return cached;
                    }
                    
                    // 支持通过ID或别名查询
                    const whereCondition = id_num
                        ? or(eq(feeds.id, id_num), eq(feeds.alias, id))
                        : eq(feeds.alias, id);

                    const feed = await db.query.feeds.findFirst({
                        where: whereCondition,
                        with: {
                            hashtags: {
                                columns: {},
                                with: {
                                    hashtag: {
                                        columns: { id: true, name: true }
                                    }
                                }
                            }, user: {
                                // 作者卡真数据：认证徽标(permission)与加入年份(createdAt)
                                columns: { id: true, username: true, avatar: true, permission: true, createdAt: true }
                            }
                        }
                    });
                    
                    if (!feed) {
                        set.status = 404;
                        return 'Not found';
                    }
                    
                    // 权限检查 - 在缓存之前进行
                    if (!canViewFeed(feed, uid, admin)) {
                        set.status = 403;
                        return 'Permission denied';
                    }

                    if (!feed.summary || feed.cover === null || feed.cover === undefined) {
                        const precomputed = computeSummaryCover(feed.content, feed.summary);
                        feed.summary = precomputed.summary;
                        feed.cover = precomputed.cover;
                        try { await db.update(feeds).set(precomputed).where(eq(feeds.id, feed.id)); } catch {}
                    }
                    const { hashtags, ...other } = feed;
                    const hashtags_flatten = hashtags.map((f) => f.hashtag);
                
                    // 文章访问统计
                    const enableVisit = isPublicFeed(feed);
                    let pv = 0;
                    let uv = 0;
                    if (enableVisit) {
                        const ip = headers['cf-connecting-ip'] || headers['x-real-ip'] || "UNK"
                        await db.insert(visits).values({
                            feedId: feed.id,
                            ip,
                        });

                        // 清理访问统计缓存，确保多用户缓存同步
                        const cache = PublicCache();
                        await cache.delete(`visit_stats_${feed.id}`, false);
                        await cache.delete('website_stats', false);

                        // 简化访问统计
                        const stats = await db.select({
                            pv: count(),
                            uv: sql<number>`COUNT(DISTINCT ${visits.ip})`
                        }).from(visits)
                            .where(eq(visits.feedId, feed.id));

                        if (stats && stats.length > 0) {
                            pv = stats[0].pv;
                            uv = stats[0].uv as number;
                        }
                    }

                    // 首图+正文图宽高：前端预留 aspect-ratio 防 CLS（存量无 dims 不附带）
                    const imageDimsMap = await getImageDims(db, [feed.cover, ...extractContentImageUrls(feed.content)]);
                    const coverDims = feed.cover ? imageDimsMap.get(feed.cover) : undefined;
                    const data = {
                        ...other,
                        avatar: feed.cover ? feed.cover : undefined,
                        coverWidth: coverDims?.width,
                        coverHeight: coverDims?.height,
                        imageDims: Object.fromEntries(imageDimsMap),
                        hashtags: hashtags_flatten,
                        pv,
                        uv
                    };

                    // 只有公开且已列出文章才进入公共缓存
                    const shouldCache = isPublicFeed(feed);
                    if (shouldCache) {
                        // 计算缓存时间（秒）
                        const maxAgeSeconds = Math.floor(SERVER_CACHE_CONFIG.FEEDS.SINGLE / 1000);
                        
                        // 生成ETag
                        const etag = await HttpCacheControl.generateETag(data);
                        
                        // 设置缓存控制头
                        set.headers['Cache-Control'] = HttpCacheControl.getCacheControlHeader(maxAgeSeconds, false);
                        set.headers['ETag'] = etag;
                        set.headers['Vary'] = 'Accept-Encoding';
                        
                        // 检查是否需要返回304
                        if (HttpCacheControl.isETagMatched(headers, etag)) {
                            set.status = 304;
                            return;
                        }
                        
                        // 为头部添加CORS相关配置
                        set.headers['Access-Control-Expose-Headers'] = 'ETag, Cache-Control, Vary';
                        
                        // 存储ETag到缓存中
                        const resultWithEtag = { ...data, etag };
                        await cache.set(cacheKey, resultWithEtag);
                    }
                    
                    return data;
                })
                .get("/adjacent/:id", async ({ set, params: { id } }) => {
                    const db: DB = getDB();
                    let id_num: number;

                    // 安全的ID解析
                    const parseResult = safeParseId(id);
                    if (parseResult.success) {
                        id_num = parseResult.value!;
                    } else {
                        // 如果不是有效数字，尝试作为别名查询
                        const aliasRecord = await db
                            .select({ id: feeds.id })
                            .from(feeds)
                            .where(eq(feeds.alias, id));
                        if (aliasRecord.length === 0) {
                            set.status = 404;
                            return "Not found";
                        }
                        id_num = aliasRecord[0].id;
                    }

                    const feed = await db.query.feeds.findFirst({
                        where: eq(feeds.id, id_num),
                        columns: {createdAt: true},
                    });
                    if (!feed) {
                        set.status = 404;
                        return "Not found";
                    }
                    const created_at = feed.createdAt;

                    const cache = PublicCache();
                    function formatAndCacheData(
                        feed: any,
                        feedDirection: "previous_feed" | "next_feed",
                    ) {
                        if (feed) {
                            const hashtags_flatten = feed.hashtags.map((f: any) => f.hashtag);
                            const summary = feed.summary || '';
                            const avatar = feed.cover ? feed.cover : undefined;

                            const cacheKey = `${feed.id}_${feedDirection}_${id_num}`;
                            const cacheData = {
                            id: feed.id,
                            title: feed.title,
                            summary: summary,
                            hashtags: hashtags_flatten,
                            createdAt: feed.createdAt,
                            updatedAt: feed.updatedAt,
                            avatar: avatar, // 添加avatar字段
                            };
                            cache.set(cacheKey, cacheData);
                            return cacheData;
                        }
                        return null;
                    }
                    const getPreviousFeed = async () => {
                        const previousFeedCached = await cache.getBySuffix(
                            `previous_feed_${id_num}`,
                        );
                        if (previousFeedCached && previousFeedCached.length > 0) {
                            return previousFeedCached[0];
                        } else {
                            const tempPreviousFeed = await db.query.feeds.findFirst({
                                where: and(
                                    and(eq(feeds.draft, 0), eq(feeds.listed, 1)),
                                    lt(feeds.createdAt, created_at),
                                ),
                                orderBy: [desc(feeds.createdAt)],
                                columns: feedListColumns(false),
                                with: {
                                    hashtags: {
                                        columns: {},
                                        with: {
                                            hashtag: {
                                                columns: { id: true, name: true },
                                            },
                                        },
                                    },
                                    user: {
                                        columns: { id: true, username: true, avatar: true },
                                    },
                                },
                            });
                            await backfillSummaryCover(db, tempPreviousFeed ? [tempPreviousFeed as any] : []);
                            return formatAndCacheData(tempPreviousFeed, "previous_feed");
                        }
                    };
                    const getNextFeed = async () => {
                        const nextFeedCached = await cache.getBySuffix(
                            `next_feed_${id_num}`,
                        );
                        if (nextFeedCached && nextFeedCached.length > 0) {
                            return nextFeedCached[0];
                        } else {
                            const tempNextFeed = await db.query.feeds.findFirst({
                                where: and(
                                    and(eq(feeds.draft, 0), eq(feeds.listed, 1)),
                                    gt(feeds.createdAt, created_at),
                                ),
                                orderBy: [asc(feeds.createdAt)],
                                columns: feedListColumns(false),
                                with: {
                                    hashtags: {
                                        columns: {},
                                        with: {
                                            hashtag: {
                                                columns: { id: true, name: true },
                                            },
                                        },
                                    },
                                    user: {
                                        columns: { id: true, username: true, avatar: true },
                                    },
                                },
                            });
                            await backfillSummaryCover(db, tempNextFeed ? [tempNextFeed as any] : []);
                            return formatAndCacheData(tempNextFeed, "next_feed");
                        }
                    };

                    const [previousFeed, nextFeed] = await Promise.all([
                        getPreviousFeed(),
                        getNextFeed(),
                    ]);
                    return {
                        previousFeed,
                        nextFeed,
                    };
                })
                .post('/:id', async ({
                    admin,
                    set,
                    uid,
                    params: { id },
                    body: { title, listed, content, summary, summarySource, cover, coverSource, alias, draft, top, tags, createdAt }
                }) => {
                    const db: DB = getDB();

                    // 安全的ID解析
                    const parseResult = safeParseId(id);
                    if (!parseResult.success) {
                        set.status = 400;
                        return `Invalid feed ID: ${parseResult.error}`;
                    }

                    const id_num = parseResult.value!;
                    const feed = await db.query.feeds.findFirst({
                        where: eq(feeds.id, id_num)
                    });
                    if (!feed) {
                        set.status = 404;
                        return 'Not found';
                    }
                    if (feed.uid !== uid && !admin) {
                        set.status = 403;
                        return 'Permission denied';
                    }
                    const precomputed = content !== undefined
                        ? computeSummaryCover(content, summary)
                        : undefined;
                    // 来源判定：本次明确填了新摘要→manual/ai；清空→excerpt；
                    // 未动摘要（与库中一致）→保留原来源，人工摘要改正文也不被覆盖
                    const resolvedSource = summary === undefined ? feed.summarySource
                        : !summary.trim() ? 'excerpt'
                        : summary === feed.summary ? feed.summarySource
                        : (summarySource === 'ai' ? 'ai' : 'manual');
                    const resolvedCover = resolveCover({
                        cover, coverSource,
                        existingCover: feed.cover, existingSource: (feed as any).coverSource,
                        precomputedCover: precomputed ? precomputed.cover : (feed.cover ?? ''),
                    });
                    const newHash = content !== undefined ? await contentHash(content) : undefined;
                    const contentChanged = newHash !== undefined && newHash !== feed.contentHash;
                    await db.update(feeds).set({
                        title,
                        content,
                        summary: precomputed ? precomputed.summary : summary,
                        summarySource: resolvedSource,
                        contentHash: newHash,
                        aiSummaryStatus: resolvedSource === 'ai' && !contentChanged ? 'done'
                            : contentChanged && resolvedSource !== 'manual' ? 'idle' : undefined,
                        cover: resolvedCover.cover,
                        coverSource: resolvedCover.coverSource,
                        alias,
                        top,
                        listed: listed ? 1 : 0,
                        draft: draft ? 1 : 0,
                        createdAt: createdAt ? new Date(createdAt) : undefined,
                        updatedAt: new Date()
                    }).where(eq(feeds.id, id_num));
                    if (tags) {
                        await bindTagToPost(db, id_num, tags);
                    }
                    await clearFeedCache(id_num, feed.alias, alias || null);
                    // 自动同步文件引用（content 清空为空串也要同步，触发零引用清关联；
                    // undefined 表示本次未改正文，不动关联）
                    if (content !== undefined) {
                        await syncFeedFileReferences(db, id_num, content, uid);
                    }
                    // 正文变化且非人工摘要→异步重生成 AI 摘要（不阻塞保存）
                    if (contentChanged) {
                        await maybeAutoSummary(id_num, {
                            draft: draft !== undefined ? !!draft : feed.draft === 1,
                            summarySource: resolvedSource, content: content!,
                        });
                    }

                    // 设置简单的HTTP缓存控制头，确保更新操作立即生效
                    set.headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
                    set.headers['Pragma'] = 'no-cache';
                    set.headers['Expires'] = '0';

                    return 'Updated';
                }, {
                    body: t.Object({
                        title: t.Optional(t.String()),
                        alias: t.Optional(t.String()),
                        content: t.Optional(t.String()),
                        summary: t.Optional(t.String()),
                        summarySource: t.Optional(t.String()),
                        cover: t.Optional(t.String()),
                        coverSource: t.Optional(t.String()),
                        listed: t.Boolean(),
                        draft: t.Optional(t.Boolean()),
                        createdAt: t.Optional(t.Date()),
                        tags: t.Optional(t.Array(t.String())),
                        top: t.Optional(t.Integer())
                    })
                })
                .post('/top/:id', async ({
                    admin,
                    set,
                    uid,
                    params: { id },
                    body: { top }
                }) => {
                    const db: DB = getDB();

                    // 安全的ID解析
                    const parseResult = safeParseId(id);
                    if (!parseResult.success) {
                        set.status = 400;
                        return `Invalid feed ID: ${parseResult.error}`;
                    }

                    const id_num = parseResult.value!;
                    const feed = await db.query.feeds.findFirst({
                        where: eq(feeds.id, id_num)
                    });
                    if (!feed) {
                        set.status = 404;
                        return 'Not found';
                    }
                    if (feed.uid !== uid && !admin) {
                        set.status = 403;
                        return 'Permission denied';
                    }
                    await db.update(feeds).set({
                        top
                    }).where(eq(feeds.id, feed.id));
                    await clearFeedCache(feed.id, null, null);

                    // 设置HTTP缓存控制头，确保置顶操作立即生效
                    set.headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
                    set.headers['Pragma'] = 'no-cache';
                    set.headers['Expires'] = '0';

                    return 'Updated';
                }, {
                    body: t.Object({
                        top: t.Integer()
                    })
                })
                .delete('/:id', async ({ admin, set, uid, params: { id } }) => {
                    const db: DB = getDB();

                    // 安全的ID解析
                    const parseResult = safeParseId(id);
                    if (!parseResult.success) {
                        set.status = 400;
                        return `Invalid feed ID: ${parseResult.error}`;
                    }

                    const id_num = parseResult.value!;
                    const feed = await db.query.feeds.findFirst({
                        where: eq(feeds.id, id_num)
                    });
                    if (!feed) {
                        set.status = 404;
                        return 'Not found';
                    }
                    if (feed.uid !== uid && !admin) {
                        set.status = 403;
                        return 'Permission denied';
                    }
                    try {
                        await db.delete(feeds).where(eq(feeds.id, id_num));
                        await clearFeedCache(id_num, feed.alias, null);

                        // 设置简单的HTTP缓存控制头，确保删除操作立即生效
                        set.headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
                        set.headers['Pragma'] = 'no-cache';
                        set.headers['Expires'] = '0';

                        return 'Deleted';
                    } catch (error) {
                        console.error(`Error deleting feed ${id_num}:`, error);
                        set.status = 500;
                        return 'Failed to delete feed';
                    }
                })
        )
        .get('/search/:keyword', async ({ admin, params: { keyword }, query: { page, limit } }) =>
            searchHandler(admin, keyword, page, limit), {
            query: t.Object({
                page: t.Optional(t.Numeric()),
                limit: t.Optional(t.Numeric()),
            })
        })
        .get('/search', async ({ admin, query: { keyword, page, limit } }) =>
            searchHandler(admin, keyword || '', page, limit), {
            query: t.Object({
                keyword: t.Optional(t.String()),
                page: t.Optional(t.Numeric()),
                limit: t.Optional(t.Numeric()),
            })
        })
        .get('/search/', async ({ admin, query: { keyword, page, limit } }) =>
            searchHandler(admin, keyword || '', page, limit), {
            query: t.Object({
                keyword: t.Optional(t.String()),
                page: t.Optional(t.Numeric()),
                limit: t.Optional(t.Numeric()),
            })
        })
        .post('wp', async ({ set, admin, body: { data } }) => {
            const db: DB = getDB();
            if (!admin) {
                set.status = 403;
                return 'Permission denied';
            }
            if (!data) {
                set.status = 400;
                return 'Data is required';
            }
            const xml = await data.text();
            const parser = getXMLParser(); // 使用单例XMLParser
            const result = await parser.parse(xml)
            const items = result.rss.channel.item;
            if (!items) {
                set.status = 404;
                return 'No items found';
            }
            // 优化：限制导入数量，避免CPU超时
            const maxImportItems = 100;
            const limitedItems = Array.isArray(items) ? items.slice(0, maxImportItems) : [items];

            const feedItems: FeedItem[] = limitedItems?.map((item: any) => {
                const createdAt = new Date(item?.['wp:post_date']);
                const updatedAt = new Date(item?.['wp:post_modified']);
                const draft = item?.['wp:status'] !== 'publish';
                const contentHtml = item?.['content:encoded'];

                // 优化：限制内容长度，避免处理过大的文章
                const limitedContentHtml = contentHtml && contentHtml.length > 50000
                    ? contentHtml.slice(0, 50000) + '...'
                    : contentHtml;

                const content = html2md(limitedContentHtml || '');
                const summary = markdownToPlainText(content, 300);
                let tags = item?.['category'];
                if (tags && Array.isArray(tags)) {
                    tags = tags.map((tag: any) => tag + '').slice(0, 10); // 限制标签数量
                } else if (tags && typeof tags === 'string') {
                    tags = [tags];
                }
                return {
                    title: item.title,
                    summary,
                    content,
                    draft,
                    createdAt,
                    updatedAt,
                    tags
                };
            });

            let success = 0;
            let skipped = 0;
            let skippedList: { title: string, reason: string }[] = [];

            // 添加超时保护
            const importStartTime = Date.now();
            const maxImportTime = 25000; // 25秒超时

            for (const item of feedItems) {
                // 检查是否超时
                if (Date.now() - importStartTime > maxImportTime) {
                    console.warn('WordPress导入超时，停止处理剩余文章');
                    break;
                }

                if (!item.content) {
                    skippedList.push({ title: item.title, reason: "no content" });
                    skipped++;
                    continue;
                }

                try {
                    const exist = await db.query.feeds.findFirst({
                        where: eq(feeds.content, item.content)
                    });
                    if (exist) {
                        skippedList.push({ title: item.title, reason: "content exists" });
                        skipped++;
                        continue;
                    }
                    const result = await db.insert(feeds).values({
                        title: item.title,
                        content: item.content,
                        summary: item.summary,
                        cover: extractImage(item.content) ?? '',
                        uid: 1,
                        listed: 1,
                        draft: item.draft ? 1 : 0,
                        createdAt: item.createdAt,
                        updatedAt: item.updatedAt
                    }).returning({ insertedId: feeds.id });
                    if (item.tags) {
                        await bindTagToPost(db, result[0].insertedId, item.tags);
                    }
                    success++;
                } catch (e) {
                    console.error(`WordPress导入文章失败: ${item.title}`, e);
                    skippedList.push({ title: item.title, reason: "import error" });
                    skipped++;
                }
            }
            PublicCache().deletePrefix('feeds_');

            // 设置HTTP缓存控制头，确保WordPress导入立即生效
            set.headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
            set.headers['Pragma'] = 'no-cache';
            set.headers['Expires'] = '0';

            return {
                success,
                skipped,
                skippedList
            };
        }, {
            body: t.Object({
                data: t.File()
            })
        })
}

export { syncFeedFileReferences };

type FeedItem = {
    title: string;
    summary: string;
    content: string;
    draft: boolean;
    createdAt: Date;
    updatedAt: Date;
    tags?: string[];
}

async function clearFeedCache(id: number, alias: string | null, newAlias: string | null) {
    const cache = PublicCache()

    // 简化的缓存清理策略 - 只清理核心缓存

    // 1. 文章列表缓存
    await cache.deletePrefix('feeds_');

    // 2. 单篇文章缓存
    await cache.delete(`feed_id:${id}`, false);

    // 3. 处理别名缓存
    if (alias && alias !== newAlias) {
        await cache.delete(`feed_id:${alias}`, false);
    }
    if (newAlias && newAlias !== alias) {
        await cache.delete(`feed_id:${newAlias}`, false);
    }
}

import { extractFileReferences, filterFileReferences } from '../utils/file-references';

// 优化：同步文件引用到files/feed_files，添加限制避免CPU超时
async function syncFeedFileReferences(db: any, feedId: number, content: string, userId: number) {
  if (!feedId || typeof feedId !== 'number' || !Number.isFinite(feedId)) {
    throw new Error('syncFeedFileReferences: feedId 无效，当前值为 ' + String(feedId));
  }
  // 直接使用 schema 导出的表对象
  const filesTable = files;
  const feedFilesTable = feedFiles;
  try {
    const filteredRefs = filterFileReferences(extractFileReferences(content), normalizePath);

    // 零引用必须清旧关联：此前提前返回，删光引用的文章留下永久幽灵引用，
    // 文件永远被 409 拦住、手动全量同步也修不好（2026-12-14 审查 P0）。
    if (filteredRefs.length === 0) {
      await db.delete(feedFilesTable).where(eq(feedFilesTable.feedId, feedId));
      return;
    }
    // 查询已存在的files（只查标准化后的路径）
    const allPaths = filteredRefs;
    let filesInDb = [];
    try {
      filesInDb = await db.select({id: filesTable.id, path: filesTable.path}).from(filesTable).where(inArray(filesTable.path, allPaths));
    } catch (e) {
      filesInDb = [];
    }
    if (!Array.isArray(filesInDb)) filesInDb = [];
    const pathToId = new Map<string, number>();
    for (const f of filesInDb) {
      if (typeof f.path === 'string') {
        pathToId.set(normalizePath(f.path), f.id);
      }
    }
    for (const path of filteredRefs) {
      if (!path || typeof path !== 'string') continue;
      const name = path.split('/').pop() || path;
      if (!pathToId.has(path)) {
        try {
          const meta = await getR2FileMeta(path);
          if (!meta || typeof meta !== 'object' || !meta.size || !meta.mimeType) {
            continue;
          }
          const mimeType = meta.mimeType || 'application/octet-stream';
          const size = meta.size || 0;
          const hash = meta.hash || '';
          const parentPath = '/' + path.split('/')[1];
          const name = meta.filename || path.split('/').pop() || path;
          // 查重
          let exist = await db.select({id: filesTable.id}).from(filesTable).where(eq(filesTable.path, path));
          if (exist && exist.length > 0) {
            // 构建更新数据，保护现有文件名
            const updateData: any = {
              size,
              mimeType,
              userId: 1,
              hash,
              parentPath,
              modifiedAt: new Date(),
            };

            // 只有当R2有filename元信息时才更新name
            if (meta.filename) {
              updateData.name = meta.filename;
            }

            await db.update(filesTable).set(updateData).where(eq(filesTable.path, path));
            pathToId.set(path, exist[0].id);
          } else {
            const insertRes = await db.insert(filesTable).values({
              path,
              name,
              size,
              mimeType,
              userId: 1,
              parentPath,
              hash
            }).returning({id: filesTable.id});
            if (insertRes && Array.isArray(insertRes) && insertRes[0] && typeof insertRes[0].id === 'number') {
              pathToId.set(path, insertRes[0].id);
            } else {
              continue;
            }
          }
        } catch (e) {
          continue;
        }
      } else {
        await db.update(filesTable).set({ name }).where(eq(filesTable.path, path));
      }
    }
    // 先清空旧关联
    await db.delete(feedFilesTable).where(eq(feedFilesTable.feedId, feedId));
    // 插入新关联
    let order = 0;
    for (const path of filteredRefs) {
      if (!path || typeof path !== 'string') continue;
      const fileId = pathToId.get(path);
      if (typeof fileId !== 'number' || !Number.isFinite(fileId)) {
        continue;
      }
      try {
        await db.insert(feedFilesTable).values({
          feedId,
          fileId,
          relationType: 'embed',
          displayOrder: order++
        });
      } catch (e) {
        continue;
      }
    }
  } catch (e) {
    throw e;
  }
}
