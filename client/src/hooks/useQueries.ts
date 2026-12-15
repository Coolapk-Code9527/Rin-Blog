import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { CACHE_KEYS } from '../lib/cacheKeys'
import { CACHE_TIMES } from '../lib/queryClient'
import { client } from '../main'
import { headersWithAuth } from '../utils/auth'
import { ApiTypeChecker } from '../types/api'

// 类型定义
interface PublishFeedData {
  id?: number;
  title: string;
  content: string;
  summary: string;
  summarySource?: string;
  cover?: string;
  coverSource?: string;
  alias?: string;
  tags: string[];
  draft: boolean;
  listed: boolean;
  createdAt?: Date;
}

interface DeleteCommentData {
  commentId: number;
  feedId: string;
}

interface TopFeedData {
  feedId: number;
  top: number;
}

// 安全的错误处理函数 - 增强版本，包含类型验证
function createApiError(response: any, defaultMessage: string = 'API request failed'): Error {
  // 首先验证响应结构
  if (!ApiTypeChecker.isValidTreatyResponse(response) && !ApiTypeChecker.isValidSimpleResponse(response)) {
    console.warn('Invalid API response structure:', response);
    return new Error(`${defaultMessage}: Invalid response structure`);
  }

  if (response.error) {
    // 安全地提取错误信息，并把 HTTP status 挂到 Error 上，
    // 否则 queryClient 的「4xx 不重试」判定永远拿不到 status
    const errorValue = response.error.value;
    const message = typeof errorValue === 'string'
      ? errorValue
      : (typeof errorValue === 'object' && errorValue !== null && 'message' in errorValue)
        ? (errorValue as any).message
        : `${defaultMessage}: ${JSON.stringify(errorValue)}`;
    const error = new Error(message) as Error & { status?: number };
    error.status = (response.error as any).status;
    return error;
  }
  return new Error(defaultMessage);
}

// 参数验证工具函数
function validatePaginationParams(page: number, limit: number): { page: number; limit: number } {
  const safePage = Math.max(1, Math.floor(page || 1));
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit || 10))); // 限制最大100条
  return { page: safePage, limit: safeLimit };
}

// 文章类型枚举 - 与现有useFeedsCache保持一致
export type FeedType = 'draft' | 'unlisted' | 'normal' | 'all';

// 文章数据结构 - 与现有useFeedsCache保持一致
export interface FeedsData {
  data: any[];
  size: number;
  page?: number;
  limit?: number;
  hasNext?: boolean;
  // 下一页游标（v2: top|createdAt毫秒|id），无下一页时为 null
  cursor?: string | null;
}

export type FeedListSort = 'latest' | 'oldest' | 'popular' | 'time';

// useFeedsCache配置接口 - 与现有接口保持一致
interface UseFeedsCacheConfig {
  type?: FeedType;
  page?: number;
  limit?: number;
  sort?: FeedListSort;
  sortByTime?: boolean;
  cursor?: string | null;
  staleTime?: number;
  enabled?: boolean;
}

