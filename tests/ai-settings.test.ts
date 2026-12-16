// AI 助手设置参数 C1+C2 集成测试：白名单注册表、L1/L2 分级、
// L3 永不注册（footer/ai.*/webhook）、类型强校验、no-op、URL 来源
// 规则、diff 卡 propose 不落库、confirm 落库+回读、stale 整卡失效、
// undo 恢复（含键原本不存在/手改后二次确认）、公告结构化拼装。
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { eq } from "drizzle-orm";
import Container from "typedi";
import * as schema from "../server/src/db/schema";
import { files, info } from "../server/src/db/schema";
import { CacheImpl } from "../server/src/utils/cache";
import { confirmAction, proposeAction, undoAction } from "../server/src/utils/ai-actions";
import { executeAiTool, toolDefinitions } from "../server/src/utils/ai-tools";
import {
    forbiddenSettingReason, settingDef, SETTING_KEYS, validateSettingValue,
} from "../server/src/utils/settings-registry";

const DDL = `
CREATE TABLE users (id integer PRIMARY KEY, username text NOT NULL, openid text NOT NULL, avatar text, permission integer DEFAULT 0, created_at integer DEFAULT (unixepoch()) NOT NULL, updated_at integer DEFAULT (unixepoch()) NOT NULL);
CREATE TABLE feeds (id integer PRIMARY KEY, alias text, title text, summary text DEFAULT '' NOT NULL, summary_source text DEFAULT 'excerpt' NOT NULL, content_hash text, ai_summary_status text DEFAULT 'idle' NOT NULL, cover text, cover_source text DEFAULT 'excerpt' NOT NULL, content text NOT NULL, listed integer DEFAULT 1 NOT NULL, draft integer DEFAULT 1 NOT NULL, top integer DEFAULT 0 NOT NULL, uid integer NOT NULL, created_at integer DEFAULT (unixepoch()) NOT NULL, updated_at integer DEFAULT (unixepoch()) NOT NULL);
CREATE TABLE hashtags (id integer PRIMARY KEY, name text NOT NULL, description text, created_at integer DEFAULT (unixepoch()) NOT NULL, updated_at integer DEFAULT (unixepoch()) NOT NULL);
CREATE TABLE feed_hashtags (feed_id integer NOT NULL, hashtag_id integer NOT NULL, created_at integer DEFAULT (unixepoch()) NOT NULL, updated_at integer DEFAULT (unixepoch()) NOT NULL);
CREATE TABLE files (id integer PRIMARY KEY, path text NOT NULL UNIQUE, name text NOT NULL, size integer NOT NULL, mime_type text NOT NULL, user_id integer NOT NULL, thumbnail_hash text, width integer, height integer, access_level text DEFAULT 'public' NOT NULL, is_folder integer DEFAULT 0 NOT NULL, parent_path text, hash text NOT NULL, created_at integer DEFAULT (unixepoch()) NOT NULL, modified_at integer DEFAULT (unixepoch()) NOT NULL);
CREATE TABLE feed_files (feed_id integer NOT NULL, file_id integer NOT NULL, relation_type text DEFAULT 'embed' NOT NULL, display_order integer DEFAULT 0 NOT NULL, created_at integer DEFAULT (unixepoch()) NOT NULL);
CREATE TABLE comments (id integer PRIMARY KEY, feed_id integer NOT NULL, user_id integer, parent_id integer, nickname text, status text DEFAULT 'published' NOT NULL, source text DEFAULT 'user' NOT NULL, content text NOT NULL, created_at integer DEFAULT (unixepoch()) NOT NULL, updated_at integer DEFAULT (unixepoch()) NOT NULL);
CREATE TABLE info (key text NOT NULL UNIQUE, value text NOT NULL);
CREATE TABLE ai_usage (id integer PRIMARY KEY, feature text NOT NULL, provider text NOT NULL, model text NOT NULL, status text NOT NULL, neurons_est integer DEFAULT 0 NOT NULL, duration_ms integer DEFAULT 0 NOT NULL, error text, feed_id integer, created_at integer DEFAULT (unixepoch()) NOT NULL);
CREATE TABLE ai_conversations (id integer PRIMARY KEY, title text DEFAULT '' NOT NULL, created_at integer DEFAULT (unixepoch()) NOT NULL, updated_at integer DEFAULT (unixepoch()) NOT NULL);
CREATE TABLE ai_messages (id integer PRIMARY KEY, conversation_id integer NOT NULL, role text NOT NULL, content text NOT NULL, tool_calls text, created_at integer DEFAULT (unixepoch()) NOT NULL);
CREATE TABLE friends (id integer PRIMARY KEY, name text NOT NULL, desc text, avatar text NOT NULL, url text NOT NULL, uid integer NOT NULL, accepted integer DEFAULT 0 NOT NULL, health text DEFAULT '' NOT NULL, sort integer DEFAULT 0 NOT NULL, created_at integer DEFAULT (unixepoch()) NOT NULL, updated_at integer DEFAULT (unixepoch()) NOT NULL);
CREATE TABLE ai_pending_actions (id integer PRIMARY KEY, conversation_id integer, kind text NOT NULL, title text DEFAULT '' NOT NULL, summary text DEFAULT '' NOT NULL, danger text DEFAULT 'normal' NOT NULL, status text DEFAULT 'pending' NOT NULL, payload text NOT NULL, snapshot text, result text, error text, created_at integer DEFAULT (unixepoch()) NOT NULL, expires_at integer NOT NULL, updated_at integer DEFAULT (unixepoch()) NOT NULL, executed_at integer);
`;

