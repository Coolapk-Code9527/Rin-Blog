import { drizzle, DrizzleD1Database } from "drizzle-orm/d1";
import 'reflect-metadata';
import Container from "typedi";
import type { Env } from "./db/db";
import * as schema from './db/schema';
import { app } from "./server";
import { friendCrontab } from "./services/friends";
import { rssCrontab } from "./services/rss";
import { CacheImpl } from "./utils/cache";
import { dbToken, envToken } from "./utils/di";
export type DB = DrizzleD1Database<typeof import("./db/schema")>

// app 单例：每请求重建整个 Elysia（11 个 Service + 9 套 oauth/jwt 插件）是免费
// 10ms CPU 的基线浪费。env/DB binding 在同一 isolate 内恒定，setup 等构造期
// 捕获的 db/env 可安全复用；鉴权 derive 仍逐请求执行。
let appInstance: ReturnType<typeof app> | null = null;
function getApp() {
    if (!appInstance) appInstance = app();
    return appInstance;
}

function initContainer(env: Env) {
    const db = drizzle(env.DB, { schema: schema })
    Container.set(envToken, env)
    Container.set(dbToken, db)
    if (!Container.has("cache")) {
        Container.set("cache", new CacheImpl());
        Container.set("server.config", new CacheImpl("server.config"));
        Container.set("client.config", new CacheImpl("client.config"));
    }
}

// ---- 边缘缓存（Cache API）----
// 匿名公开 GET 在构造/执行 app 前命中即返回，连基线 CPU 都省。
// 只缓存无 Authorization 的请求，管理员/草稿永不进缓存；
// key 含 Origin（CORS 响应头随 Origin 变）与本地版本号（写操作 bump 失效本 DC），
// 跨数据中心靠短 TTL 收敛。workers.dev 域名 Cache API 不生效，自定义域名才有效。
let edgeVersion = 1;
const EDGE_TTL_SECONDS = 60;

function edgeCacheable(request: Request): boolean {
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

function edgeCacheKey(request: Request): Request {
    const url = new URL(request.url);
    url.searchParams.set('__edge_v', String(edgeVersion));
    url.searchParams.set('__edge_origin', request.headers.get('origin') || '');
    return new Request(url.toString(), { method: 'GET' });
}

function isMutation(pathname: string, method: string): boolean {
    return method !== 'GET' && /^\/(feed|tag|config)(\/|$)/.test(pathname);
}

export default {
    async fetch(
        request: Request,
        env: Env,
        ctx: ExecutionContext,
    ): Promise<Response> {
        const url = new URL(request.url);
        const cacheable = edgeCacheable(request);
        const cache = (globalThis as any).caches?.default as Cache | undefined;
        const cacheKey = cacheable && cache ? edgeCacheKey(request) : null;

        if (cache && cacheKey) {
            try {
                const hit = await cache.match(cacheKey);
                if (hit) {
                    const headers = new Headers(hit.headers);
                    headers.set('X-Edge-Cache', 'HIT');
                    return new Response(hit.body, { status: hit.status, headers });
                }
            } catch { /* Cache API 不可用时直通 */ }
        }

        initContainer(env);
        const response = await getApp().handle(request);

        if (isMutation(url.pathname, request.method) && response.status < 400) {
            // 写操作后 bump 版本：本数据中心旧 key 立即失效，跨 DC 靠 TTL
            edgeVersion++;
        }

        if (cache && cacheKey && response.status === 200 && !response.headers.has('set-cookie')) {
            const headers = new Headers(response.headers);
            headers.set('Cache-Control', `public, max-age=${EDGE_TTL_SECONDS}, s-maxage=${EDGE_TTL_SECONDS}`);
            headers.set('X-Edge-Cache', 'MISS');
            const toCache = new Response(response.clone().body, { status: 200, headers });
            const stored = new Response(response.body, { status: response.status, headers });
            ctx?.waitUntil(cache.put(cacheKey, toCache).catch(() => {}));
            return stored;
        }
        return response;
    },
    async scheduled(
        _controller: ScheduledController | null,
        env: Env,
        ctx: ExecutionContext
    ) {
        initContainer(env)
        await friendCrontab(env, ctx)
        await rssCrontab(env)
    },
}