// 获取文章列表 - 兼容现有useFeedsCache接口
export function useFeeds(config: UseFeedsCacheConfig = {}) {
  const {
    type = 'all',
    page = 1,
    limit = 20,
    sort,
    sortByTime = false,
    cursor = null,
    enabled = true
  } = config;
  // 单页数量钳制在 1..100，禁止再用 9999 一次拉全量
  const { page: safePage, limit: safeLimit } = validatePaginationParams(page, limit);
  const effectiveSort: FeedListSort = sort ?? (sortByTime ? 'time' : 'latest');

  const result = useQuery({
    // 页码/每页数/排序/游标都进 key，否则翻页会命中第一页缓存（失效仍按 'feeds' 前缀匹配）
    queryKey: [...CACHE_KEYS.feeds(type), safePage, safeLimit, effectiveSort, cursor || ''],
    // 翻页时保留上一页防闪烁；切换列表类型/排序则不串旧数据
    placeholderData: (previousData: FeedsData | undefined, previousQuery: { queryKey: readonly unknown[] } | undefined) =>
      previousQuery && previousQuery.queryKey[1] === type && previousQuery.queryKey[4] === effectiveSort
        ? previousData
        : undefined,
    staleTime: CACHE_TIMES.SHORT,  // 文章列表2分钟过期，确保及时更新
    queryFn: async (): Promise<FeedsData> => {
      const response = await client.feed.index.get({
        query: {
          page: safePage,
          limit: safeLimit,
          type,
          lightweight: true,
          sort: effectiveSort,
          ...(cursor ? { cursor } : {})
        },
        headers: headersWithAuth()
      });

      if (response.error) {
        throw createApiError(response, 'Failed to fetch feeds');
      }

      if (!response.data || typeof response.data === 'string') {
        throw new Error('Invalid response data');
      }

      const apiData = response.data as any;

      return {
        data: Array.isArray(apiData.data) ? apiData.data : [],
        size: typeof apiData.size === 'number' ? apiData.size : 0,
        page: typeof apiData.page === 'number' ? apiData.page : safePage,
        limit: typeof apiData.limit === 'number' ? apiData.limit : safeLimit,
        hasNext: typeof apiData.hasNext === 'boolean' ? apiData.hasNext : false,
        cursor: typeof apiData.cursor === 'string' ? apiData.cursor : null
      } as FeedsData;
    },
    enabled
  });

  // 返回与现有useFeedsCache兼容的接口
  return {
    data: result.data,
    loading: result.isLoading,
    error: result.error,
    invalidate: result.refetch,
    // 提供便捷的数据访问 - 与现有接口保持一致
    feeds: result.data?.data || [],
    totalSize: result.data?.size || 0,
    currentPage: result.data?.page || safePage,
    pageLimit: result.data?.limit || safeLimit,
    hasNext: result.data?.hasNext || false,
    cursor: result.data?.cursor ?? null,
    isFetching: result.isFetching
  };
}

// 兼容现有useFeedsCache接口的别名
export const useFeedsCache = useFeeds;

// 获取单个文章
export function useFeed(id: string) {
  return useQuery({
    queryKey: CACHE_KEYS.feed(id),
    staleTime: CACHE_TIMES.MEDIUM,  // 单篇文章5分钟过期，内容相对稳定
    queryFn: async () => {
      const response = await client.feed({ id }).get({
        headers: headersWithAuth()
      });

      if (response.error) {
        throw createApiError(response, 'Failed to fetch feed');
      }

      return response.data;
    },
    enabled: !!id && id !== "0"  // 支持数字ID和字符串别名
  })
}

// 获取评论（按根评论服务端分页，>200 条也可翻页到达）
export function useComments(feedId: string, enabled: boolean = true, page: number = 1, limit: number = 5) {
  const safePage = Math.max(1, Math.floor(page || 1));
  const safeLimit = Math.max(1, Math.min(50, Math.floor(limit || 5)));
  return useQuery({
    queryKey: [...CACHE_KEYS.comments(feedId), safePage, safeLimit],
    staleTime: CACHE_TIMES.REALTIME,
    placeholderData: (prev: any) => prev,
    queryFn: async () => {
      const response = await client.feed.comment({ feed: feedId }).get({
        query: { page: safePage, limit: safeLimit },
        headers: headersWithAuth()
      });
      if (response.error) {
        throw createApiError(response, 'Failed to fetch comments');
      }
      const data: any = response.data;
      // 评论关闭时服务端返回 []，统一成分页结构
      if (Array.isArray(data)) return { data, size: data.length, total: data.length, page: 1, limit: safeLimit, hasNext: false };
      return data;
    },
    enabled: enabled && !!feedId
  })
}

