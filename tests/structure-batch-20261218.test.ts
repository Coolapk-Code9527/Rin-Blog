// 结构批（2026-12-18）：visits 汇总层、标签/评论 SQL 分页、alias 唯一
// 约束+校验、缓存管理员/匿名形状隔离、adjacent 可见性。bun:sqlite 真库
// 跑汇总写入/迁移回填/服务 handler，不 mock 业务层。
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import Container from "typedi";
import * as fs from "fs";
import * as path from "path";
import * as schema from "../server/src/db/schema";
import { CacheImpl } from "../server/src/utils/cache";
import {
    recordVisit, getFeedVisitStats, getSiteVisitStats,
    utc8DayString, utc8TodayStartSec,
} from "../server/src/utils/visit-stats";
import { normalizeAlias } from "../server/src/utils/alias";
import { edgeCacheable, isMutationPath } from "../server/src/utils/edge-cache";
import {
    VISIT_SUMMARY_DDL, VISIT_SUMMARY_BACKFILL_SQL,
    ALIAS_UNIQUE_INDEX_SQL, ALIAS_DUPLICATES_SQL, D1_INDEX_SQL,
} from "../scripts/fix-top-field";
import { TagService } from "../server/src/services/tag";
import { CommentService } from "../server/src/services/comments";
import { FeedService } from "../server/src/services/feed";

const root = path.join(__dirname, "..");
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");

const DDL = `
CREATE TABLE users (id integer PRIMARY KEY, username text NOT NULL, openid text NOT NULL, avatar text, permission integer DEFAULT 0, created_at integer DEFAULT (unixepoch()) NOT NULL, updated_at integer DEFAULT (unixepoch()) NOT NULL);
CREATE TABLE feeds (id integer PRIMARY KEY, alias text, title text, summary text DEFAULT '' NOT NULL, summary_source text DEFAULT 'excerpt' NOT NULL, content_hash text, ai_summary_status text DEFAULT 'idle' NOT NULL, cover text, cover_source text DEFAULT 'excerpt' NOT NULL, content text NOT NULL, listed integer DEFAULT 1 NOT NULL, draft integer DEFAULT 1 NOT NULL, top integer DEFAULT 0 NOT NULL, uid integer NOT NULL, created_at integer DEFAULT (unixepoch()) NOT NULL, updated_at integer DEFAULT (unixepoch()) NOT NULL);
CREATE TABLE hashtags (id integer PRIMARY KEY, name text NOT NULL, description text, created_at integer DEFAULT (unixepoch()) NOT NULL, updated_at integer DEFAULT (unixepoch()) NOT NULL);
CREATE TABLE feed_hashtags (feed_id integer NOT NULL, hashtag_id integer NOT NULL, created_at integer DEFAULT (unixepoch()) NOT NULL, updated_at integer DEFAULT (unixepoch()) NOT NULL);
CREATE TABLE comments (id integer PRIMARY KEY, feed_id integer NOT NULL, user_id integer, parent_id integer, nickname text, status text DEFAULT 'published' NOT NULL, source text DEFAULT 'user' NOT NULL, content text NOT NULL, created_at integer DEFAULT (unixepoch()) NOT NULL, updated_at integer DEFAULT (unixepoch()) NOT NULL);
CREATE TABLE info (key text NOT NULL UNIQUE, value text NOT NULL);
CREATE TABLE visits (id integer PRIMARY KEY, feed_id integer NOT NULL, ip text NOT NULL, created_at integer DEFAULT (unixepoch()) NOT NULL);
CREATE TABLE files (id integer PRIMARY KEY, path text NOT NULL UNIQUE, name text NOT NULL, size integer NOT NULL, mime_type text NOT NULL, user_id integer NOT NULL, thumbnail_hash text, width integer, height integer, access_level text DEFAULT 'public' NOT NULL, is_folder integer DEFAULT 0 NOT NULL, parent_path text, hash text NOT NULL, created_at integer DEFAULT (unixepoch()) NOT NULL, modified_at integer DEFAULT (unixepoch()) NOT NULL);
CREATE TABLE feed_files (feed_id integer NOT NULL, file_id integer NOT NULL, relation_type text DEFAULT 'embed' NOT NULL, display_order integer DEFAULT 0 NOT NULL, created_at integer DEFAULT (unixepoch()) NOT NULL);
`;

