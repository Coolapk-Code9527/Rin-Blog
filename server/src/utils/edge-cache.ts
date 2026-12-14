// 边缘缓存判定纯函数：匿名公开 GET 才可缓存，管理员/草稿永不进缓存。
export function edgeCacheable(request: Request): boolean {
    if (request.method !== 'GET') return false;
    if (request.headers.has('authorization')) return false;
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === '/config/client') return true;
    if (path === '/tag' || path === '/tag/') return true;
    if (/^\/tag\/[^/]+$/.test(path)) return true;
    if (path === '/feed' || path === '/feed/' || path === '/feed/timeline') {
        const type = url.searchParams.get('type');
        return !type || type === 'normal';
    }
    if (/^\/feed\/[^/]+$/.test(path) && !path.startsWith('/feed/search')) return true;
    if (/^\/feed\/adjacent\/[^/]+$/.test(path)) return true;
    return false;
}

export function edgeCacheKey(request: Request, version: number): Request {
    const url = new URL(request.url);
    url.searchParams.set('__edge_v', String(version));
    url.searchParams.set('__edge_origin', request.headers.get('origin') || '');
    return new Request(url.toString(), { method: 'GET' });
}

export function isMutationPath(pathname: string, method: string): boolean {
    return method !== 'GET' && /^\/(feed|tag|config)(\/|$)/.test(pathname);
}