// 获取配置
export function useConfig(type: "client" | "server") {
  return useQuery({
    queryKey: CACHE_KEYS.config(type),
    staleTime: CACHE_TIMES.LONG,  // 配置10分钟过期，变化频率低
    queryFn: async () => {
      const response = await client.config({ type }).get({
        headers: headersWithAuth()
      });

      if (response.error) {
        throw createApiError(response, 'Failed to fetch config');
      }

      return response.data;
    }
  })
}

// 获取友情链接
export function useFriends() {
  return useQuery({
    queryKey: CACHE_KEYS.friends(),
    staleTime: CACHE_TIMES.MEDIUM,  // 友情链接5分钟过期，变化不频繁
    queryFn: async () => {
      const response = await client.friend.index.get({
        headers: headersWithAuth()
      });

      if (response.error) {
        throw createApiError(response, 'Failed to fetch friends');
      }

      return response.data;
    }
  })
}

// 获取标签
export function useTags() {
  return useQuery({
    queryKey: CACHE_KEYS.tags(),
    staleTime: CACHE_TIMES.MEDIUM,  // 标签列表5分钟过期，变化不频繁
    queryFn: async () => {
      const response = await client.tag.index.get();

      if (response.error) {
        throw createApiError(response, 'Failed to fetch tags');
      }

      return response.data;
    }
  })
}

// 删除文章的mutation
export function useDeleteFeed() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (id: string) => {
      const response = await client.feed({ id }).delete(undefined, {
        headers: headersWithAuth()
      });

      if (response.error) {
        throw createApiError(response, 'Failed to delete feed');
      }

      return response.data;
    },
    onSuccess: (data, variables) => {
      // 删除成功后，失效相关查询 - 确保多用户缓存一致性
      queryClient.invalidateQueries({ predicate: (query) => query.queryKey[0] === 'feeds' });
      queryClient.invalidateQueries({ queryKey: CACHE_KEYS.feed(variables) });
      // 也失效搜索结果，因为删除的文章可能在搜索结果中
      queryClient.invalidateQueries({ predicate: (query) => query.queryKey[0] === 'search' });
    }
  })
}

// 发布/更新文章的mutation
export function usePublishFeed() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (data: PublishFeedData) => {
      let response;
      // id 只用于选择更新路由，后端创建/更新 body schema 都不接受该字段。
      const { id, ...body } = data;

      if (id) {
        // 更新文章
        response = await client.feed({ id: id.toString() }).post(body, {
          headers: headersWithAuth()
        });
      } else {
        // 创建新文章
        response = await client.feed.index.post(body, {
          headers: headersWithAuth()
        });
      }

      if (response.error) {
        throw createApiError(response, 'Failed to publish feed');
      }

      return response.data;
    },
    onSuccess: (data, variables) => {
      // 发布/更新成功后，失效相关查询 - 确保多用户缓存一致性
      queryClient.invalidateQueries({ predicate: (query) => query.queryKey[0] === 'feeds' });
      if (variables.id) {
        queryClient.invalidateQueries({ queryKey: CACHE_KEYS.feed(variables.id.toString()) });
      }
      // 失效搜索结果，因为新发布/更新的文章可能影响搜索结果
      queryClient.invalidateQueries({ predicate: (query) => query.queryKey[0] === 'search' });
    }
  })
}

// 发布评论的mutation
export function usePublishComment() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (data: any) => {
      const response = await client.feed.comment({ feed: data.feedId }).post(data, {
        headers: headersWithAuth()
      });

      if (response.error) {
        throw createApiError(response, 'Failed to publish comment');
      }

      return response.data;
    },
    onSuccess: (data, variables) => {
      // 发布评论成功后，失效相关查询 - 确保多用户缓存一致性
      queryClient.invalidateQueries({ queryKey: CACHE_KEYS.comments(variables.feedId) });
      // 也失效对应的文章查询，因为评论数量可能影响文章显示
      queryClient.invalidateQueries({ queryKey: CACHE_KEYS.feed(variables.feedId) });
    }
  })
}

