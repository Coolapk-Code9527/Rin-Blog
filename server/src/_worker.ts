import { drizzle, DrizzleD1Database } from "drizzle-orm/d1";
import 'reflect-metadata';
import Container from "typedi";
import type { Env } from "./db/db";
import * as schema from './db/schema';
import { app } from "./server";
import { friendCrontab } from "./services/friends";
import { rssCrontab } from "./services/rss";
import { handleAiQueue } from "./services/ai";
import { CacheImpl } from "./utils/cache";
import { dbToken, envToken } from "./utils/di";
import { edgeCacheable, edgeCacheKey, edgeFreshness, EDGE_FRESH_SECONDS, EDGE_STALE_SECONDS, isMutationPath } from "./utils/edge-cache";
import { logEvent, logError } from "./utils/log";

const APP_VERSION = "2026-12-14-reliability";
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
// SWR 后台刷新去重（同一 key 同时只刷一次）
const revalidating = new Set<string>();

function edgeResponse(hit: Response, state: string): Response {
    const headers = new Headers(hit.headers);
    headers.set('X-Edge-Cache', state);
    headers.set('Cache-Control', `public, max-age=${EDGE_FRESH_SECONDS}, s-maxage=${EDGE_FRESH_SECONDS}, stale-while-revalidate=${EDGE_STALE_SECONDS}`);
    return new Response(hit.body, { status: hit.status, headers });
}

async function storeEdge(cache: Cache, cacheKey: Request, response: Response): Promise<Response> {
    const headers = new Headers(response.headers);
    // 存储 TTL 用 stale 上限，浏览器/CDN 侧仍按新鲜期+ SWR 语义
    headers.set('Cache-Control', `public, max-age=${EDGE_STALE_SECONDS}, s-maxage=${EDGE_STALE_SECONDS}`);
    headers.set('X-Edge-Stored-At', String(Date.now()));
    headers.set('X-Edge-Cache', 'MISS');
    const toCache = new Response(response.clone().body, { status: 200, headers });
    await cache.put(cacheKey, toCache).catch(() => {});
    const outHeaders = new Headers(headers);
    outHeaders.set('Cache-Control', `public, max-age=${EDGE_FRESH_SECONDS}, s-maxage=${EDGE_FRESH_SECONDS}, stale-while-revalidate=${EDGE_STALE_SECONDS}`);
    return new Response(response.body, { status: response.status, headers: outHeaders });
}



async function healthResponse(env: Env): Promise<Response> {
    const started = Date.now();
    let dbOk = false;
    let dbError: string | undefined;
    try {
        const ping = (env as any).DB.prepare('SELECT 1 AS ok').first();
        const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('db ping timeout')), 2000));
        const row: any = await Promise.race([ping, timeout]);
        dbOk = row?.ok === 1;
    } catch (error) {
        dbError = error instanceof Error ? error.message.slice(0, 200) : String(error);
        logError('health.db_failed', error, {});
    }
    const body = {
        status: dbOk ? 'ok' : 'degraded',
        version: APP_VERSION,
        checks: { db: dbOk ? 'ok' : 'error', ...(dbError ? { dbError } : {}) },
        latencyMs: Date.now() - started,
        ts: new Date().toISOString(),
    };
    return Response.json(body, { status: dbOk ? 200 : 503, headers: { 'Cache-Control': 'no-store' } });
}

const CLIENT_ERROR_ORIGINS = [/^https:\/\/blog\.115694\.xyz$/, /^https:\/\/gblog\.115694\.xyz$/, /^https:\/\/vercel\.blog\.115694\.xyz$/, /^https:\/\/fastly\.blog\.115694\.xyz$/, /^https:\/\/one\.blog\.115694\.xyz$/, /^https:\/\/rin-blog-f0y\.pages\.dev$/, /^https:\/\/115694\.xyz$/, /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/];
async function clientErrorResponse(request: Request): Promise<Response> {
    const origin = request.headers.get('origin') || '';
    const headers: Record<string, string> = {};
    if (CLIENT_ERROR_ORIGINS.some((re) => re.test(origin))) {
        headers['Access-Control-Allow-Origin'] = origin;
        headers['Vary'] = 'Origin';
    }
    try {
        const text = (await request.text()).slice(0, 4096);
        let payload: Record<string, unknown> = {};
        try { payload = JSON.parse(text); } catch { payload = { message: text }; }
        logEvent('warn', 'client.error', {
            message: String(payload.message ?? '').slice(0, 500),
            name: String(payload.name ?? '').slice(0, 100),
            path: String(payload.path ?? '').slice(0, 200),
            kind: String(payload.kind ?? '').slice(0, 50),
        });
    } catch { /* 上报失败不影响用户 */ }
    return new Response(null, { status: 204, headers });
}