async function setup(client: Record<string, unknown> = {}, server: Record<string, unknown> = {}) {
    const sqlite = new Database(":memory:");
    sqlite.exec(DDL);
    const db: any = drizzle(sqlite, { schema });
    Container.set("db", db);
    Container.set("env", { S3_ACCESS_HOST: "https://blogbucket.115694.xyz" });
    Container.set("cache", new CacheImpl());
    Container.set("server.config", new CacheImpl("server.config"));
    Container.set("client.config", new CacheImpl("client.config"));
    await db.insert(info).values([
        { key: "config:client", value: JSON.stringify(client) },
        { key: "config:server", value: JSON.stringify(server) },
    ]);
    await db.insert(files).values({
        path: "/images/bg.png", name: "bg.png", size: 10, mimeType: "image/png",
        userId: 1, hash: "h1", parentPath: "/images",
    });
    return { db };
}
const clientCfg = async (db: any) => JSON.parse(
    (await db.query.info.findFirst({ where: eq(info.key, "config:client") })).value);
const serverCfg = async (db: any) => JSON.parse(
    (await db.query.info.findFirst({ where: eq(info.key, "config:server") })).value);
const propose = (changes: any, userTexts: string[] = []) =>
    proposeAction("update_settings", { changes }, { uid: 1, userTexts });

describe("注册表边界（纯函数）", () => {
    test("L3 永不注册：footer/ai.*/webhook/未知键不在菜单，工具枚举同源", () => {
        for (const k of ["footer", "ai.enabled", "ai.budget", "WEBHOOK_URL",
            "S3_ACCESS_HOST", "site.createdAt", "friend_apply_auto_accept",
            "friend_ua", "music.enabled", "music.volume", "bg.enabled"])
            expect(SETTING_KEYS).not.toContain(k);
        expect(forbiddenSettingReason("footer")).toContain("永不开放");
        expect(forbiddenSettingReason("ai.budget")).toContain("永久排除");
        const def = (toolDefinitions() as any[])
            .find((d) => d.function.name === "propose_update_settings");
        const enumKeys = def.function.parameters.properties.changes.items
            .properties.key.enum;
        expect(enumKeys).toEqual(SETTING_KEYS);
    });
    test("类型强校验：字符串布尔拒、枚举外拒、危险协议拒、顺序排列校验", () => {
        expect(validateSettingValue(settingDef("background.enabled")!, "false").ok).toBe(false);
        expect(validateSettingValue(settingDef("background.enabled")!, false).ok).toBe(true);
        expect(validateSettingValue(settingDef("ui.defaultViewMode")!, "masonry").ok).toBe(false);
        expect(validateSettingValue(settingDef("author.social.github")!, "javascript:alert(1)").ok).toBe(false);
        expect(validateSettingValue(settingDef("author.social.github")!, "Coolapk-Code9527").ok).toBe(true);
        expect(validateSettingValue(settingDef("sidebar.order")!, "music,music").ok).toBe(false);
        expect(validateSettingValue(settingDef("sidebar.order")!, "music, profile").ok).toBe(true);
        expect(validateSettingValue(settingDef("announcements.data")!, "[]").ok).toBe(false);
    });
});