// 删除评论的mutation
export function useDeleteComment() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (data: DeleteCommentData) => {
      const response = await client.comment({ id: data.commentId }).delete(undefined, {
        headers: headersWithAuth()
      });

      if (response.error) {
        throw createApiError(response, 'Failed to delete comment');
      }

      return response.data;
    },
    onSuccess: (data, variables) => {
      // 删除评论成功后，失效相关查询 - 确保多用户缓存一致性
      queryClient.invalidateQueries({ queryKey: CACHE_KEYS.comments(variables.feedId) });
      // 也失效对应的文章查询，因为评论数量可能影响文章显示
      queryClient.invalidateQueries({ queryKey: CACHE_KEYS.feed(variables.feedId) });
    }
  })
}

// 置顶/取消置顶文章的mutation
export function useTopFeed() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (data: TopFeedData) => {
      const response = await client.feed.top({ id: data.feedId }).post({
        top: data.top
      }, {
        headers: headersWithAuth()
      });

      if (response.error) {
        throw createApiError(response, 'Failed to update feed top status');
      }

      return response.data;
    },
    onSuccess: (data, variables) => {
      // 置顶操作成功后，失效相关查询 - 确保多用户缓存一致性
      queryClient.invalidateQueries({ predicate: (query) => query.queryKey[0] === 'feeds' });
      queryClient.invalidateQueries({ queryKey: CACHE_KEYS.feed(variables.feedId.toString()) });
      // 注意：移除搜索结果失效，因为置顶操作不影响搜索结果内容，只影响文章列表排序
    }
  })
}

// 搜索文章
export function useSearchFeeds(keyword: string, page: number = 1, limit: number = 10, enabled: boolean = true) {
  // 边界检查：确保page和limit是有效值
  const { page: safePage, limit: safeLimit } = validatePaginationParams(page, limit);

  return useQuery({
    queryKey: CACHE_KEYS.search(keyword, safePage, safeLimit),
    staleTime: CACHE_TIMES.SHORT,  // 搜索结果2分钟过期，保持相对新鲜
    queryFn: async () => {
      const response = await client.search({ keyword }).get({
        query: { page: safePage, limit: safeLimit },
        headers: headersWithAuth()
      });

      if (response.error) {
        throw createApiError(response, 'Failed to search feeds');
      }

      return response.data;
    },
    enabled: enabled && !!keyword
  });
}

// 兼容现有useSearchCache接口的别名
export function useSearchCache(keyword: string, page: number = 1, limit: number = 10, enabled: boolean = true) {
  const result = useSearchFeeds(keyword, page, limit, enabled);

  return {
    data: result.data,
    loading: result.isLoading,
    error: result.error,
    invalidate: result.refetch
  };
}

// 兼容现有useCommentsCache接口的别名
export function useCommentsCache(feedId: string, enabled: boolean = true, page: number = 1, limit: number = 5) {
  const result = useComments(feedId, enabled, page, limit);
  const paged: any = result.data;
  return {
    data: paged?.data || [],
    size: paged?.size ?? 0,
    total: paged?.total ?? paged?.size ?? 0,
    hasNext: !!paged?.hasNext,
    loading: result.isLoading,
    error: result.error,
    invalidate: result.refetch
  };
}

// 兼容现有useFeedCache接口的别名
export function useFeedCache(id: string, enabled: boolean = true) {
  // 需要创建一个支持enabled参数的查询
  const result = useQuery({
    queryKey: CACHE_KEYS.feed(id),
    staleTime: CACHE_TIMES.MEDIUM,
    queryFn: async () => {
      const response = await client.feed({ id }).get({
        headers: headersWithAuth()
      });

      if (response.error) {
        throw createApiError(response, 'Failed to fetch feed');
      }

      return response.data;
    },
    enabled: enabled && !!id && id !== "0"  // 支持数字ID和字符串别名
  });

  return {
    data: result.data,
    loading: result.isLoading,
    error: result.error,
    invalidate: result.refetch
  };
}