export default {
    async fetch(
        request: Request,
        env: Env,
        ctx: ExecutionContext,
    ): Promise<Response> {
        const url = new URL(request.url);
        if (url.pathname === '/health' && (request.method === 'GET' || request.method === 'HEAD')) {
            return healthResponse(env);
        }
        if (url.pathname === '/client-errors' && request.method === 'POST') {
            return clientErrorResponse(request);
        }
        const cacheable = edgeCacheable(request);
        const cache = (globalThis as any).caches?.default as Cache | undefined;
        const cacheKey = cacheable && cache ? edgeCacheKey(request, edgeVersion) : null;

        if (cache && cacheKey) {
            try {
                const hit = await cache.match(cacheKey);
                if (hit) {
                    const storedAt = Number(hit.headers.get('x-edge-stored-at') || 0);
                    const freshness = storedAt ? edgeFreshness(storedAt, Date.now()) : 'fresh';
                    if (freshness === 'fresh') return edgeResponse(hit, 'HIT');
                    if (freshness === 'stale') {
                        // 先返回旧值，后台回源刷新同一 key，下一个请求即新值
                        const keyUrl = cacheKey.url;
                        if (!revalidating.has(keyUrl)) {
                            revalidating.add(keyUrl);
                            const refreshRequest = request.clone();
                            ctx?.waitUntil((async () => {
                                try {
                                    initContainer(env);
                                    const fresh = await getApp().handle(refreshRequest);
                                    if (fresh.status === 200 && !fresh.headers.has('set-cookie')) {
                                        await storeEdge(cache, cacheKey, fresh);
                                    }
                                } catch { /* 刷新失败保留旧值 */ }
                                finally { revalidating.delete(keyUrl); }
                            })());
                        }
                        return edgeResponse(hit, 'HIT-STALE');
                    }
                    // expired：落到回源
                }
            } catch { /* Cache API 不可用时直通 */ }
        }

        initContainer(env);
        let response: Response;
        try {
            response = await getApp().handle(request);
        } catch (error) {
            logError('worker.unhandled', error, { method: request.method, path: url.pathname });
            return Response.json({ error: 'Internal Server Error' }, { status: 500 });
        }
        if (response.status >= 500) {
            logEvent('error', 'worker.http_5xx', { method: request.method, path: url.pathname, status: response.status });
        }

        if (isMutationPath(url.pathname, request.method) && response.status < 400) {
            // 写操作后 bump 版本：本数据中心旧 key 立即失效，跨 DC 靠 TTL
            edgeVersion++;
        }

        if (cache && cacheKey && response.status === 200 && !response.headers.has('set-cookie')) {
            // await put 再返回：waitUntil 异步写在低流量下常被 isolate 回收
            // 抢先，表现为刚 MISS 过下一次还是 MISS；put 本身是本地操作不慢
            return storeEdge(cache, cacheKey, response);
        }
        return response;
    },
    async queue(batch: any, env: Env, _ctx: ExecutionContext) {
        initContainer(env);
        await handleAiQueue(batch);
    },
    async scheduled(
        _controller: ScheduledController | null,
        env: Env,
        ctx: ExecutionContext
    ) {
        initContainer(env)
        try {
            await friendCrontab(env, ctx)
            await rssCrontab(env)
            logEvent('info', 'cron.done', {});
        } catch (error) {
            logError('cron.failed', error, {});
            throw error;
        }
    },
}
