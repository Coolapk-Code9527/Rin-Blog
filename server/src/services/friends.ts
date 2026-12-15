import { asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import Elysia, { t } from "elysia";
import type { DB } from "../_worker";
import type { Env } from "../db/db";
import * as schema from "../db/schema";
import { friends } from "../db/schema";
import { setup } from "../setup";
import { ClientConfig, ServerConfig, PublicCache } from "../utils/cache";
import { Config } from "../utils/config";
import { getDB, getEnv } from "../utils/di";
import { notify } from "../utils/webhook";
import { isHttpUrl, safeParseId } from "../utils/validation";

export function FriendService() {
    const db: DB = getDB();
    const env: Env = getEnv();
    return new Elysia({ aot: false })
        .use(setup())
        .group('/friend', (group) =>
            group.get('/', async ({ admin, uid, set }) => {
                // 前台按管理员手动排序展示（sort 越小越靠前，同值按 id 稳定）
                const orderBy = [asc(friends.sort), asc(friends.id)];
                const friend_list = await (admin
                    ? db.query.friends.findMany({ orderBy })
                    : db.query.friends.findMany({ where: eq(friends.accepted, 1), orderBy }));

                let apply_list = null;
                if (uid) {
                    // 安全的用户ID解析
                    const parseResult = safeParseId(uid);
                    if (parseResult.success) {
                        const uid_num = parseResult.value!;
                        apply_list = await db.query.friends.findFirst({ where: eq(friends.uid, uid_num) });
                    }
                }

                return { friend_list, apply_list };
            })
                .post('/', async ({ admin, uid, username, set, body: { name, desc, avatar, url } }) => {
                    const config = ClientConfig()
                    const enable = await config.getOrDefault('friend_apply_enable', true)
                    if (!enable && !admin) {
                        set.status = 403;
                        return 'Friend Link Apply Disabled';
                    }
                    if (name.length > 20 || desc.length > 100 || avatar.length > 100 || url.length > 100) {
                        set.status = 400;
                        return 'Invalid input';
                    }
                    if (name.length === 0 || desc.length === 0 || avatar.length === 0 || url.length === 0) {
                        set.status = 400;
                        return 'Invalid input';
                    }
                    // 协议白名单：javascript:/data: 等一律拒绝入库，
                    // 否则友链页渲染成可点击 href 即存储型 XSS
                    if (!isHttpUrl(url) || !isHttpUrl(avatar)) {
                        set.status = 400;
                        return 'Invalid URL: only http/https URLs are allowed';
                    }
                    if (!uid) {
                        set.status = 401;
                        return 'Unauthorized';
                    }
                    if (!admin) {
                        const exist = await db.query.friends.findFirst({
                            where: eq(friends.uid, uid),
                        });
                        if (exist) {
                            set.status = 400;
                            return 'Already sent';
                        }
                    }
                    // 安全的用户ID解析
                    const parseResult = safeParseId(uid);
                    if (!parseResult.success) {
                        set.status = 400;
                        return `Invalid user ID: ${parseResult.error}`;
                    }
                    const uid_num = parseResult.value!;
                    const accepted = admin ? 1 : 0;
                    // 新友链排到末尾（默认 sort=0 会跳到最前）
                    const maxRow = await db.select({ m: sql<number>`COALESCE(MAX(${friends.sort}), 0)` }).from(friends);
                    await db.insert(friends).values({
                        sort: (maxRow[0]?.m ?? 0) + 10,
                        name: name.trim(),
                        desc: desc.trim(),
                        avatar: avatar.trim(),
                        url: url.trim(),
                        uid: uid_num,
                        accepted,
                    });

                    if (!admin) {
                        const webhookUrl = await ServerConfig().get(Config.webhookUrl) || env.WEBHOOK_URL;
                        const content = `${env.FRONTEND_URL}/friends\n${username} 申请友链: ${name}\n${desc}\n${url}`;
                        // notify
                        await notify(webhookUrl, content);
                    }

                    // 清理友链缓存，确保多用户缓存同步
                    const cache = PublicCache();
                    await cache.delete('friends_list', false);

                    // 设置HTTP缓存控制头，确保友链添加立即生效
                    set.headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
                    set.headers['Pragma'] = 'no-cache';
                    set.headers['Expires'] = '0';

                    return 'OK';
                }, {
                    body: t.Object({
                        name: t.String(),
                        desc: t.String(),
                        avatar: t.String(),
                        url: t.String(),
                    })
                })
                // 管理员手动排序：传目标顺序的 id 数组，服务端重写 sort=(i+1)*10。
                // 必须声明在 PUT /:id 之前，否则 "order" 会被当作 id 匹配。
                .put('/order', async ({ admin, set, body: { ids } }) => {
                    if (!admin) {
                        set.status = 403;
                        return 'Permission denied';
                    }
                    const unique = [...new Set(ids)];
                    if (unique.length === 0 || unique.length > 500 || unique.some((id) => !Number.isInteger(id) || id <= 0)) {
                        set.status = 400;
                        return 'Invalid ids';
                    }
                    const existing = await db.select({ id: friends.id }).from(friends);
                    const known = new Set(existing.map((r) => r.id));
                    if (unique.some((id) => !known.has(id))) {
                        set.status = 400;
                        return 'Unknown friend id';
                    }
                    await db.batch(unique.map((id, i) =>
                        db.update(friends).set({ sort: (i + 1) * 10 }).where(eq(friends.id, id))
                    ) as any);
                    const cache = PublicCache();
                    await cache.delete('friends_list', false);
                    set.headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
                    return 'OK';
                }, {
                    body: t.Object({ ids: t.Array(t.Integer()) })
                })
                .put('/:id', async ({ admin, uid, username, set, params: { id }, body: { name, desc, avatar, url, accepted } }) => {
                    const config = ClientConfig()
                    const enable = await config.getOrDefault('friend_apply_enable', true)
                    if (!enable && !admin) {
                        set.status = 403;
                        return 'Friend Link Apply Disabled';
                    }
                    if (!uid) {
                        set.status = 401;
                        return 'Unauthorized';
                    }
                    // 安全的ID解析
                    const parseResult = safeParseId(id);
                    if (!parseResult.success) {
                        set.status = 400;
                        return `Invalid friend ID: ${parseResult.error}`;
                    }
                    const friendId = parseResult.value!;

                    const exist = await db.query.friends.findFirst({
                        where: eq(friends.id, friendId),
                    });
                    if (!exist) {
                        set.status = 404;
                        return 'Not found';
                    }
                    if (!admin && exist.uid !== uid) {
                        set.status = 403;
                        return 'Permission denied';
                    }
                    if (!admin) {
                        accepted = 0;
                    }
                    // 协议白名单：非空的 url/avatar 必须 http/https，
                    // 空串沿用 wrap 的「不修改」语义。存量恶意值借编辑
                    // 回写同样被拒，须改成合法 URL 或删除该友链。
                    if ((url.trim() && !isHttpUrl(url)) || (avatar?.trim() && !isHttpUrl(avatar))) {
                        set.status = 400;
                        return 'Invalid URL: only http/https URLs are allowed';
                    }
                    function wrap(s: string | undefined) {
                        const trimmed = s?.trim();
                        return trimmed ? trimmed : undefined;
                    }
                    await db.update(friends).set({
                        name: wrap(name),
                        desc: wrap(desc),
                        avatar: wrap(avatar),
                        url: wrap(url),
                        accepted: accepted === undefined ? undefined : accepted,
                    }).where(eq(friends.id, friendId));
                    if (!admin) {
                        const webhookUrl = await ServerConfig().get(Config.webhookUrl) || env.WEBHOOK_URL;
                        const content = `${env.FRONTEND_URL}/friends\n${username} 更新友链: ${name}\n${desc}\n${url}`;
                        // notify
                        await notify(webhookUrl, content);
                    }

                    // 清理友链缓存，确保多用户缓存同步
                    const cache = PublicCache();
                    await cache.delete('friends_list', false);

                    // 设置HTTP缓存控制头，确保友链更新立即生效
                    set.headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
                    set.headers['Pragma'] = 'no-cache';
                    set.headers['Expires'] = '0';

                    return 'OK';
                }, {
                    body: t.Object({
                        name: t.String(),
                        desc: t.String(),
                        avatar: t.Optional(t.String()),
                        url: t.String(),
                        accepted: t.Optional(t.Integer()),
                    })
                })
                .delete('/:id', async ({ admin, uid, set, params: { id } }) => {
                    if (!uid) {
                        set.status = 401;
                        return 'Unauthorized';
                    }

                    // 安全的ID解析
                    const parseResult = safeParseId(id);
                    if (!parseResult.success) {
                        set.status = 400;
                        return `Invalid friend ID: ${parseResult.error}`;
                    }
                    const friendId = parseResult.value!;

                    const exist = await db.query.friends.findFirst({
                        where: eq(friends.id, friendId),
                    });
                    if (!exist) {
                        set.status = 404;
                        return 'Not found';
                    }
                    if (!admin && exist.uid !== uid) {
                        set.status = 403;
                        return 'Permission denied';
                    }
                    await db.delete(friends).where(eq(friends.id, friendId));

                    // 清理友链缓存，确保多用户缓存同步
                    const cache = PublicCache();
                    await cache.delete('friends_list', false);

                    // 设置HTTP缓存控制头，确保友链删除立即生效
                    set.headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
                    set.headers['Pragma'] = 'no-cache';
                    set.headers['Expires'] = '0';

                    return 'OK';
                })
        )
}

export async function friendCrontab(env: Env, ctx: ExecutionContext) {
    const config = ServerConfig()
    const enable = await config.getOrDefault('friend_crontab', true)
    const ua = await config.get('friend_ua') || 'Rin-Check/0.1.0'

    // 调试：记录配置状态
    console.log(`🔍 友链健康检查配置: friend_crontab=${enable}`);

    if (!enable) {
        console.log('⏹️ 友链健康检查已禁用，跳过执行');
        return
    }
    const db = drizzle(env.DB, { schema: schema })
    const friend_list = await db.query.friends.findMany()
    // 优化：移除调试日志，减少CPU消耗

    // 优化：限制并发数量，保留超时保护，移除总数量限制
    const maxConcurrent = 3; // 最大并发数
    const timeout = 5000; // 5秒超时

    const limitedFriends = friend_list; // 处理所有友情链接
    let health = 0
    let unhealthy = 0

    // 深度优化：分批并发处理，减少slice操作
    for (let i = 0; i < limitedFriends.length; i += maxConcurrent) {
        const batchEnd = Math.min(i + maxConcurrent, limitedFriends.length);
        const batch = limitedFriends.slice(i, batchEnd);

        const promises = batch.map(async (friend) => {
            // 优化：移除调试日志，减少CPU消耗
            let timeoutId: ReturnType<typeof setTimeout> | null = null;
            // 存量非 http/https（校验上线前入库）不发请求，直接标不健康
            if (!isHttpUrl(friend.url)) {
                ctx.waitUntil(db.update(schema.friends).set({ health: "invalid url" }).where(eq(schema.friends.id, friend.id)))
                return 'unhealthy';
            }
            try {
                // 添加超时保护
                const controller = new AbortController();
                timeoutId = setTimeout(() => controller.abort(), timeout);

                const response = await fetch(new Request(friend.url, {
                    method: 'GET',
                    headers: { 'User-Agent': ua },
                    signal: controller.signal
                }));

                // 资源泄漏修复：确保定时器被清理
                if (timeoutId) {
                    clearTimeout(timeoutId);
                    timeoutId = null;
                }
                // 优化：移除调试日志，减少CPU消耗

                if (response.ok) {
                    ctx.waitUntil(db.update(schema.friends).set({ health: "" }).where(eq(schema.friends.id, friend.id)))
                    return 'healthy';
                } else {
                    ctx.waitUntil(db.update(schema.friends).set({ health: `${response.status}` }).where(eq(schema.friends.id, friend.id)))
                    return 'unhealthy';
                }
            } catch (e: any) {
                // 资源泄漏修复：确保在异常情况下也清理定时器
                if (timeoutId) {
                    clearTimeout(timeoutId);
                    timeoutId = null;
                }
                // 优化：移除调试日志，减少CPU消耗
                ctx.waitUntil(db.update(schema.friends).set({ health: e.message }).where(eq(schema.friends.id, friend.id)))
                return 'unhealthy';
            }
        });

        // 等待当前批次完成
        const results = await Promise.allSettled(promises);
        results.forEach(result => {
            if (result.status === 'fulfilled') {
                if (result.value === 'healthy') health++;
                else unhealthy++;
            } else {
                unhealthy++;
            }
        });
    }

    // 清理友链缓存，确保定时任务更新的健康状态能被用户看到
    const cache = PublicCache();
    await cache.delete('friends_list', false);

    // 优化：移除调试日志，减少CPU消耗
}