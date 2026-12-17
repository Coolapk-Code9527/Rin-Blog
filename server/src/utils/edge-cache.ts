// 边缘缓存判定纯函数：匿名公开 GET 才可缓存，管理员/草稿永不进缓存。
export function edgeCacheable(request: Request): boolean {
    if (request.method !== 'GET') return false;
    if (request.headers.has('authorization')) return false;
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === '/config/client') return true;
    // 页脚统计：公开聚合数据，原先不在边缘缓存名单，每页加载都可能回源
    // 全表扫 visits 重算，是 D1 rows_read 打满的主因（2026-12-16）。
    // 统计滞后 60s~10min（SWR）可接受，与列表 PV 滞后同口径。
    if (path === '/stats/website') return true;
    if (path === '/tag' || path === '/tag/') return true;
    if (/^\/tag\/[^/]+$/.test(path)) return true;
    if (path === '/feed' || path === '/feed/' || path === '/feed/timeline') {
        const type = url.searchParams.get('type');
        return !type || type === 'normal';
    }
    // 评论分页（结构批）：匿名只见已发布，管理员带 Authorization 已在
    // 上面排除；发/删评论走 isMutationPath bump 本 DC 版本
    if (/^\/feed\/comment\/\d+$/.test(path)) return true;
    if (/^\/feed\/[^/]+$/.test(path) && !path.startsWith('/feed/search')) return true;
    if (/^\/feed\/adjacent\/[^/]+$/.test(path)) return true;
    return false;
}

// 新鲜期 60s 内直接 HIT；60s~10min 之间先返回旧值、后台刷新（SWR），
// 低流量博客每个数据中心缓存各自独立、60s 纯 TTL 命中率极低，
// SWR 让过期后的第一个请求也不用等回源。存储 TTL 取 stale 上限。
export const EDGE_FRESH_SECONDS = 60;
export const EDGE_STALE_SECONDS = 600;

export type EdgeFreshness = 'fresh' | 'stale' | 'expired';
export function edgeFreshness(storedAtMs: number, nowMs: number): EdgeFreshness {
    const ageSeconds = (nowMs - storedAtMs) / 1000;
    if (ageSeconds <= EDGE_FRESH_SECONDS) return 'fresh';
    if (ageSeconds <= EDGE_STALE_SECONDS) return 'stale';
    return 'expired';
}

// 与 server.ts CORS 白名单保持一致：镜像域名各自的 CORS 头不同，
// 必须分桶，否则先缓存的镜像响应头会被其他镜像拿到导致 CORS 失败
const ALLOWED_ORIGINS = new Set([
    'https://blog.115694.xyz',
    'https://gblog.115694.xyz',
    'https://vercel.blog.115694.xyz',
    'https://fastly.blog.115694.xyz',
    'https://one.blog.115694.xyz',
    'https://rin-blog-f0y.pages.dev',
    'https://115694.xyz',
]);

export function edgeCacheKey(request: Request, version: number): Request {
    const url = new URL(request.url);
    // key 归一化：参数排序、去掉服务端不用的 lightweight、默认 type 折叠，
    // 避免同一列表因参数顺序/冗余参数碎成多份缓存
    const params = new URLSearchParams();
    const entries = [...url.searchParams.entries()]
        .filter(([k, v]) => k !== 'lightweight' && !(k === 'type' && v === 'normal'))
        .sort(([a], [b]) => a.localeCompare(b));
    for (const [k, v] of entries) params.append(k, v);
    // Origin 只区分自有域名（CORS 头不同）；其余 Origin/无 Origin 响应头一致，
    // 统一归桶，避免爬虫/工具的各种 Origin 把缓存碎片化
    const origin = request.headers.get('origin') || '';
    params.set('__edge_v', String(version));
    params.set('__edge_origin', ALLOWED_ORIGINS.has(origin) ? origin : '');
    url.search = params.toString();
    return new Request(url.toString(), { method: 'GET' });
}

export function isMutationPath(pathname: string, method: string): boolean {
    if (method === 'GET') return false;
    if (/^\/(feed|tag|config|comment)(\/|$)/.test(pathname)) return true;
    // AI 评论草稿发布/丢弃改变公开评论列表，同样 bump
    if (/^\/ai\/comment\/pending\/\d+\/(publish|discard)$/.test(pathname)) return true;
    // AI 待确认卡确认/撤销会改文章/标签/设置等公开数据，同样 bump
    // 本 DC 边缘缓存版本（此前漏了，改完最长等 SWR 10 分钟才生效）
    return /^\/ai\/actions\/\d+\/(confirm|undo)$/.test(pathname);
}