function setupDb(withSummary = true) {
    const sqlite = new Database(":memory:");
    sqlite.exec(DDL);
    if (withSummary) for (const sql of VISIT_SUMMARY_DDL) sqlite.exec(sql);
    const db: any = drizzle(sqlite, { schema });
    Container.set("db", db);
    Container.set("env", {
        RIN_GITHUB_CLIENT_ID: "x", RIN_GITHUB_CLIENT_SECRET: "y",
        JWT_SECRET: "test-secret", FRONTEND_URL: "https://example.com",
    });
    Container.set("cache", new CacheImpl());
    Container.set("server.config", new CacheImpl("server.config"));
    Container.set("client.config", new CacheImpl("client.config"));
    sqlite.exec(`INSERT INTO users (id, username, openid, permission) VALUES (1, 'admin', 'gh1', 1)`);
    return { sqlite, db };
}

async function adminHeaders() {
    const enc = (o: any) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const head = enc({ alg: "HS256", typ: "JWT" });
    const body = enc({ id: 1, exp: Math.floor(Date.now() / 1000) + 3600 });
    const key = await crypto.subtle.importKey(
        "raw", new TextEncoder().encode("test-secret"),
        { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = await crypto.subtle.sign(
        "HMAC", key, new TextEncoder().encode(`${head}.${body}`));
    const token = `${head}.${body}.${Buffer.from(sig).toString("base64url")}`;
    return { authorization: `Bearer ${token}` };
}

const get = async (app: any, url: string, headers: any = {}) => {
    const res = await app.handle(new Request(`http://localhost${url}`, { headers }));
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* 纯文本响应 */ }
    return { status: res.status, json, text, headers: res.headers };
};

describe("UTC+8 今日口径", () => {
    test("切日边界：UTC 16:00 = UTC+8 次日零点", () => {
        const before = Date.UTC(2026, 11, 18, 15, 59, 59);
        const after = Date.UTC(2026, 11, 18, 16, 0, 0);
        expect(utc8DayString(before)).toBe("2026-12-18");
        expect(utc8DayString(after)).toBe("2026-12-19");
        expect(utc8TodayStartSec(after)).toBe(Math.floor(after / 1000));
        expect(utc8TodayStartSec(before)).toBe(Math.floor(Date.UTC(2026, 11, 17, 16) / 1000));
    });
});

describe("visits 汇总写入", () => {
    test("pv/uv 去重、全站与今日计数、跨日重置", async () => {
        const { sqlite, db } = setupDb();
        sqlite.exec(`INSERT INTO feeds (id, title, content, draft, listed, uid) VALUES
            (1, 'a', 'x', 0, 1, 1), (2, 'b', 'x', 0, 1, 1)`);
        const day1 = Date.UTC(2026, 11, 18, 2, 0, 0); // UTC+8 12-18 10:00
        expect(await recordVisit(db, 1, "1.1.1.1", day1)).toEqual({ pv: 1, uv: 1 });
        expect(await recordVisit(db, 1, "1.1.1.1", day1 + 1000)).toEqual({ pv: 2, uv: 1 });
        expect(await recordVisit(db, 1, "2.2.2.2", day1 + 2000)).toEqual({ pv: 3, uv: 2 });
        expect(await recordVisit(db, 2, "1.1.1.1", day1 + 3000)).toEqual({ pv: 1, uv: 1 });
        let site = await getSiteVisitStats(db, day1 + 4000);
        expect(site).toMatchObject({
            totalViews: 4, totalVisitors: 2, todayViews: 4, todayVisitors: 2,
        });
        expect(site!.firstVisitAt).toBe(Math.floor(day1 / 1000));
        // 次日读：today 报 0 不报昨日数
        const day2 = day1 + 86400000;
        site = await getSiteVisitStats(db, day2);
        expect(site).toMatchObject({ totalViews: 4, todayViews: 0, todayVisitors: 0 });
        // 次日写：today 重新起算，旧日去重行被清
        await recordVisit(db, 1, "1.1.1.1", day2);
        site = await getSiteVisitStats(db, day2);
        expect(site).toMatchObject({
            totalViews: 5, totalVisitors: 2, todayViews: 1, todayVisitors: 1,
        });
        const todayRows = sqlite.query(`SELECT day, ip FROM site_today_visitors`).all() as any[];
        expect(todayRows).toEqual([{ day: "2026-12-19", ip: "1.1.1.1" }]);
        const batch = await getFeedVisitStats(db, [1, 2, 999]);
        expect(batch.get(1)).toEqual({ pv: 4, uv: 2 });
        expect(batch.get(2)).toEqual({ pv: 1, uv: 1 });
        expect(batch.get(999)).toEqual({ pv: 0, uv: 0 });
        // 原始行保留可重建
        expect((sqlite.query(`SELECT COUNT(*) n FROM visits`).get() as any).n).toBe(5);
    });
});

describe("迁移回填与 alias 唯一索引", () => {
    test("回填幂等、口径与聚合一致", () => {
        const { sqlite } = setupDb(false);
        sqlite.exec(`INSERT INTO feeds (id, title, content, draft, listed, uid, alias) VALUES
            (1, 'a', 'x', 0, 1, 1, NULL), (2, 'b', 'x', 0, 1, 1, NULL), (3, 'c', 'x', 0, 1, 1, 'dup'), (4, 'd', 'x', 0, 1, 1, 'dup')`);
        const now = Math.floor(Date.now() / 1000);
        sqlite.exec(`INSERT INTO visits (feed_id, ip, created_at) VALUES
            (1, '1.1.1.1', ${now}), (1, '1.1.1.1', ${now}), (1, '2.2.2.2', ${now - 90000}),
            (2, '1.1.1.1', ${now}), (999, '9.9.9.9', ${now})`);
        for (const sql of VISIT_SUMMARY_DDL) sqlite.exec(sql);
        for (const sql of VISIT_SUMMARY_BACKFILL_SQL) sqlite.exec(sql);
        // 重跑不覆盖不报错
        for (const sql of VISIT_SUMMARY_BACKFILL_SQL) sqlite.exec(sql);
        const feedStats = sqlite.query(
            `SELECT feed_id, pv, uv FROM feed_visit_stats ORDER BY feed_id`).all();
        expect(feedStats).toEqual([
            { feed_id: 1, pv: 3, uv: 2 }, { feed_id: 2, pv: 1, uv: 1 },
        ]); // 孤儿 feed 999 不进文章汇总
        const site = sqlite.query(`SELECT * FROM site_visit_stats WHERE id = 1`).get() as any;
        expect(site.total_pv).toBe(5);
        expect(site.total_uv).toBe(3);
        expect(site.today_pv).toBe(4);
        // 重复别名可被查重 SQL 发现；清掉后唯一索引可建且拒绝再重复，
        // NULL 多行合法
        const dups = sqlite.query(ALIAS_DUPLICATES_SQL).all() as any[];
        expect(dups.length).toBe(1);
        expect(dups[0].alias).toBe("dup");
        sqlite.exec(`UPDATE feeds SET alias = NULL WHERE id = 4`);
        sqlite.exec(ALIAS_UNIQUE_INDEX_SQL);
        expect(() => sqlite.exec(
            `INSERT INTO feeds (title, content, uid, alias) VALUES ('e', 'x', 1, 'dup')`)).toThrow();
        sqlite.exec(`INSERT INTO feeds (title, content, uid, alias) VALUES ('f', 'x', 1, NULL)`);
    });

    test("0015.sql 与 ensureSchema 同批；唯一索引只在 ensureSchema 条件建", () => {
        const sql0015 = read("server/sql/0015.sql");
        for (const t of ["feed_visit_stats", "feed_visit_visitors", "site_visit_stats",
            "site_visit_visitors", "site_today_visitors"]) {
            expect(sql0015).toContain(t);
            expect(VISIT_SUMMARY_DDL.join("\n")).toContain(t);
        }
        for (const idx of ["idx_feed_hashtags_hashtag_feed",
            "idx_feed_hashtags_feed_hashtag",
            "idx_comments_feed_status_parent_created"]) {
            expect(sql0015).toContain(idx);
            expect(Object.values(D1_INDEX_SQL).flat().join("\n")).toContain(idx);
        }
        expect(sql0015).not.toContain("CREATE UNIQUE INDEX");
        expect(ALIAS_UNIQUE_INDEX_SQL).toContain("idx_feeds_alias_unique");
        expect(read("scripts/verify-schema.ts")).toContain("idx_feeds_alias_unique");
    });
});

describe("alias 校验", () => {
    test("归一化与拒绝口径", () => {
        expect(normalizeAlias("  hello-world ")).toBe("hello-world");
        expect(normalizeAlias("")).toBe("");
        expect(normalizeAlias("   ")).toBe("");
        expect(normalizeAlias("中文别名")).toBe("中文别名");
        for (const bad of ["123", "a/b", "a b", "a?b", "a#b", "a\\b",
            "adjacent", "SEARCH", "timeline", "x".repeat(101), 42, null]) {
            expect(normalizeAlias(bad as any)).toBeNull();
        }
    });
});

describe("标签 SQL 分页聚合", () => {
    test("计数口径、分页排序、限列形状", async () => {
        const { sqlite } = setupDb();
        sqlite.exec(`INSERT INTO hashtags (id, name) VALUES (1, 'tech'), (2, 'empty')`);
        const base = Math.floor(Date.UTC(2026, 0, 1) / 1000);
        for (let i = 1; i <= 12; i++) {
            sqlite.exec(`INSERT INTO feeds (id, title, summary, cover, content, draft, listed, uid, created_at, updated_at)
                VALUES (${i}, 't${i}', 's${i}', '', 'SECRET_CONTENT', 0, 1, 1, ${base + i * 100}, ${base + i * 100})`);
            sqlite.exec(`INSERT INTO feed_hashtags (feed_id, hashtag_id) VALUES (${i}, 1)`);
        }
        // 草稿+未列出各一，匿名计数与列表都应排除
        sqlite.exec(`INSERT INTO feeds (id, title, summary, cover, content, draft, listed, uid, created_at, updated_at) VALUES
            (20, 'draft', 's', '', 'x', 1, 1, 1, ${base + 9999}, ${base}),
            (21, 'unlisted', 's', '', 'x', 0, 0, 1, ${base + 9998}, ${base})`);
        sqlite.exec(`INSERT INTO feed_hashtags (feed_id, hashtag_id) VALUES (20, 1), (21, 1)`);
        const app = TagService();
        const list = await get(app, "/tag/");
        expect(list.status).toBe(200);
        expect(list.json.find((t: any) => t.name === "tech").feeds).toBe(12);
        expect(list.json.find((t: any) => t.name === "empty").feeds).toBe(0);
        const page1 = await get(app, "/tag/tech?page=1&limit=10");
        expect(page1.json.size).toBe(12);
        expect(page1.json.hasNext).toBe(true);
        expect(page1.json.feeds.map((f: any) => f.id)).toEqual(
            [12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
        expect(page1.text).not.toContain("SECRET_CONTENT");
        expect(page1.json.feeds[0].hashtags).toEqual([{ id: 1, name: "tech" }]);
        expect(page1.json.feeds[0].user.username).toBe("admin");
        const oldPage = await get(app, "/tag/tech?sort=old&page=2&limit=10");
        expect(oldPage.json.feeds.map((f: any) => f.id)).toEqual([11, 12]);
        expect(oldPage.json.hasNext).toBe(false);
        const adminList = await get(app, "/tag/", await adminHeaders());
        expect(adminList.json.find((t: any) => t.name === "tech").feeds).toBe(14);
    });
});

describe("评论 SQL 根分页", () => {
    test("根分页、子树、待审隐藏、孤儿提升、深链不丢", async () => {
        const { sqlite } = setupDb();
        sqlite.exec(`INSERT INTO feeds (id, title, content, draft, listed, uid)
            VALUES (1, 'a', 'x', 0, 1, 1)`);
        const base = Math.floor(Date.UTC(2026, 0, 1) / 1000);
        // 7 条根（id 1..7），根 7 下挂深链 8->9->10->11->12（深度 5）
        for (let i = 1; i <= 7; i++) {
            sqlite.exec(`INSERT INTO comments (id, feed_id, nickname, content, created_at, updated_at)
                VALUES (${i}, 1, '读者${i}|a@b.c', 'root${i}', ${base + i * 100}, ${base})`);
        }
        let parent = 7;
        for (let i = 8; i <= 12; i++) {
            sqlite.exec(`INSERT INTO comments (id, feed_id, parent_id, nickname, content, created_at, updated_at)
                VALUES (${i}, 1, ${parent}, 'r', 'deep${i}', ${base + i * 100}, ${base})`);
            parent = i;
        }
        // 待审 AI 草稿 13（匿名隐藏）+ 其子回复 14（父不可见，孤儿提升为根）
        sqlite.exec(`INSERT INTO comments (id, feed_id, user_id, nickname, status, source, content, created_at, updated_at)
            VALUES (13, 1, 1, 'AI', 'pending', 'ai', 'draft', ${base + 1300}, ${base})`);
        sqlite.exec(`INSERT INTO comments (id, feed_id, parent_id, nickname, content, created_at, updated_at)
            VALUES (14, 1, 13, 'r', 'orphan', ${base + 1400}, ${base})`);
        const app = CommentService();
        const page1 = await get(app, "/feed/comment/1?page=1&limit=5");
        expect(page1.status).toBe(200);
        expect(page1.json.size).toBe(8); // 7 根 + 孤儿 14；待审 13 不计
        expect(page1.json.total).toBe(13); // 14 条 - 1 待审
        expect(page1.json.hasNext).toBe(true);
        expect(page1.json.data.map((c: any) => c.id)).toEqual([14, 7, 6, 5, 4]);
        expect(page1.text).not.toContain("a@b.c"); // nickname 邮箱剥离
        const root7 = page1.json.data.find((c: any) => c.id === 7);
        const deepIds: number[] = [];
        const walk = (ns: any[]) => ns.forEach((n) => { deepIds.push(n.id); walk(n.replies); });
        walk(root7.replies);
        expect(deepIds).toEqual([8, 9, 10, 11, 12]); // 深链完整留在子树
        const page2 = await get(app, "/feed/comment/1?page=2&limit=5");
        expect(page2.json.data.map((c: any) => c.id)).toEqual([3, 2, 1]);
        expect(page2.json.hasNext).toBe(false);
        // 无参数旧数组形态兼容
        const all = await get(app, "/feed/comment/1");
        expect(Array.isArray(all.json)).toBe(true);
    });
});

describe("缓存形状隔离与 adjacent", () => {
    test("列表管理员/匿名形状不串、adjacent 可见性与失效、详情 PV 口径", async () => {
        const { sqlite, db } = setupDb();
        const base = Math.floor(Date.UTC(2026, 0, 1) / 1000);
        sqlite.exec(`INSERT INTO feeds (id, title, summary, cover, content, draft, listed, uid, created_at, updated_at) VALUES
            (1, 'old', 's', '', 'x', 0, 1, 1, ${base}, ${base}),
            (2, 'mid', 's', '', 'x', 0, 1, 1, ${base + 100}, ${base}),
            (3, 'new', 's', '', 'x', 0, 1, 1, ${base + 100}, ${base}),
            (4, 'draft', 's', '', 'x', 1, 1, 1, ${base + 200}, ${base})`);
        await recordVisit(db, 2, "1.1.1.1");
        const app = FeedService();
        const admin = await adminHeaders();
        // 管理员先请求列表（旧实现会把含 draft/listed 的形状写进公共缓存）
        const adminList = await get(app, "/feed/?page=1&limit=10", admin);
        expect(adminList.json.data[0]).toHaveProperty("draft");
        expect(adminList.headers.get("cache-control")).toContain("private");
        const anonList = await get(app, "/feed/?page=1&limit=10");
        expect(anonList.json.data[0]).not.toHaveProperty("draft");
        expect(anonList.json.data.find((f: any) => f.id === 2).pv).toBe(1);
        // popular 按汇总 pv 排序（置顶同为 0 时 pv 高者先）
        const popular = await get(app, "/feed/?page=1&limit=10&sort=popular");
        expect(popular.json.data[0].id).toBe(2);
        // adjacent：同时间 id 次序（2 的 next 是同秒的 3），草稿目标匿名 403
        const adj = await get(app, "/feed/adjacent/2");
        expect(adj.json.previousFeed.id).toBe(1);
        expect(adj.json.nextFeed.id).toBe(3);
        expect((await get(app, "/feed/adjacent/4")).status).toBe(403);
        expect((await get(app, "/feed/adjacent/4", admin)).status).toBe(200);
        // 邻居下线后立即反映（无内存缓存陈旧）
        sqlite.exec(`UPDATE feeds SET listed = 0 WHERE id = 3`);
        const adj2 = await get(app, "/feed/adjacent/2");
        expect(adj2.json.nextFeed).toBeNull();
        // 详情：匿名计 PV，管理员自览不计且不吃匿名快照
        const detail1 = await get(app, "/feed/2", { "cf-connecting-ip": "5.5.5.5" });
        expect(detail1.json.pv).toBe(2);
        const detailAdmin = await get(app, "/feed/2", admin);
        expect(detailAdmin.json.pv).toBe(2);
        const site = await getSiteVisitStats(db);
        expect(site!.totalViews).toBe(2);
    });

    test("alias 创建/更新校验与查重", async () => {
        const { sqlite } = setupDb();
        sqlite.exec(ALIAS_UNIQUE_INDEX_SQL);
        const app = FeedService();
        const admin = await adminHeaders();
        const post = async (url: string, body: any) => {
            const res = await app.handle(new Request(`http://localhost${url}`, {
                method: "POST",
                headers: { ...admin, "content-type": "application/json" },
                body: JSON.stringify(body),
            }));
            return { status: res.status, text: await res.text() };
        };
        const mk = (alias: string) => post("/feed/", {
            title: "t", content: "正文", summary: "摘要", alias,
            draft: true, listed: false, tags: [],
        });
        expect((await mk("hello")).status).toBe(200);
        expect((await mk("hello")).status).toBe(400); // 重复
        expect((await mk("123")).status).toBe(400); // 纯数字
        expect((await mk("adjacent")).status).toBe(400); // 保留段
        expect((await mk("a/b")).status).toBe(400);
        const id = (sqlite.query(`SELECT id FROM feeds WHERE alias = 'hello'`).get() as any).id;
        expect((await post(`/feed/${id}`, { alias: "world" })).status).toBe(200);
        expect((await mk("other")).status).toBe(200);
        expect((await post(`/feed/${id}`, { alias: "other" })).status).toBe(400);
        expect((await post(`/feed/${id}`, { alias: "" })).status).toBe(200);
        const row = sqlite.query(`SELECT alias FROM feeds WHERE id = ${id}`).get() as any;
        expect(row.alias).toBeNull();
    });
});

describe("边缘缓存评论与失效", () => {
    test("匿名评论可缓存、管理员不可；删评论/AI 发布 bump", () => {
        const req = (url: string, init?: RequestInit) => new Request(url, init);
        expect(edgeCacheable(req("https://x/feed/comment/1?page=1&limit=5"))).toBe(true);
        expect(edgeCacheable(req("https://x/feed/comment/1", {
            headers: { authorization: "Bearer t" },
        }))).toBe(false);
        expect(isMutationPath("/comment/3", "DELETE")).toBe(true);
        expect(isMutationPath("/ai/comment/pending/3/publish", "POST")).toBe(true);
        expect(isMutationPath("/feed/comment/1", "POST")).toBe(true);
    });

    test("读路径源码不变量：汇总优先、adjacent 无内存缓存、列表形状隔离", () => {
        const feed = read("server/src/services/feed.ts");
        expect(feed).toContain("feed_visit_stats");
        expect(feed).toContain("recordVisit");
        expect(feed).not.toContain("getBySuffix");
        expect(feed).toContain("_shape:anon");
        expect(feed).toContain("isNormalType && !admin");
        const stats = read("server/src/services/stats.ts");
        expect(stats).toContain("getSiteVisitStats");
        expect(stats).toContain("utc8TodayStartSec");
        expect(stats).not.toContain("setHours(0, 0, 0, 0)");
        const comments = read("server/src/services/comments.ts");
        expect(comments).toContain("WITH RECURSIVE");
        expect(comments).not.toContain("paginateCommentRoots");
        const tag = read("server/src/services/tag.ts");
        expect(tag).not.toContain("sortAndPaginateTagFeeds(");
        expect(tag).not.toContain("visibleTagCount(");
    });
});
