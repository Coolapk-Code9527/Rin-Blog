// AI 助手 B期待确认卡集成测试：bun:sqlite 真库跑 propose -> confirm/
// reject/undo 全链路（不 mock 业务层）。覆盖：propose 不落业务库、
// 高危 confirmDanger、防重复执行、24h 过期、stale 复核、快照撤销、
// 标签/文件引用/评论语义、编造 id 拒绝、长度钳制。
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { eq } from "drizzle-orm";
import Container from "typedi";
import * as schema from "../server/src/db/schema";
import {
    aiPendingActions, comments, feedFiles, feedHashtags, feeds, files, friends, hashtags,
} from "../server/src/db/schema";
import { CacheImpl } from "../server/src/utils/cache";
import {
    confirmAction, dangerFor, listActions, normalizeTags, proposeAction,
    rejectAction, stripOuterMarkdownFence, undoAction, ACTION_TTL_MS,
} from "../server/src/utils/ai-actions";
import { executeAiTool } from "../server/src/utils/ai-tools";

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
CREATE TABLE friends (id integer PRIMARY KEY, name text NOT NULL, desc text, avatar text NOT NULL, url text NOT NULL, uid integer NOT NULL, accepted integer DEFAULT 0 NOT NULL, health text DEFAULT '' NOT NULL, sort integer DEFAULT 0 NOT NULL, created_at integer DEFAULT (unixepoch()) NOT NULL, updated_at integer DEFAULT (unixepoch()) NOT NULL);\nCREATE TABLE ai_pending_actions (id integer PRIMARY KEY, conversation_id integer, kind text NOT NULL, title text DEFAULT '' NOT NULL, summary text DEFAULT '' NOT NULL, danger text DEFAULT 'normal' NOT NULL, status text DEFAULT 'pending' NOT NULL, payload text NOT NULL, snapshot text, result text, error text, created_at integer DEFAULT (unixepoch()) NOT NULL, expires_at integer NOT NULL, updated_at integer DEFAULT (unixepoch()) NOT NULL, executed_at integer);
`;

async function setup() {
    const sqlite = new Database(":memory:");
    sqlite.exec(DDL);
    const db: any = drizzle(sqlite, { schema });
    Container.set("db", db);
    Container.set("env", {});
    Container.set("cache", new CacheImpl());
    Container.set("server.config", new CacheImpl("server.config"));
    Container.set("client.config", new CacheImpl("client.config"));
    await db.insert(schema.users).values({ id: 1, username: "admin", openid: "gh1", permission: 1 });
    const now = new Date();
    const [draft] = await db.insert(feeds).values({
        title: "草稿一", content: "草稿正文 ![图](/images/a.png)", summary: "草稿摘要",
        summarySource: "manual", cover: "", draft: 1, listed: 0, uid: 1,
        createdAt: now, updatedAt: now,
    }).returning({ id: feeds.id });
    const [pub] = await db.insert(feeds).values({
        title: "已发布", content: "发布正文", summary: "发布摘要",
        cover: "", draft: 0, listed: 1, uid: 1, createdAt: now, updatedAt: now,
    }).returning({ id: feeds.id });
    const [tagUsed] = await db.insert(hashtags).values({ name: "技术" }).returning({ id: hashtags.id });
    const [tagFree] = await db.insert(hashtags).values({ name: "空标签" }).returning({ id: hashtags.id });
    await db.insert(feedHashtags).values({ feedId: pub.id, hashtagId: tagUsed.id });
    const [fileA] = await db.insert(files).values({
        path: "/images/a.png", name: "a.png", size: 10, mimeType: "image/png",
        userId: 1, hash: "h1", parentPath: "/images",
    }).returning({ id: files.id });
    const [fileStale] = await db.insert(files).values({
        path: "/images/stale.png", name: "stale.png", size: 10, mimeType: "image/png",
        userId: 1, hash: "h2", parentPath: "/images",
    }).returning({ id: files.id });
    const [reader] = await db.insert(comments).values({
        feedId: pub.id, nickname: "读者", content: "写得好", status: "published", source: "user",
    }).returning({ id: comments.id });
    const [aiDraft] = await db.insert(comments).values({
        feedId: pub.id, userId: 1, parentId: reader.id, nickname: "AI 助手",
        content: "谢谢支持", status: "pending", source: "ai",
    }).returning({ id: comments.id });
    return { db, draftId: draft.id, pubId: pub.id, tagUsed: tagUsed.id, tagFree: tagFree.id, fileA: fileA.id, fileStale: fileStale.id, readerId: reader.id, aiDraftId: aiDraft.id };
}
const feedOf = async (db: any, id: number) =>
    db.query.feeds.findFirst({ where: eq(feeds.id, id) });
const mustPropose = async (kind: any, args: any) => {
    const r = await proposeAction(kind, args, { uid: 1 });
    if (!r.ok) throw new Error(`propose ${kind} 失败: ${r.error}`);
    return r.action;
};

describe("纯函数边界", () => {
    test("danger 判定：发布/删除 high，删无引用标签 normal", () => {
        expect(dangerFor("publish_article")).toBe("high");
        expect(dangerFor("delete_draft")).toBe("high");
        expect(dangerFor("publish_comment_draft")).toBe("high");
        expect(dangerFor("delete_tag", { tagRefs: 2 })).toBe("high");
        expect(dangerFor("delete_tag", { tagRefs: 0 })).toBe("normal");
        expect(dangerFor("create_draft")).toBe("normal");
        expect(dangerFor("set_tags")).toBe("normal");
        expect(dangerFor("update_article", { published: true })).toBe("high");
        expect(dangerFor("update_article", { published: false })).toBe("normal");
        expect(dangerFor("delete_comment")).toBe("high");
        expect(dangerFor("delete_friend")).toBe("high");
        expect(dangerFor("rename_tag")).toBe("normal");
    });
    test("标签归一化去重/去#/钳制，非数组 null", () => {
        expect(normalizeTags(["#技术", " 技术 ", "生活", ""])).toEqual(["技术", "生活"]);
        expect(normalizeTags("技术")).toBeNull();
        expect(normalizeTags([])).toEqual([]);
    });
});

describe("propose 不落业务库 + confirm 执行 + undo", () => {
    test("新建草稿：propose 后无新文章，confirm 建草稿带标签/文件关联，重复 confirm 409，undo 删除", async () => {
        const { db, fileA } = await setup();
        const before = (await db.select().from(feeds)).length;
        const card = await mustPropose("create_draft", {
            title: "新草稿", content: "正文 ![图](/images/a.png)", tags: ["技术", "随笔"],
        });
        expect(card.status).toBe("pending");
        expect(card.danger).toBe("normal");
        expect(new Date(card.expiresAt!).getTime() - new Date(card.createdAt!).getTime())
            .toBe(ACTION_TTL_MS);
        expect((await db.select().from(feeds)).length).toBe(before);

        const done = await confirmAction(card.id, { uid: 1 });
        expect(done.ok).toBe(true);
        const feedId = done.action!.result.feedId;
        const feed = await feedOf(db, feedId);
        expect(feed.draft).toBe(1);
        expect(feed.summary).toContain("正文");
        expect(feed.cover).toBe("/images/a.png");
        const tagRows = await db.select().from(feedHashtags).where(eq(feedHashtags.feedId, feedId));
        expect(tagRows.length).toBe(2);
        const refRows = await db.select().from(feedFiles).where(eq(feedFiles.feedId, feedId));
        expect(refRows.map((r: any) => r.fileId)).toEqual([fileA]);

        const again = await confirmAction(card.id, { uid: 1 });
        expect(again.ok).toBe(false);
        expect(again.statusCode).toBe(409);

        const undone = await undoAction(card.id, {});
        expect(undone.ok).toBe(true);
        expect(undone.action!.status).toBe("undone");
        expect(await feedOf(db, feedId)).toBeUndefined();
    });

    test("新建撤销：草稿已发布时无 confirmDanger 400，带后删除", async () => {
        const { db } = await setup();
        const card = await mustPropose("create_draft", { title: "t", content: "c" });
        const done = await confirmAction(card.id, { uid: 1 });
        await db.update(feeds).set({ draft: 0, listed: 1 })
            .where(eq(feeds.id, done.action!.result.feedId));
        const denied = await undoAction(card.id, {});
        expect(denied.statusCode).toBe(400);
        expect(denied.action!.danger).toBe("high"); // 回传升级，前端据此二次确认
        expect((await undoAction(card.id, { confirmDanger: true })).ok).toBe(true);
    });

    test("发布高危：无 confirmDanger 400 且保持 pending，带后发布，undo 转回草稿；下线同理可逆", async () => {
        const { db, draftId } = await setup();
        const card = await mustPropose("publish_article", { id: draftId });
        expect(card.danger).toBe("high");
        const denied = await confirmAction(card.id, { uid: 1 });
        expect(denied.statusCode).toBe(400);
        expect((await listActions("pending")).map((a) => a.id)).toContain(card.id);
        expect((await feedOf(db, draftId)).draft).toBe(1);

        expect((await confirmAction(card.id, { confirmDanger: true, uid: 1 })).ok).toBe(true);
        const pub = await feedOf(db, draftId);
        expect(pub.draft).toBe(0);
        expect(pub.listed).toBe(1);
        expect((await undoAction(card.id, {})).ok).toBe(true);
        expect((await feedOf(db, draftId)).draft).toBe(1);

        const card2 = await mustPropose("publish_article", { id: draftId });
        await confirmAction(card2.id, { confirmDanger: true, uid: 1 });
        const unpub = await mustPropose("unpublish_article", { id: draftId });
        expect(unpub.danger).toBe("normal");
        expect((await confirmAction(unpub.id, { uid: 1 })).ok).toBe(true);
        expect((await feedOf(db, draftId)).draft).toBe(1);
        expect((await undoAction(unpub.id, {})).ok).toBe(true);
        expect((await feedOf(db, draftId)).draft).toBe(0);
    });

    test("修改草稿：草稿 normal 执行+undo 恢复；stale 时 confirm 409 标 failed 不执行", async () => {
        const { db, draftId } = await setup();

        const card = await mustPropose("update_draft", { id: draftId, title: "新标题", tags: ["生活"] });
        expect((await confirmAction(card.id, { uid: 1 })).ok).toBe(true);
        expect((await feedOf(db, draftId)).title).toBe("新标题");
        expect((await undoAction(card.id, {})).ok).toBe(true);
        expect((await feedOf(db, draftId)).title).toBe("草稿一");

        const staleCard = await mustPropose("update_draft", { id: draftId, title: "AI 标题" });
        await db.update(feeds).set({ content: "主人刚改的正文" }).where(eq(feeds.id, draftId));
        const r = await confirmAction(staleCard.id, { uid: 1 });
        expect(r.ok).toBe(false);
        expect(r.statusCode).toBe(409);
        expect(r.action!.status).toBe("failed");
        expect((await feedOf(db, draftId)).title).toBe("草稿一");
    });

    test("删除草稿高危 + undo 按快照恢复文章/标签；已发布拒绝", async () => {
        const { db, draftId, pubId, tagUsed } = await setup();
        expect((await proposeAction("delete_draft", { id: pubId })).ok).toBe(false);
        await db.insert(feedHashtags).values({ feedId: draftId, hashtagId: tagUsed });
        const card = await mustPropose("delete_draft", { id: draftId });
        expect(card.danger).toBe("high");
        expect((await confirmAction(card.id, { confirmDanger: true, uid: 1 })).ok).toBe(true);
        expect(await feedOf(db, draftId)).toBeUndefined();
        expect((await undoAction(card.id, {})).ok).toBe(true);
        const restored = await feedOf(db, draftId);
        expect(restored.title).toBe("草稿一");
        expect(restored.draft).toBe(1);
        const tagRows = await db.select().from(feedHashtags).where(eq(feedHashtags.feedId, draftId));
        expect(tagRows.length).toBe(1);
    });
});

describe("标签/文件引用/评论", () => {
    test("set_tags 执行+undo；删有引用标签 high、执行解绑、undo 恢复；删空标签 normal", async () => {
        const { db, pubId, tagUsed, tagFree } = await setup();
        const card = await mustPropose("set_tags", { id: pubId, tags: ["生活", "随笔"] });
        expect(card.payloadPreview.before).toEqual(["技术"]);
        expect((await confirmAction(card.id, { uid: 1 })).ok).toBe(true);
        let rows = await db.select().from(feedHashtags).where(eq(feedHashtags.feedId, pubId));
        expect(rows.length).toBe(2);
        expect((await undoAction(card.id, {})).ok).toBe(true);
        rows = await db.select().from(feedHashtags).where(eq(feedHashtags.feedId, pubId));
        expect(rows.map((r: any) => r.hashtagId)).toEqual([tagUsed]);

        const delUsed = await mustPropose("delete_tag", { name: "技术" });
        expect(delUsed.danger).toBe("high");
        expect((await confirmAction(delUsed.id, { uid: 1 })).statusCode).toBe(400);
        expect((await confirmAction(delUsed.id, { confirmDanger: true, uid: 1 })).ok).toBe(true);
        expect(await db.query.hashtags.findFirst({ where: eq(hashtags.id, tagUsed) })).toBeUndefined();
        expect((await undoAction(delUsed.id, {})).ok).toBe(true);
        expect(await db.query.hashtags.findFirst({ where: eq(hashtags.id, tagUsed) })).toBeDefined();
        rows = await db.select().from(feedHashtags).where(eq(feedHashtags.feedId, pubId));
        expect(rows.length).toBe(1);

        const delFree = await mustPropose("delete_tag", { id: tagFree });
        expect(delFree.danger).toBe("normal");
        expect((await confirmAction(delFree.id, { uid: 1 })).ok).toBe(true);
    });

    test("sync_file_refs 增补缺失+清陈旧、不删文件，undo 恢复关联；已同步拒绝建卡", async () => {
        const { db, draftId, fileA, fileStale } = await setup();
        await db.insert(feedFiles).values({ feedId: draftId, fileId: fileStale });
        const card = await mustPropose("sync_file_refs", { id: draftId });
        expect(card.payloadPreview.add).toEqual(["/images/a.png"]);
        expect(card.payloadPreview.remove).toEqual(["/images/stale.png"]);
        expect((await confirmAction(card.id, { uid: 1 })).ok).toBe(true);
        let refs = await db.select().from(feedFiles).where(eq(feedFiles.feedId, draftId));
        expect(refs.map((r: any) => r.fileId)).toEqual([fileA]);
        expect((await db.select().from(files)).length).toBe(2); // 文件未删
        expect((await proposeAction("sync_file_refs", { id: draftId })).ok).toBe(false);
        expect((await undoAction(card.id, {})).ok).toBe(true);
        refs = await db.select().from(feedFiles).where(eq(feedFiles.feedId, draftId));
        expect(refs.map((r: any) => r.fileId)).toEqual([fileStale]);
    });

    test("评论草稿发布高危+undo 回待审；丢弃+undo 恢复；回复执行、undo 需 confirmDanger", async () => {
        const { db, aiDraftId, readerId } = await setup();
        const pubCard = await mustPropose("publish_comment_draft", { id: aiDraftId, content: "谢谢你的支持！" });
        expect(pubCard.danger).toBe("high");
        expect((await confirmAction(pubCard.id, { confirmDanger: true, uid: 1 })).ok).toBe(true);
        let row = await db.query.comments.findFirst({ where: eq(comments.id, aiDraftId) });
        expect(row.status).toBe("published");
        expect(row.content).toBe("谢谢你的支持！");
        expect((await undoAction(pubCard.id, {})).ok).toBe(true);
        row = await db.query.comments.findFirst({ where: eq(comments.id, aiDraftId) });
        expect(row.status).toBe("pending");
        expect(row.content).toBe("谢谢支持");

        const discard = await mustPropose("discard_comment_draft", { id: aiDraftId });
        expect((await confirmAction(discard.id, { confirmDanger: true, uid: 1 })).ok).toBe(true);
        expect(await db.query.comments.findFirst({ where: eq(comments.id, aiDraftId) })).toBeUndefined();
        expect((await undoAction(discard.id, {})).ok).toBe(true);
        row = await db.query.comments.findFirst({ where: eq(comments.id, aiDraftId) });
        expect(row.status).toBe("pending");

        const reply = await mustPropose("reply_comment", {
            commentId: readerId, content: "感谢阅读 https://spam.example.com",
        });
        expect(reply.payloadPreview.content).not.toContain("spam.example.com");
        const done = await confirmAction(reply.id, { uid: 1 });
        expect(done.ok).toBe(true);
        const replyRow = await db.query.comments.findFirst({
            where: eq(comments.id, done.action!.result.commentId),
        });
        expect(replyRow.status).toBe("published");
        expect(replyRow.nickname).toBe("AI 助手");
        expect((await undoAction(reply.id, {})).statusCode).toBe(400);
        expect((await undoAction(reply.id, { confirmDanger: true })).ok).toBe(true);
        expect(await db.query.comments.findFirst({
            where: eq(comments.id, done.action!.result.commentId),
        })).toBeUndefined();
    });
});

describe("过期/拒绝/编造 id/钳制/工具入口", () => {
    test("过期卡 confirm 410 标 expired；reject 后不可 confirm；undo 非 executed 409", async () => {
        const { db, draftId } = await setup();
        const card = await mustPropose("publish_article", { id: draftId });
        await db.update(aiPendingActions)
            .set({ expiresAt: new Date(Date.now() - 1000) })
            .where(eq(aiPendingActions.id, card.id));
        const r = await confirmAction(card.id, { confirmDanger: true, uid: 1 });
        expect(r.statusCode).toBe(410);
        expect(r.action!.status).toBe("expired");
        expect((await feedOf(db, draftId)).draft).toBe(1);

        const card2 = await mustPropose("set_tags", { id: draftId, tags: ["x"] });
        expect((await rejectAction(card2.id)).ok).toBe(true);
        expect((await confirmAction(card2.id, { uid: 1 })).statusCode).toBe(409);
        expect((await undoAction(card2.id, {})).statusCode).toBe(409);
        expect((await listActions("rejected")).map((a) => a.id)).toContain(card2.id);
    });

    test("编造 id / 非法参数拒绝建卡；内容长度钳制", async () => {
        await setup();
        expect((await proposeAction("publish_article", { id: 99999 })).ok).toBe(false);
        expect((await proposeAction("publish_article", { id: "abc" })).ok).toBe(false);
        expect((await proposeAction("delete_tag", { name: "不存在的标签" })).ok).toBe(false);
        expect((await proposeAction("create_draft", { title: "", content: "x" })).ok).toBe(false);
        const card = await mustPropose("create_draft", {
            title: "长".repeat(300), content: "文".repeat(60000),
        });
        expect(card.payloadPreview.title.length).toBe(200);
        expect(card.payloadPreview.contentChars).toBe(50000);
        expect(card.payloadPreview.truncated).toBe(true);
    });

    test("executeAiTool propose_* 只建卡并回填未执行提示", async () => {
        const { db, draftId } = await setup();
        const r = await executeAiTool("propose_publish_article", { id: draftId }, { uid: 1 });
        expect(r.ok).toBe(true);
        expect(r.action?.kind).toBe("publish_article");
        expect(r.result).toContain("尚未执行");
        expect((await feedOf(db, draftId)).draft).toBe(1);
        const bad = await executeAiTool("publish_article", { id: draftId }, { uid: 1 });
        expect(bad.ok).toBe(false);
    });
});

describe("已发布编辑与补齐项", () => {
    test("改已发布：high 需 confirmDanger，执行改标题/正文/别名/置顶/封面/列出，undo 二次确认恢复", async () => {
        const { db, pubId } = await setup();
        const card = await mustPropose("update_article", {
            id: pubId, title: "发布新标题", content: "改后正文 ![图](/images/a.png)",
            alias: "hello-world", top: true, cover: "/images/a.png", listed: false,
            summary: "新摘要", tags: ["随笔"],
        });
        expect(card.danger).toBe("high");
        expect((await feedOf(db, pubId)).title).toBe("已发布"); // propose 不落库
        const noDanger = await confirmAction(card.id, { uid: 1 });
        expect(noDanger.ok).toBe(false);
        expect(noDanger.statusCode).toBe(400);
        expect((await feedOf(db, pubId)).title).toBe("已发布");
        const done = await confirmAction(card.id, { confirmDanger: true, uid: 1 });
        expect(done.ok).toBe(true);
        const feed = await feedOf(db, pubId);
        expect(feed.title).toBe("发布新标题");
        expect(feed.alias).toBe("hello-world");
        expect(feed.top).toBe(1);
        expect(feed.cover).toBe("/images/a.png");
        expect(feed.coverSource).toBe("manual");
        expect(feed.listed).toBe(0);
        expect(feed.draft).toBe(0);
        // undo 改已发布内容同样需二次确认
        expect((await undoAction(card.id, {})).statusCode).toBe(400);
        expect((await undoAction(card.id, { confirmDanger: true })).ok).toBe(true);
        const restored = await feedOf(db, pubId);
        expect(restored.title).toBe("已发布");
        expect(restored.alias).toBeNull();
        expect(restored.top).toBe(0);
        expect(restored.listed).toBe(1);
    });

    test("别名/封面校验：纯数字别名、javascript 封面、占用别名拒绝建卡", async () => {
        const { db, pubId, draftId } = await setup();
        await db.update(feeds).set({ alias: "taken" }).where(eq(feeds.id, draftId));
        expect((await proposeAction("update_article", { id: pubId, alias: "123" })).ok).toBe(false);
        expect((await proposeAction("update_article", { id: pubId, alias: "a/b" })).ok).toBe(false);
        expect((await proposeAction("update_article", { id: pubId, alias: "taken" })).ok).toBe(false);
        expect((await proposeAction("update_article", { id: pubId, cover: "javascript:alert(1)" })).ok).toBe(false);
        expect((await proposeAction("update_article", { id: pubId, cover: "//evil.example/x.png" })).ok).toBe(false);
        expect((await proposeAction("update_article", { id: draftId, listed: true })).ok).toBe(false);
    });

    test("状态变化 stale：草稿卡在发布后 confirm 409 不执行", async () => {
        const { db, draftId } = await setup();
        const card = await mustPropose("update_article", { id: draftId, title: "草稿改名" });
        expect(card.danger).toBe("normal");
        await db.update(feeds).set({ draft: 0, listed: 1 }).where(eq(feeds.id, draftId));
        const r = await confirmAction(card.id, { uid: 1 });
        expect(r.ok).toBe(false);
        expect(r.statusCode).toBe(409);
        expect((await feedOf(db, draftId)).title).toBe("草稿一");
    });

    test("rename_tag 执行+undo；重名拒绝", async () => {
        const { db, tagUsed, tagFree } = await setup();
        expect((await proposeAction("rename_tag", { id: tagUsed, newName: "空标签" })).ok).toBe(false);
        const card = await mustPropose("rename_tag", { id: tagUsed, newName: "科技", description: "技术文章" });
        expect((await confirmAction(card.id, { uid: 1 })).ok).toBe(true);
        const tag = await db.query.hashtags.findFirst({ where: eq(hashtags.id, tagUsed) });
        expect(tag.name).toBe("科技");
        expect(tag.description).toBe("技术文章");
        expect((await undoAction(card.id, {})).ok).toBe(true);
        expect((await db.query.hashtags.findFirst({ where: eq(hashtags.id, tagUsed) })).name).toBe("技术");
        expect(tagFree).toBeGreaterThan(0);
    });

    test("delete_comment high：回复提升根评论，undo 恢复父级；待审草稿拒绝", async () => {
        const { db, readerId, aiDraftId } = await setup();
        expect((await proposeAction("delete_comment", { id: aiDraftId })).ok).toBe(false);
        const card = await mustPropose("delete_comment", { id: readerId });
        expect(card.danger).toBe("high");
        expect((await confirmAction(card.id, { uid: 1 })).statusCode).toBe(400);
        expect((await confirmAction(card.id, { confirmDanger: true, uid: 1 })).ok).toBe(true);
        expect(await db.query.comments.findFirst({ where: eq(comments.id, readerId) })).toBeUndefined();
        expect((await db.query.comments.findFirst({ where: eq(comments.id, aiDraftId) })).parentId).toBeNull();
        expect((await undoAction(card.id, {})).ok).toBe(true);
        expect((await db.query.comments.findFirst({ where: eq(comments.id, readerId) })).content).toBe("写得好");
        expect((await db.query.comments.findFirst({ where: eq(comments.id, aiDraftId) })).parentId).toBe(readerId);
    });

    test("友链 create/update/reorder/delete 全链路 + undo；非法 URL 拒绝", async () => {
        const { db } = await setup();
        expect((await proposeAction("create_friend", {
            name: "坏站", desc: "x", avatar: "https://a.example/a.png", url: "javascript:alert(1)",
        })).ok).toBe(false);
        const c1 = await mustPropose("create_friend", {
            name: "甲站", desc: "甲", avatar: "https://a.example/a.png", url: "https://a.example",
        });
        const done1 = await confirmAction(c1.id, { uid: 1 });
        expect(done1.ok).toBe(true);
        const idA = done1.action!.result.friendId;
        const c2 = await mustPropose("create_friend", {
            name: "乙站", desc: "乙", avatar: "https://b.example/b.png", url: "https://b.example",
            accepted: false,
        });
        const idB = (await confirmAction(c2.id, { uid: 1 })).action!.result.friendId;
        // update + undo
        const upd = await mustPropose("update_friend", { id: idB, accepted: true, desc: "乙站新描述" });
        expect((await confirmAction(upd.id, { uid: 1 })).ok).toBe(true);
        let rowB = await db.query.friends.findFirst({ where: eq(friends.id, idB) });
        expect(rowB.accepted).toBe(1);
        expect((await undoAction(upd.id, {})).ok).toBe(true);
        rowB = await db.query.friends.findFirst({ where: eq(friends.id, idB) });
        expect(rowB.accepted).toBe(0);
        // reorder + undo
        const re = await mustPropose("reorder_friends", { ids: [idB, idA] });
        expect((await confirmAction(re.id, { uid: 1 })).ok).toBe(true);
        expect((await db.query.friends.findFirst({ where: eq(friends.id, idB) })).sort).toBe(10);
        expect((await undoAction(re.id, {})).ok).toBe(true);
        expect((await db.query.friends.findFirst({ where: eq(friends.id, idB) })).sort).toBe(20);
        // delete high + undo；create undo 需二次确认（已通过可见）
        const del = await mustPropose("delete_friend", { id: idA });
        expect(del.danger).toBe("high");
        expect((await confirmAction(del.id, { confirmDanger: true, uid: 1 })).ok).toBe(true);
        expect(await db.query.friends.findFirst({ where: eq(friends.id, idA) })).toBeUndefined();
        expect((await undoAction(del.id, {})).ok).toBe(true);
        expect((await db.query.friends.findFirst({ where: eq(friends.id, idA) })).name).toBe("甲站");
        expect((await undoAction(c1.id, {})).statusCode).toBe(400);
        expect((await undoAction(c1.id, { confirmDanger: true })).ok).toBe(true);
        expect(await db.query.friends.findFirst({ where: eq(friends.id, idA) })).toBeUndefined();
    });

    test("get_site_config 只读白名单键，footer/ai/敏感键不泄露；search 标签过滤在 limit 前", async () => {
        const { db, pubId } = await setup();
        await db.insert(schema.info).values({
            key: "config:client",
            value: JSON.stringify({
                "author.name": "测试站", "site.api_token": "should-not-leak",
                footer: "<script>evil</script>", "ai.budget": 999,
            }),
        });
        const r = await executeAiTool("get_site_config", { prefix: "author." }, { uid: 1 });
        expect(r.ok).toBe(true);
        expect(r.result).toContain("测试站");
        const all = await executeAiTool("get_site_config", {}, { uid: 1 });
        expect(all.result).not.toContain("should-not-leak");
        expect(all.result).not.toContain("evil");
        expect(all.result).not.toContain("ai.budget");
        const search = await executeAiTool("search_articles", { tag: "技术", limit: 1 }, { uid: 1 });
        expect(JSON.parse(search.result).articles.map((a: any) => a.id)).toEqual([pubId]);
        expect(db).toBeDefined();
    });

    test("整篇 ```markdown 外层围栏剥离（#18 回归）：无闭合/有闭合/普通代码块不动", async () => {
        // #18 形态：首行开围栏、无闭合，内含代码块
        expect(stripOuterMarkdownFence("```markdown\n# 标题\n\n```js\nx()\n```\n正文"))
            .toBe("# 标题\n\n```js\nx()\n```\n正文");
        expect(stripOuterMarkdownFence("```md\n# 标题\n正文\n```")).toBe("# 标题\n正文");
        expect(stripOuterMarkdownFence("```js\nx()\n```")).toBe("```js\nx()\n```");
        expect(stripOuterMarkdownFence("# 标题\n\n```markdown\n示例\n```"))
            .toBe("# 标题\n\n```markdown\n示例\n```");
        const { db, pubId } = await setup();
        const card = await mustPropose("update_article", {
            id: pubId, content: "```markdown\n# 新标题\n\n新正文",
        });
        expect((await confirmAction(card.id, { confirmDanger: true, uid: 1 })).ok).toBe(true);
        const row = await db.query.feeds.findFirst({ where: eq(feeds.id, pubId) });
        expect(row.content).toBe("# 新标题\n\n新正文");
    });
});