describe("propose/confirm/undo 全链路", () => {
    test("L1 关背景+切视图：propose 不落库，普通确认落库，undo 恢复（含键原本不存在）", async () => {
        const { db } = await setup({ "background.enabled": true, "author.name": "主人" });
        const r = await propose([
            { key: "background.enabled", value: false },
            { key: "ui.defaultViewMode", value: "list" },
        ]);
        if (!r.ok) throw new Error(r.error);
        expect(r.action.danger).toBe("normal");
        expect(r.action.summary).toContain("全站背景图开关：开 → 关");
        expect((await clientCfg(db))["background.enabled"]).toBe(true); // 未确认不落库

        const done = await confirmAction(r.action.id, { uid: 1 });
        expect(done.ok).toBe(true);
        const cfg = await clientCfg(db);
        expect(cfg["background.enabled"]).toBe(false);
        expect(cfg["ui.defaultViewMode"]).toBe("list");
        expect(cfg["author.name"]).toBe("主人"); // 非卡内键不动

        expect((await undoAction(r.action.id, {})).ok).toBe(true);
        const back = await clientCfg(db);
        expect(back["background.enabled"]).toBe(true);
        expect("ui.defaultViewMode" in back).toBe(false); // 原本不存在→删除回落默认
    });

    test("L2 关评论+关登录：整卡 high，无 confirmDanger 400 且保持 pending，二次确认才执行", async () => {
        const { db } = await setup({});
        const r = await propose([
            { key: "comment.enabled", value: false },
            { key: "sidebar.enabled", value: true },
        ]);
        if (!r.ok) throw new Error(r.error);
        expect(r.action.danger).toBe("high");
        expect(r.action.summary).toContain("访客无法");
        const denied = await confirmAction(r.action.id, { uid: 1 });
        expect(denied.statusCode).toBe(400);
        expect((await clientCfg(db))["comment.enabled"]).toBeUndefined();
        expect((await confirmAction(r.action.id, { uid: 1, confirmDanger: true })).ok).toBe(true);
        expect((await clientCfg(db))["comment.enabled"]).toBe(false);
    });

    test("编造键/ai.*/字符串布尔/no-op/超5键/重复键全部拒建卡", async () => {
        await setup({ "background.enabled": false });
        for (const changes of [
            [{ key: "bg.enabled", value: true }],
            [{ key: "ai.budget", value: 100 }],
            [{ key: "footer", value: "<b>x</b>" }],
            [{ key: "background.enabled", value: "true" }],
            [{ key: "background.enabled", value: false }], // no-op（现值即关）
            [{ key: "sidebar.enabled", value: false }],     // no-op（默认即关）
            Array.from({ length: 6 }, (_, i) => ({ key: "author.name", value: `n${i}` })),
            [{ key: "author.name", value: "a" }, { key: "author.name", value: "b" }],
        ]) {
            const r = await propose(changes);
            expect(r.ok).toBe(false);
        }
        const ai = await propose([{ key: "ai.budget", value: 100 }]);
        if (!ai.ok) expect(ai.error).toContain("永久排除");
    });

    test("URL 来源规则：模型自创拒、主人原话放行、文件管理已有放行、清空放行", async () => {
        const { db } = await setup({ "music.url": "https://example.com/old.mp3" });
        const invented = await propose(
            [{ key: "background.url", value: "https://evil.example/bg.png" }], ["换个背景图"]);
        expect(invented.ok).toBe(false);
        if (!invented.ok) expect(invented.error).toContain("拒绝建卡");

        const fromUser = await propose(
            [{ key: "background.url", value: "https://cdn.example.com/bg.png" }],
            ["背景图换成 https://cdn.example.com/bg.png"]);
        expect(fromUser.ok).toBe(true);

        const fromFiles = await propose(
            [{ key: "background.url", value: "https://blogbucket.115694.xyz/images/bg.png" }],
            ["背景图用文件管理里的 bg.png"]);
        expect(fromFiles.ok).toBe(true);

        const clear = await propose([{ key: "music.url", value: "" }], ["关掉音乐"]);
        expect(clear.ok).toBe(true);
        if (clear.ok) {
            expect((await confirmAction(clear.action.id, { uid: 1, confirmDanger: true })).ok).toBe(true);
            expect((await clientCfg(db))["music.url"]).toBe("");
            expect((await undoAction(clear.action.id, {})).ok).toBe(true);
            expect((await clientCfg(db))["music.url"]).toBe("https://example.com/old.mp3");
        }
    });

    test("stale：propose 后主人手改，confirm 整卡 409 不执行", async () => {
        const { db } = await setup({ "author.name": "旧名" });
        const r = await propose([{ key: "author.name", value: "新名" }]);
        if (!r.ok) throw new Error(r.error);
        await db.update(info).set({
            value: JSON.stringify({ "author.name": "手改名" }),
        }).where(eq(info.key, "config:client"));
        const done = await confirmAction(r.action.id, { uid: 1 });
        expect(done.ok).toBe(false);
        expect(done.statusCode).toBe(409);
        expect((await clientCfg(db))["author.name"]).toBe("手改名");
    });

    test("undo 覆盖手改需二次确认；server 键 friend_crontab 走 server 配置", async () => {
        const { db } = await setup({}, { "friend_crontab": true, "ai.enabled": true });
        const r = await propose([{ key: "friend_crontab", value: false }]);
        if (!r.ok) throw new Error(r.error);
        expect(r.action.danger).toBe("high");
        expect((await confirmAction(r.action.id, { uid: 1, confirmDanger: true })).ok).toBe(true);
        expect((await serverCfg(db))["friend_crontab"]).toBe(false);
        expect((await serverCfg(db))["ai.enabled"]).toBe(true); // ai.* 不被整包冲掉

        // 执行后手改回 true，撤销将覆盖手改→需 confirmDanger
        await db.update(info).set({
            value: JSON.stringify({ "friend_crontab": true, "ai.enabled": true }),
        }).where(eq(info.key, "config:server"));
        const denied = await undoAction(r.action.id, {});
        expect(denied.statusCode).toBe(400);
        expect(denied.action?.undoRequiresConfirmDanger).toBe(true);
        expect((await undoAction(r.action.id, { confirmDanger: true })).ok).toBe(true);
        expect((await serverCfg(db))["friend_crontab"]).toBe(true);
    });

    test("公告结构化编辑：拼装落库保留旧 id/createdAt，no-op 拒，undo 恢复", async () => {
        const old = JSON.stringify([{
            id: "welcome", title: "欢迎", content: "你好", priority: "normal",
            createdAt: "2026-01-01T00:00:00.000Z",
        }]);
        const { db } = await setup({ "announcements.data": old });
        const noop = await propose([{
            key: "announcements.data",
            value: [{ id: "welcome", title: "欢迎", content: "你好" }],
        }]);
        expect(noop.ok).toBe(false);

        const r = await propose([{
            key: "announcements.data",
            value: [
                { id: "welcome", title: "欢迎", content: "你好呀" },
                { title: "新公告", content: "第二条", priority: "important" },
            ],
        }]);
        if (!r.ok) throw new Error(r.error);
        expect(r.action.danger).toBe("high");
        expect((await confirmAction(r.action.id, { uid: 1, confirmDanger: true })).ok).toBe(true);
        const saved = JSON.parse((await clientCfg(db))["announcements.data"]);
        expect(saved).toHaveLength(2);
        expect(saved[0].createdAt).toBe("2026-01-01T00:00:00.000Z");
        expect(saved[1].id).toContain("announcement_");
        expect((await undoAction(r.action.id, {})).ok).toBe(true);
        expect((await clientCfg(db))["announcements.data"]).toBe(old);
    });

    test("get_settings_schema：菜单含现值/等级，不含 L3；prefix 附影响说明", async () => {
        await setup({ "music.autoplay": true, footer: "<script>x</script>" });
        const all = await executeAiTool("get_settings_schema", {}, { uid: 1 });
        expect(all.ok).toBe(true);
        expect(all.result).not.toContain("footer");
        expect(all.result).not.toContain("ai.");
        expect(all.result.length).toBeLessThan(6000); // 不被工具上限截断
        const music = JSON.parse((await executeAiTool(
            "get_settings_schema", { prefix: "music." }, { uid: 1 })).result);
        const autoplay = music.settings.find((s: any) => s.key === "music.autoplay");
        expect(autoplay.current).toBe(true);
        expect(autoplay.effect).toContain("自动播放");
        const url = music.settings.find((s: any) => s.key === "music.url");
        expect(url.danger).toBe("L2");
    });
});