// 获取相邻文章
export function useAdjacentFeeds(id: string) {
  return useQuery({
    queryKey: CACHE_KEYS.adjacent(id),
    staleTime: CACHE_TIMES.MEDIUM,  // 相邻文章5分钟过期
    queryFn: async () => {
      const response = await client.feed.adjacent({ id }).get();

      if (response.error) {
        throw createApiError(response, 'Failed to fetch adjacent feeds');
      }

      return response.data;
    },
    enabled: !!id && id !== "0"  // 支持数字ID和字符串别名
  });
}

// 兼容现有useAdjacentFeedsCache接口的别名
export function useAdjacentFeedsCache(id: string, enabled: boolean = true) {
  // 需要创建一个支持enabled参数的查询
  const result = useQuery({
    queryKey: CACHE_KEYS.adjacent(id),
    staleTime: CACHE_TIMES.MEDIUM,
    queryFn: async () => {
      const response = await client.feed.adjacent({ id }).get();

      if (response.error) {
        throw createApiError(response, 'Failed to fetch adjacent feeds');
      }

      return response.data;
    },
    enabled: enabled && !!id && id !== "0"  // 支持数字ID和字符串别名
  });

  return {
    data: result.data,
    loading: result.isLoading,
    error: result.error,
    invalidate: result.refetch
  };
}

// 获取最近文章
export function useRecentPosts(limit: number = 5) {
  return useQuery({
    queryKey: CACHE_KEYS.recentPosts(limit),
    staleTime: CACHE_TIMES.SHORT,  // 最近文章2分钟过期
    queryFn: async () => {
      const response = await client.feed.index.get({
        query: {
          limit,
          type: 'normal',
          sortByTime: true
        },
        headers: headersWithAuth()
      });

      if (response.error) {
        throw createApiError(response, 'Failed to fetch recent posts');
      }

      return response.data;
    }
  });
}

// 兼容现有useRecentPostsCache接口的别名
export function useRecentPostsCache(limit: number = 5) {
  const result = useRecentPosts(limit);

  return {
    data: result.data?.data || [],
    loading: result.isLoading,
    error: result.error,
    invalidate: result.refetch
  };
}

// 获取标签相关的文章（服务端全量排序后分页，不再客户端只排当前页）
export function useHashtagFeeds(tagName: string, page: number = 1, limit: number = 10, sort: 'new' | 'old' = 'new') {
  const safePage = Math.max(1, Math.floor(page || 1));
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit || 10)));
  return useQuery({
    queryKey: [...CACHE_KEYS.hashtagFeeds(tagName, safePage, safeLimit), sort],
    staleTime: CACHE_TIMES.SHORT,
    placeholderData: (prev: any) => prev,
    queryFn: async () => {
      const response = await client.tag({ name: tagName }).get({
        query: { page: safePage, limit: safeLimit, sort },
        headers: headersWithAuth()
      });
      if (response.error) {
        throw createApiError(response, 'Failed to fetch hashtag feeds');
      }
      const tagData: any = response.data;
      const feeds = Array.isArray(tagData?.feeds) ? tagData.feeds : [];
      return {
        size: typeof tagData?.size === 'number' ? tagData.size : feeds.length,
        data: feeds,
        hasNext: !!tagData?.hasNext
      };
    },
    enabled: !!tagName
  });
}

export function useHashtagFeedsCache(tagName: string, page: number = 1, limit: number = 10, sort: 'new' | 'old' = 'new') {
  const result = useHashtagFeeds(tagName, page, limit, sort);
  return {
    data: result.data,
    loading: result.isLoading,
    error: result.error,
    invalidate: result.refetch
  };
}

// 兼容现有useTagsCache接口的别名
export function useTagsCache() {
  const result = useTags();

  return {
    data: result.data || [],
    loading: result.isLoading,
    error: result.error,
    invalidate: result.refetch
  };
}

