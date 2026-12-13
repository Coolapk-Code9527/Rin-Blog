import { eq } from "drizzle-orm";
import Elysia, { t } from "elysia";
import type { DB } from "../_worker";
import { info, users } from "../db/schema";
import { setup } from "../setup";
import { getDB } from "../utils/di";
import { safeParseId } from "../utils/validation";
import { sql } from "drizzle-orm";

// OAuth 回跳白名单：只允许自有前端与本地开发，防 token/code 被带到任意站点
const ALLOWED_REDIRECT_ORIGINS = new Set([
    "https://blog.115694.xyz",
    "https://gblog.115694.xyz",
]);
const DEFAULT_REDIRECT_ORIGIN = "https://blog.115694.xyz";
export function allowedRedirectOrigin(raw?: string | null): string {
    if (!raw) return DEFAULT_REDIRECT_ORIGIN;
    try {
        const url = new URL(raw);
        const origin = `${url.protocol}//${url.host}`;
        if (ALLOWED_REDIRECT_ORIGINS.has(origin)) return origin;
        if ((url.hostname === "localhost" || url.hostname === "127.0.0.1") &&
            (url.protocol === "http:" || url.protocol === "https:")) return origin;
    } catch { /* 非法 URL 落到默认 */ }
    return DEFAULT_REDIRECT_ORIGIN;
}

async function sha256Hex(text: string): Promise<string> {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
}
import { PublicCache } from "../utils/cache";

export function UserService() {
    const db: DB = getDB();
    return new Elysia({ aot: false })
        .use(setup())
        .group('/user', (group) =>
            group
                .get("/github", ({ oauth2, headers: { referer }, cookie: { redirect_to } }) => {
                    redirect_to.set({
                        value: allowedRedirectOrigin(referer),
                        httpOnly: true,
                        sameSite: 'lax',
                        path: '/',
                        maxAge: 600,
                    })
                    return oauth2.redirect("GitHub", { scopes: ["read:user"] })
                })
                .get("/github/callback", async ({ oauth2, set, store, cookie: { redirect_to } }) => {

                    const gh_token = await oauth2.authorize("GitHub");
                    // request https://api.github.com/user for user info
                    const response = await fetch("https://api.github.com/user", {
                        headers: {
                            Authorization: `Bearer ${gh_token.accessToken}`,
                            Accept: "application/json",
                            "User-Agent": "elysia"
                        },
                    });
                    const user: any = await response.json();
                    const profile: {
                        openid: string;
                        username: string;
                        avatar: string;
                        permission: number | null;
                    } = {
                        openid: user.id,
                        username: user.name || user.login,
                        avatar: user.avatar_url,
                        permission: 0
                    };
                    let loginUid: number | null = null;
                    await db.query.users.findFirst({ where: eq(users.openid, profile.openid) })
                        .then(async (user) => {
                            if (user) {
                                profile.permission = user.permission
                                await db.update(users).set(profile).where(eq(users.id, user.id));

                                // 清理用户相关缓存，确保多用户缓存同步
                                const cache = PublicCache();
                                await cache.delete(`user_profile_${user.id}`, false);

                                loginUid = user.id;
                            } else {
                                // if no user exists, set permission to 1
                                // store.anyUser is a global state to cache the existence of any user
                                if (!await store.anyUser(db)) {
                                    const realTimeCheck = (await db.query.users.findMany())?.length > 0
                                    if (!realTimeCheck) {
                                        profile.permission = 1
                                        store.anyUser = async (_: DB) => true
                                    }
                                }
                                const result = await db.insert(users).values(profile).returning({ insertedId: users.id });
                                if (!result || result.length === 0) {
                                    throw new Error('Failed to register');
                                } else {
                                    // 清理用户相关缓存，确保多用户缓存同步
                                    const cache = PublicCache();
                                    await cache.delete(`user_profile_${result[0].insertedId}`, false);

                                    loginUid = result[0].insertedId;
                                }
                            }
                        });
                    if (!loginUid) {
                        set.status = 500;
                        return 'Failed to login';
                    }
                    // 一次性短期 code 换 token：JWT 不再进 URL。
                    // code 只存哈希到 D1 info，60 秒过期、换取后立即删除。
                    const codeBytes = crypto.getRandomValues(new Uint8Array(32));
                    const loginCode = [...codeBytes].map(b => b.toString(16).padStart(2, "0")).join("");
                    await db.run(sql`CREATE TABLE IF NOT EXISTS info (key TEXT NOT NULL UNIQUE, value TEXT NOT NULL)`);
                    const codeKey = `oauth_code:${await sha256Hex(loginCode)}`;
                    const codeValue = JSON.stringify({ uid: loginUid, exp: Date.now() + 60_000 });
                    await db.insert(info).values({ key: codeKey, value: codeValue })
                        .onConflictDoUpdate({ target: info.key, set: { value: codeValue } });
                    const redirect_host = allowedRedirectOrigin(redirect_to.value);
                    const redirect_url = (`${redirect_host}/callback?code=${loginCode}`);

                    // 设置HTTP缓存控制头，确保用户操作立即生效
                    set.headers = {
                        'Content-Type': 'text/html',
                        'Cache-Control': 'no-cache, no-store, must-revalidate',
                        'Pragma': 'no-cache',
                        'Expires': '0'
                    }
                    set.redirect = redirect_url
                }, {
                    query: t.Object({
                        state: t.String(),
                        code: t.String(),
                        // GitHub OAuth 回调新增 iss 参数（RFC 9207），不允许会拒绝登录
                        iss: t.Optional(t.String()),
                    })
                })
                .post('/exchange', async ({ jwt, set, body }) => {
                    const code = (body as any)?.code;
                    if (!code || typeof code !== 'string') {
                        set.status = 400;
                        return { error: 'Missing code' };
                    }
                    await db.run(sql`CREATE TABLE IF NOT EXISTS info (key TEXT NOT NULL UNIQUE, value TEXT NOT NULL)`);
                    const codeKey = `oauth_code:${await sha256Hex(code)}`;
                    const row = await db.query.info.findFirst({ where: eq(info.key, codeKey) });
                    if (!row) {
                        set.status = 401;
                        return { error: 'Invalid or expired code' };
                    }
                    // 先删再验过期，保证一次性
                    await db.delete(info).where(eq(info.key, codeKey));
                    let parsed: any;
                    try { parsed = JSON.parse(row.value); } catch { parsed = null; }
                    if (!parsed?.uid || !parsed?.exp || parsed.exp < Date.now()) {
                        set.status = 401;
                        return { error: 'Invalid or expired code' };
                    }
                    return { token: await jwt.sign({ id: parsed.uid }) };
                }, {
                    body: t.Object({ code: t.String() })
                })
                .get('/profile', async ({ set, uid }) => {
                    if (!uid) {
                        set.status = 403
                        return 'Permission denied'
                    }

                    // 安全的用户ID解析
                    const parseResult = safeParseId(uid);
                    if (!parseResult.success) {
                        set.status = 400;
                        return `Invalid user ID: ${parseResult.error}`;
                    }
                    const uid_num = parseResult.value!;

                    const user = await db.query.users.findFirst({ where: eq(users.id, uid_num) })
                    if (!user) {
                        set.status = 404
                        return 'User not found'
                    }
                    return {
                        id: user.id,
                        username: user.username,
                        avatar: user.avatar,
                        permission: user.permission === 1,
                        createdAt: user.createdAt,
                        updatedAt: user.updatedAt,
                    }
                })
        )
}