// 获取时间线数据
export function useTimeline() {
  return useQuery({
    queryKey: CACHE_KEYS.timeline(),
    staleTime: CACHE_TIMES.MEDIUM,  // 时间线5分钟过期
    queryFn: async () => {
      const response = await client.feed.timeline.get({
        headers: headersWithAuth()
      });

      if (response.error) {
        throw createApiError(response, 'Failed to fetch timeline');
      }

      return response.data;
    }
  });
}

// 兼容现有useTimelineCache接口的别名
export function useTimelineCache() {
  const result = useTimeline();

  return {
    data: { data: result.data || [] }, // 保持原有的数据结构包装
    loading: result.isLoading,
    error: result.error,
    refetch: result.refetch,
    invalidate: result.refetch
  };
}

// 文件列表查询参数（对应服务端 GET /files 的 query schema）
export interface FilesQueryOptions {
  page?: number;
  limit?: number;
  path?: string;
  search?: string;
  sort?: string;
  order?: 'asc' | 'desc';
  type?: string;
  all?: boolean;
  enabled?: boolean;
}

// 获取文件列表
export function useFiles(options: FilesQueryOptions = {}) {
  const {
    page = 1,
    limit = 20,
    path = '/',
    search,
    sort = 'name',
    order = 'asc',
    type,
    all,
    enabled = true
  } = options;
  // 边界检查：确保page和limit是有效值
  const { page: safePage, limit: safeLimit } = validatePaginationParams(page, limit);

  return useQuery({
    // 目录/搜索/排序/类型任一变化都生成新 key，避免串目录、串筛选结果
    queryKey: [...CACHE_KEYS.files(safePage, safeLimit), path, search || '', sort, order, type || '', all ? '1' : ''],
    staleTime: CACHE_TIMES.SHORT,  // 文件列表2分钟过期
    enabled,
    queryFn: async () => {
      const response = await client.files.index.get({
        query: {
          page: safePage,
          limit: safeLimit,
          path,
          sort,
          order,
          ...(search ? { search } : {}),
          ...(type ? { type } : {}),
          ...(all ? { all: '1' } : {})
        },
        headers: headersWithAuth()
      });

      if (response.error) {
        throw createApiError(response, 'Failed to fetch files');
      }

      return response.data;
    }
  });
}

// 兼容现有useFilesCache接口的别名
export function useFilesCache(options: FilesQueryOptions = {}) {
  const result = useFiles(options);
  const queryClient = useQueryClient();

  return {
    data: result.data,
    loading: result.isLoading,
    error: result.error,
    refetch: result.refetch,
    // 失效全部文件列表查询（上传/删除/移动后其他目录的缓存也不能留旧数据）
    invalidate: () => queryClient.invalidateQueries({ queryKey: ['files'] })
  };
}

// 兼容现有useConfigCache接口的别名
export function useConfigCache(type: 'client' | 'server') {
  const result = useConfig(type);

  return {
    data: result.data,
    loading: result.isLoading,
    error: result.error,
    invalidate: result.refetch
  };
}

// 网站统计数据接口
interface WebsiteStats {
  totalViews: number;
  totalVisitors: number;
  todayViews: number;
  todayVisitors: number;
  runningDays: number;
}

// 获取网站统计数据
export function useWebsiteStats() {
  return useQuery({
    queryKey: CACHE_KEYS.websiteStats(),
    staleTime: CACHE_TIMES.LONG,  // 统计数据10分钟过期
    queryFn: async (): Promise<WebsiteStats> => {
      const response = await client.stats.website.get();

      if (response.error) {
        throw createApiError(response, 'Failed to fetch website stats');
      }

      // 检查响应格式
      if (!response.data || !response.data.success) {
        throw new Error(response.data?.error || 'Invalid stats response');
      }

      return response.data.data as WebsiteStats;
    }
  });
}
