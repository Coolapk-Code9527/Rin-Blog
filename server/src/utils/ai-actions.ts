// AI 助手 B期写操作待确认卡：模型只能用 propose_* 生成卡片（落
// ai_pending_actions，不动业务数据），管理员 confirm 后服务端才执行真实
// 写；reject 丢弃，executed 可 undo 按 snapshot 恢复。安全边界：
// - 参数强校验：id 必须是正整数且目标真实存在（防模型编造 id），
//   内容长度钳制，标签去重限量；删除文章只允许草稿（已发布先下线），
//   编辑不限状态：草稿 normal、已发布/未列出 high（对外内容直接变化）。
// - danger=high（发布/删除/改已发布/删有引用标签/删评论/删友链）
//   confirm 必须带 confirmDanger。
// - 仅 pending 可 confirm（条件更新 pending->executing 防重复执行），
//   卡片 24h 过期失效；执行前按 snapshot 复核目标状态/内容 hash，
//   已变化（stale）拒绝执行并标 failed，需重新 propose。
// - 执行复用既有语义：摘要/封面预计算（feed-precompute）、标签绑定、
//   文件引用同步（只增补缺失关联+清陈旧关联，永不删文件）、
//   文章/标签/评论缓存清理。审计由服务层记 ai_usage chat:action:<kind>。
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
    aiPendingActions, comments, feedFiles, feedHashtags, feeds, files, friends, hashtags,
} from "../db/schema";
import { isHttpUrl } from "./validation";
import { contentHash, cleanCommentReply } from "./ai";
import { PublicCache } from "./cache";
import { getDB } from "./di";
import { computeSummaryCover, resolveCover } from "./feed-precompute";
import { extractFileReferences, filterFileReferences } from "./file-references";
import { normalizePath } from "./s3";
import { getEnv } from "./di";
import {
    assembleAnnouncements, effectiveSettingValue, forbiddenSettingReason,
    formatSettingValue, MAX_SETTING_CHANGES, readRawConfig, sameSettingValue,
    settingDef, validateSettingValue, writeRawConfig,
    type SettingDef, type SettingScope,
} from "./settings-registry";

export const ACTION_KINDS = [
    "create_draft", "update_draft", "update_article", "publish_article",
    "unpublish_article", "delete_draft", "set_tags", "delete_tag",
    "rename_tag", "publish_comment_draft", "discard_comment_draft",
    "reply_comment", "delete_comment", "sync_file_refs",
    "create_friend", "update_friend", "delete_friend", "reorder_friends",
    "update_settings",
] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];
export type ActionDanger = "normal" | "high";
export const ACTION_STATUSES = [
    "pending", "executing", "executed", "rejected", "expired", "failed", "undoing", "undone",
] as const;

export const PROPOSE_TOOL_TO_KIND: Record<string, ActionKind> = {
    propose_create_draft: "create_draft",
    // 旧工具名保留兼容（模型/历史习惯），与新名同映射 update_article：
    // 编辑不限草稿/已发布，风险分级在 propose 时按状态定 danger。
    propose_update_draft: "update_article",
    propose_update_article: "update_article",
    propose_publish_article: "publish_article",
    propose_unpublish_article: "unpublish_article",
    propose_delete_draft: "delete_draft",
    propose_set_tags: "set_tags",
    propose_delete_tag: "delete_tag",
    propose_publish_comment_draft: "publish_comment_draft",
    propose_discard_comment_draft: "discard_comment_draft",
    propose_reply_comment: "reply_comment",
    propose_delete_comment: "delete_comment",
    propose_rename_tag: "rename_tag",
    propose_sync_file_refs: "sync_file_refs",
    propose_create_friend: "create_friend",
    propose_update_friend: "update_friend",
    propose_delete_friend: "delete_friend",
    propose_reorder_friends: "reorder_friends",
    propose_update_settings: "update_settings",
};
export const PROPOSE_TOOL_NAMES = Object.keys(PROPOSE_TOOL_TO_KIND);

export const ACTION_TTL_MS = 24 * 60 * 60 * 1000;
export const LIMITS = {
    title: 200, content: 50000, summary: 500, tag: 50, tags: 20,
    comment: 500, reply: 300, alias: 100, cover: 500,
    friendName: 20, friendDesc: 100, friendUrl: 500,
} as const;

// danger 判定（纯函数）：发布/删除恒 high；编辑已发布/未列出文章 high
// （对外可见内容确认后立即变化），编辑草稿 normal；删标签仅有文章
// 引用时 high（无引用删空标签 normal）；其余 normal，卡片确认即闸门。
export function dangerFor(
    kind: ActionKind,
    opts: { tagRefs?: number; published?: boolean; settingsHigh?: boolean } = {},
): ActionDanger {
    // 设置参数：任一 L2 键整卡 high 二次确认，纯 L1 normal
    if (kind === "update_settings") return opts.settingsHigh ? "high" : "normal";
    if (kind === "publish_article" || kind === "publish_comment_draft"
        || kind === "delete_draft" || kind === "discard_comment_draft"
        || kind === "delete_comment" || kind === "delete_friend") return "high";
    if ((kind === "update_article" || kind === "update_draft") && opts.published)
        return "high";
    if (kind === "delete_tag") return (opts.tagRefs ?? 0) > 0 ? "high" : "normal";
    return "normal";
}

// 别名校验（纯函数）：空串=清除合法；禁空白/路径与查询字符、禁纯数字
// （与 /feed/:id 数字 id 冲突）。返回归一化别名或 null（非法）。
export function normalizeAlias(v: unknown): string | null {
    if (typeof v !== "string") return null;
    const alias = v.trim();
    if (!alias) return "";
    if (alias.length > LIMITS.alias || /[\s/?#\\]/.test(alias) || /^\d+$/.test(alias))
        return null;
    return alias;
}
// 封面校验：空串=清除回落正文首图；非空须 http/https 或站内绝对路径
// （单斜杠开头，禁 // 协议相对与 .. 穿越），防 javascript:/data: 入库。
export function validCover(v: unknown): string | null {
    if (typeof v !== "string") return null;
    const cover = v.trim();
    if (!cover) return "";
    if (cover.length > LIMITS.cover || /[\s\u0000-\u001f\u007f]/.test(cover)) return null;
    if (isHttpUrl(cover)) return cover;
    if (cover.startsWith("/") && !cover.startsWith("//") && !cover.includes(".."))
        return cover;
    return null;
}
const bool01 = (v: unknown): number | null =>
    v === true || v === 1 ? 1 : v === false || v === 0 ? 0 : null;

export function clampText(v: unknown, max: number): string {
    return typeof v === "string" ? v.trim().slice(0, max) : "";
}
// 剥离模型把整篇正文包进的 ```markdown 外层围栏（#18 实测：首行
// ```markdown 且无闭合围栏，前段被渲染成大代码块、长行撑大详情
// 容器）。仅 AI propose 入口做，手动写作页不剥（保留作者意图）。
// 只认 markdown/md 语言标记；闭合围栏在末行则一并剥，无闭合只剥
// 首行。普通代码块（```js 等）与正文中间的围栏不动。
export function stripOuterMarkdownFence(content: string): string {
    const lines = content.trim().split("\n");
    if (lines.length < 2) return content.trim();
    if (!/^(`{3,}|~{3,})\s*(markdown|md)\s*$/i.test(lines[0].trim()))
        return content.trim();
    const body = lines.slice(1);
    if (/^(`{3,}|~{3,})\s*$/.test(body[body.length - 1].trim())) body.pop();
    const stripped = body.join("\n").trim();
    return stripped || content.trim();
}
// 标签归一化：只认字符串数组，去 # 前缀/空白、去重、单标签与数量钳制。
// 非数组返回 null（与「传了空数组=清空标签」区分）。
export function normalizeTags(v: unknown): string[] | null {
    if (!Array.isArray(v)) return null;
    const out: string[] = [];
    for (const item of v) {
        if (typeof item !== "string") continue;
        const name = item.trim().replace(/^#+/, "").trim().slice(0, LIMITS.tag);
        if (name && !out.includes(name)) out.push(name);
        if (out.length >= LIMITS.tags) break;
    }
    return out;
}
export function validActionId(v: unknown): number | null {
    const n = typeof v === "number" ? v : Number(v);
    return Number.isInteger(n) && n > 0 ? n : null;
}
const sameSet = (a: (string | number)[], b: (string | number)[]) =>
    a.length === b.length && [...a].sort().join("\0") === [...b].sort().join("\0");
const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
const parseJson = (s: string | null | undefined): any => {
    if (!s) return null;
    try { return JSON.parse(s); } catch { return null; }
};

// 卡片对外形态：payload 只给预览（正文截断+字数），snapshot 永不暴露。
export function payloadPreview(kind: string, payload: any): any {
    if (!payload || typeof payload !== "object") return payload ?? null;
    const preview = { ...payload };
    if (typeof preview.content === "string" && preview.content.length > 500) {
        preview.contentChars = preview.content.length;
        preview.content = `${preview.content.slice(0, 500)}…（预览截断，全文 ${preview.contentChars} 字）`;
    }
    return preview;
}
export function shapeAction(row: any, now = Date.now()) {
    const payload = parseJson(row.payload);
    const preview = payloadPreview(row.kind, payload);
    const expired = row.status === "pending" && new Date(row.expiresAt).getTime() <= now;
    return {
        id: row.id, kind: row.kind, title: row.title, summary: row.summary,
        danger: row.danger as ActionDanger,
        status: expired ? "expired" : row.status,
        payload: preview, payloadPreview: preview,
        conversationId: row.conversationId ?? null,
        createdAt: iso(row.createdAt), expiresAt: iso(row.expiresAt),
        result: parseJson(row.result), error: row.error ?? null,
        // undo 需 confirmDanger 时由 undoAction 回传 true 并升级 danger
        undoRequiresConfirmDanger: false,
    };
}
export type ActionCard = ReturnType<typeof shapeAction>;

// userTexts：本会话主人原话（历史 user 消息+本轮），URL 来源规则核对用
type Ctx = { conversationId?: number | null; uid?: number; now?: number; userTexts?: string[] };
type ProposeResult = { ok: true; action: ActionCard } | { ok: false; error: string };
type ActionResult = {
    ok: boolean; statusCode: number; action?: ActionCard; error?: string;
    kind?: string; feedId?: number;
};

// ---- 缓存清理（与 feed/tag/comments 服务同语义；缓存未注入时不阻断执行）----
async function clearFeedCache(id: number, alias?: string | null) {
    try {
        const cache = PublicCache();
        await cache.deletePrefix("feeds_");
        await cache.delete(`feed_id:${id}`, false);
        if (alias) await cache.delete(`feed_id:${alias}`, false);
        await cache.delete("tags_list", false);
    } catch { /* 缓存清理失败靠 TTL 收敛，不回滚已执行写 */ }
}
async function clearCommentsCache(feedId: number) {
    try { await PublicCache().delete(`comments_feed:${feedId}`, false); } catch { /* 同上 */ }
}
async function clearFriendsCache() {
    try { await PublicCache().delete("friends_list", false); } catch { /* 同上 */ }
}
const friendSnapshot = (f: any) => ({
    ...f, createdAt: iso(f.createdAt), updatedAt: iso(f.updatedAt),
});

// ---- 标签绑定（与 services/tag.bindTagToPost 同语义：整表替换、
// getOrCreate、限 20；此处本地实现避免 ai-actions -> tag -> feed -> ai
// 服务循环依赖）----
async function bindTags(db: any, feedId: number, tags: string[]) {
    await db.delete(feedHashtags).where(eq(feedHashtags.feedId, feedId));
    const ids: number[] = [];
    for (const name of tags.slice(0, LIMITS.tags)) {
        const exist = await db.query.hashtags.findFirst({ where: eq(hashtags.name, name) });
        const id = exist?.id ?? (await db.insert(hashtags).values({ name })
            .returning({ id: hashtags.id }))[0].id;
        if (!ids.includes(id)) ids.push(id);
    }
    if (ids.length) await db.insert(feedHashtags)
        .values(ids.map((hashtagId) => ({ feedId, hashtagId })));
}
async function tagsOfFeed(db: any, feedId: number): Promise<string[]> {
    const rows = await db.select({ name: hashtags.name }).from(feedHashtags)
        .innerJoin(hashtags, eq(feedHashtags.hashtagId, hashtags.id))
        .where(eq(feedHashtags.feedId, feedId));
    return rows.map((r: any) => r.name);
}

// ---- 文件引用同步：正文 URL 为事实源，只增补缺失关联、清陈旧关联；
// 不建/不改/不删 files 行（与 syncFeedFileReferences 的 R2 回填不同，
// B期契约明确不删文件）。正文引用但 files 无记录的路径报 missing。----
export async function desiredFileRefs(db: any, content: string) {
    const paths = filterFileReferences(extractFileReferences(content || ""), normalizePath);
    const rows = paths.length
        ? await db.select({ id: files.id, path: files.path }).from(files)
            .where(inArray(files.path, paths))
        : [];
    const byPath = new Map(rows.map((r: any) => [normalizePath(r.path), r.id]));
    return {
        paths,
        fileIds: paths.map((p) => byPath.get(p)).filter((v: any) => typeof v === "number") as number[],
        missing: paths.filter((p) => !byPath.has(p)),
        pathOf: new Map<number, string>(rows.map((r: any) => [r.id, r.path] as [number, string])),
    };
}
async function currentFileRefs(db: any, feedId: number) {
    return db.select({
        fileId: feedFiles.fileId, relationType: feedFiles.relationType,
        displayOrder: feedFiles.displayOrder,
    }).from(feedFiles).where(eq(feedFiles.feedId, feedId));
}
async function syncFileRefs(db: any, feedId: number, content: string) {
    const desired = await desiredFileRefs(db, content);
    const current = await currentFileRefs(db, feedId);
    const currentIds = current.map((r: any) => r.fileId);
    const stale = currentIds.filter((id: number) => !desired.fileIds.includes(id));
    const missingAssoc = desired.fileIds.filter((id) => !currentIds.includes(id));
    for (const fileId of stale) await db.delete(feedFiles)
        .where(and(eq(feedFiles.feedId, feedId), eq(feedFiles.fileId, fileId)));
    let order = current.length;
    for (const fileId of missingAssoc) await db.insert(feedFiles)
        .values({ feedId, fileId, relationType: "embed", displayOrder: order++ });
    return { added: missingAssoc, removed: stale, missingFiles: desired.missing };
}
async function restoreFileRefs(db: any, feedId: number, refs: any[]) {
    await db.delete(feedFiles).where(eq(feedFiles.feedId, feedId));
    for (const ref of refs ?? []) {
        const file = await db.query.files.findFirst({ where: eq(files.id, ref.fileId) });
        if (!file) continue; // 文件已被删则跳过该关联，不复活文件
        await db.insert(feedFiles).values({
            feedId, fileId: ref.fileId,
            relationType: ref.relationType || "embed",
            displayOrder: ref.displayOrder ?? 0,
        });
    }
}

// ---- 快照 ----
async function feedSnapshot(db: any, feed: any, withComments = false) {
    const [tags, fileRefs] = await Promise.all([
        tagsOfFeed(db, feed.id), currentFileRefs(db, feed.id),
    ]);
    const snapshot: any = {
        feed: {
            ...feed,
            createdAt: iso(feed.createdAt), updatedAt: iso(feed.updatedAt),
        },
        contentHash: await contentHash(feed.content),
        tags, fileRefs,
    };
    if (withComments) {
        const rows = await db.select().from(comments).where(eq(comments.feedId, feed.id));
        snapshot.comments = rows.map((c: any) => ({
            ...c, createdAt: iso(c.createdAt), updatedAt: iso(c.updatedAt),
        }));
    }
    return snapshot;
}
const commentSnapshot = (c: any) => ({
    ...c, createdAt: iso(c.createdAt), updatedAt: iso(c.updatedAt),
});

// ---- propose：校验 + 快照 + 落卡，绝不动业务数据 ----
export async function proposeAction(
    kind: ActionKind, args: Record<string, unknown>, ctx: Ctx = {},
): Promise<ProposeResult> {
    const db = getDB();
    const a = args && typeof args === "object" ? args : {};
    const err = (error: string): ProposeResult => ({ ok: false, error });
    let title = "", summary = "", payload: any = null, snapshot: any = null;
    let danger: ActionDanger = dangerFor(kind);
    const feedById = async (v: unknown): Promise<{ feed: any } | { error: string }> => {
        const id = validActionId(v);
        if (!id) return { error: "id 必须是正整数（须来自工具查询结果，不得编造）" } as const;
        const feed = await db.query.feeds.findFirst({ where: eq(feeds.id, id) });
        if (!feed) return { error: `文章 ${id} 不存在` } as const;
        return { feed } as const;
    };

    switch (kind) {
        case "create_draft": {
            const t = clampText(a.title, LIMITS.title);
            const rawContent = typeof a.content === "string" ? a.content : "";
            const content = stripOuterMarkdownFence(rawContent).slice(0, LIMITS.content);
            if (!t) return err("title 不能为空");
            if (!content) return err("content 不能为空");
            const tags = a.tags === undefined ? [] : normalizeTags(a.tags);
            if (!tags) return err("tags 必须是字符串数组");
            const alias = a.alias === undefined ? "" : normalizeAlias(a.alias);
            if (alias === null) return err("alias 不合法（禁空白/斜杠/纯数字，≤100 字）");
            if (alias) {
                const dup = await db.query.feeds.findFirst({ where: eq(feeds.alias, alias) });
                if (dup) return err(`别名「${alias}」已被文章 ${dup.id} 占用`);
            }
            const cover = a.cover === undefined ? "" : validCover(a.cover);
            if (cover === null) return err("cover 不合法（须 http/https 或站内 / 路径）");
            const top = a.top === undefined ? 0 : bool01(a.top);
            if (top === null) return err("top 必须是布尔值");
            payload = {
                title: t, content, summary: clampText(a.summary, LIMITS.summary), tags,
                alias, cover, top,
                ...(rawContent.trim().length > LIMITS.content ? { truncated: true } : {}),
            };
            title = `新建草稿《${t}》`;
            summary = `正文 ${content.length} 字${tags.length ? `，标签：${tags.join("、")}` : ""}${alias ? `，别名：${alias}` : ""}${top ? "，置顶" : ""}。确认后才创建为草稿，不发布。`;
            break;
        }
        case "update_draft":
        case "update_article": {
            const r = await feedById(a.id);
            if ("error" in r) return err(r.error);
            const published = r.feed.draft !== 1;
            danger = dangerFor(kind, { published });
            const has = (k: string) => Object.prototype.hasOwnProperty.call(a, k);
            const fields = ["title", "content", "summary", "tags", "alias", "top", "cover", "listed"];
            if (!fields.some(has))
                return err(`至少给出 ${fields.join("/")} 之一`);
            payload = { id: r.feed.id, published };
            const changes: string[] = [];
            if (has("title")) {
                payload.title = clampText(a.title, LIMITS.title);
                if (!payload.title) return err("title 不能为空");
                changes.push(`标题→《${payload.title}》`);
            }
            if (has("content")) {
                const raw = typeof a.content === "string" ? a.content : "";
                payload.content = stripOuterMarkdownFence(raw).slice(0, LIMITS.content);
                if (!payload.content) return err("content 不能为空");
                if (raw.trim().length > LIMITS.content) payload.truncated = true;
                changes.push(`正文 ${r.feed.content.length}→${payload.content.length} 字`);
            }
            if (has("summary")) {
                payload.summary = clampText(a.summary, LIMITS.summary);
                changes.push(payload.summary ? "更新摘要" : "清空摘要（回落正文节选）");
            }
            if (has("tags")) {
                payload.tags = normalizeTags(a.tags);
                if (!payload.tags) return err("tags 必须是字符串数组");
                changes.push(`标签→${payload.tags.join("、") || "（无）"}`);
            }
            if (has("alias")) {
                payload.alias = normalizeAlias(a.alias);
                if (payload.alias === null) return err("alias 不合法（禁空白/斜杠/纯数字，≤100 字；空串=清除）");
                if (payload.alias && payload.alias !== r.feed.alias) {
                    const dup = await db.query.feeds.findFirst({ where: eq(feeds.alias, payload.alias) });
                    if (dup && dup.id !== r.feed.id) return err(`别名「${payload.alias}」已被文章 ${dup.id} 占用`);
                }
                changes.push(payload.alias ? `别名→${payload.alias}` : "清除别名");
            }
            if (has("top")) {
                payload.top = bool01(a.top);
                if (payload.top === null) return err("top 必须是布尔值");
                changes.push(payload.top ? "置顶" : "取消置顶");
            }
            if (has("cover")) {
                payload.cover = validCover(a.cover);
                if (payload.cover === null) return err("cover 不合法（须 http/https 或站内 / 路径；空串=清除回落首图）");
                changes.push(payload.cover ? "更换封面" : "清除封面（回落正文首图）");
            }
            if (has("listed")) {
                if (!published) return err("草稿不能改 listed（发布时自动列出；已发布才可在列出/未列出间切换）");
                payload.listed = bool01(a.listed);
                if (payload.listed === null) return err("listed 必须是布尔值");
                changes.push(payload.listed ? "列出（首页可见）" : "未列出（仅直链可见）");
            }
            snapshot = await feedSnapshot(db, r.feed);
            payload.before = {
                title: r.feed.title, summary: r.feed.summary,
                tags: snapshot.tags, contentChars: r.feed.content.length,
                alias: r.feed.alias, top: r.feed.top, cover: r.feed.cover,
                listed: r.feed.listed, draft: r.feed.draft,
            };
            const stateLabel = r.feed.draft === 1 ? "草稿" : r.feed.listed ? "已发布" : "未列出";
            title = `修改${stateLabel}文章《${r.feed.title || r.feed.id}》`;
            summary = `${changes.join("；")}。${published
                ? "该文章对外可见，确认后立即生效（高危，需额外确认；执行后可撤销恢复）。"
                : "确认后才写入草稿。"}`;
            break;
        }
        case "publish_article":
        case "unpublish_article":
        case "delete_draft": {
            const r = await feedById(a.id);
            if ("error" in r) return err(r.error);
            if (kind === "publish_article" && r.feed.draft !== 1)
                return err(`文章 ${r.feed.id} 已是发布状态`);
            if (kind === "unpublish_article" && r.feed.draft !== 0)
                return err(`文章 ${r.feed.id} 是草稿，无需下线`);
            if (kind === "delete_draft" && r.feed.draft !== 1)
                return err(`文章 ${r.feed.id} 已发布，不能按删草稿处理（先下线再删）`);
            snapshot = await feedSnapshot(db, r.feed, kind === "delete_draft");
            payload = { id: r.feed.id, title: r.feed.title };
            const label = { publish_article: "发布文章", unpublish_article: "下线文章（转回草稿）", delete_draft: "删除草稿" }[kind];
            title = `${label}《${r.feed.title || r.feed.id}》`;
            summary = kind === "publish_article"
                ? "确认后文章对外可见（高危，需额外确认）。"
                : kind === "delete_draft"
                    ? `确认后删除草稿及其标签/文件关联${snapshot.comments?.length ? `与 ${snapshot.comments.length} 条评论` : ""}（高危，需额外确认；执行后可撤销恢复）。`
                    : "确认后文章转回草稿，访客不可见。";
            break;
        }
        case "set_tags": {
            const r = await feedById(a.id);
            if ("error" in r) return err(r.error);
            const tags = normalizeTags(a.tags);
            if (!tags) return err("tags 必须是字符串数组（空数组=清空标签）");
            const before = await tagsOfFeed(db, r.feed.id);
            if (sameSet(before, tags)) return err("标签与现状相同，无需生成卡片");
            snapshot = { feedId: r.feed.id, tags: before };
            payload = { id: r.feed.id, title: r.feed.title, tags, before };
            title = `设置《${r.feed.title || r.feed.id}》标签`;
            summary = `${before.join("、") || "（无）"} → ${tags.join("、") || "（无）"}。确认后才绑定。`;
            break;
        }
        case "delete_tag": {
            const id = validActionId(a.id);
            const name = clampText(a.name, LIMITS.tag);
            const tag = id
                ? await db.query.hashtags.findFirst({ where: eq(hashtags.id, id) })
                : name
                    ? await db.query.hashtags.findFirst({ where: eq(hashtags.name, name) })
                    : null;
            if (!tag) return err("标签不存在（id/name 须来自 list_tags 结果，不得编造）");
            const refs = await db.select({ feedId: feedHashtags.feedId })
                .from(feedHashtags).where(eq(feedHashtags.hashtagId, tag.id));
            const feedIds = refs.map((r: any) => r.feedId);
            danger = dangerFor(kind, { tagRefs: feedIds.length });
            snapshot = {
                tag: { id: tag.id, name: tag.name, description: tag.description },
                feedIds,
            };
            payload = { id: tag.id, name: tag.name, referencedBy: feedIds.length };
            title = `删除标签「${tag.name}」`;
            summary = feedIds.length
                ? `该标签被 ${feedIds.length} 篇文章引用，确认后一并解除绑定（高危，需额外确认；可撤销恢复）。`
                : "该标签无文章引用，确认后删除。";
            break;
        }
        case "publish_comment_draft":
        case "discard_comment_draft": {
            const id = validActionId(a.id);
            if (!id) return err("id 必须是正整数（须来自 list_comments 结果）");
            const row = await db.query.comments.findFirst({ where: eq(comments.id, id) });
            if (!row || row.source !== "ai" || row.status !== "pending")
                return err(`评论草稿 ${id} 不存在或不在待审状态`);
            snapshot = { comment: commentSnapshot(row) };
            payload = { id: row.id, feedId: row.feedId, content: row.content };
            if (kind === "publish_comment_draft" && a.content !== undefined) {
                payload.content = clampText(a.content, LIMITS.comment);
                if (!payload.content) return err("content 不能为空");
                payload.edited = payload.content !== row.content;
            }
            title = kind === "publish_comment_draft" ? "发布 AI 评论草稿" : "丢弃 AI 评论草稿";
            summary = `「${row.content.slice(0, 80)}」${kind === "publish_comment_draft"
                ? "确认后对外可见（高危，需额外确认）。" : "确认后删除该草稿（高危，需额外确认；可撤销恢复）。"}`;
            break;
        }
        case "reply_comment": {
            const commentId = validActionId(a.commentId ?? a.id);
            if (!commentId) return err("commentId 必须是正整数（须来自 list_comments 结果）");
            const content = cleanCommentReply(clampText(a.content, LIMITS.comment));
            if (!content) return err("回复内容不能为空（链接会被清洗）");
            const parent = await db.query.comments.findFirst({ where: eq(comments.id, commentId) });
            if (!parent || parent.status !== "published") return err(`评论 ${commentId} 不存在或未发布`);
            const feed = await db.query.feeds.findFirst({ where: eq(feeds.id, parent.feedId) });
            if (!feed || feed.draft !== 0) return err("所属文章不存在或为草稿，不能回复");
            snapshot = { commentId, feedId: parent.feedId, parentNickname: parent.nickname };
            payload = { commentId, feedId: parent.feedId, content, parentContent: parent.content.slice(0, 200) };
            title = `回复评论（${parent.nickname || "访客"}）`;
            summary = `以 AI 助手身份回复：「${content.slice(0, 80)}」。确认后才发布。`;
            break;
        }
        case "rename_tag": {
            const id = validActionId(a.id);
            const name = clampText(a.name, LIMITS.tag);
            const tag = id
                ? await db.query.hashtags.findFirst({ where: eq(hashtags.id, id) })
                : name
                    ? await db.query.hashtags.findFirst({ where: eq(hashtags.name, name) })
                    : null;
            if (!tag) return err("标签不存在（id/name 须来自 list_tags 结果，不得编造）");
            const has = (k: string) => Object.prototype.hasOwnProperty.call(a, k);
            if (!has("newName") && !has("description"))
                return err("至少给出 newName/description 之一");
            payload = { id: tag.id, name: tag.name };
            const changes: string[] = [];
            if (has("newName")) {
                payload.newName = clampText(a.newName, LIMITS.tag).replace(/^#+/, "").trim();
                if (!payload.newName) return err("newName 不能为空");
                if (payload.newName !== tag.name) {
                    const dup = await db.query.hashtags.findFirst({ where: eq(hashtags.name, payload.newName) });
                    if (dup) return err(`标签「${payload.newName}」已存在（id ${dup.id}），改名会冲突；如需合并请逐篇 set_tags 后删旧标签`);
                }
                changes.push(`「${tag.name}」→「${payload.newName}」`);
            }
            if (has("description")) {
                payload.description = clampText(a.description, 200);
                changes.push(payload.description ? "更新描述" : "清空描述");
            }
            snapshot = { tag: { id: tag.id, name: tag.name, description: tag.description } };
            title = `修改标签「${tag.name}」`;
            summary = `${changes.join("；")}。确认后才执行（文章绑定不变）。`;
            break;
        }
        case "delete_comment": {
            const id = validActionId(a.id);
            if (!id) return err("id 必须是正整数（须来自 list_comments 结果）");
            const row = await db.query.comments.findFirst({ where: eq(comments.id, id) });
            if (!row) return err(`评论 ${id} 不存在`);
            if (row.status === "pending")
                return err("待审 AI 草稿请用 propose_discard_comment_draft 丢弃");
            const children = await db.select({ id: comments.id }).from(comments)
                .where(eq(comments.parentId, id));
            snapshot = { comment: commentSnapshot(row), childIds: children.map((c: any) => c.id) };
            payload = {
                id: row.id, feedId: row.feedId, nickname: row.nickname,
                content: row.content.slice(0, 200), childCount: children.length,
            };
            title = `删除评论（${row.nickname || "访客"}）`;
            summary = `「${row.content.slice(0, 80)}」${children.length ? `，其 ${children.length} 条回复将提升为根评论` : ""}。确认后删除（高危，需额外确认；可撤销恢复）。`;
            break;
        }
        case "create_friend":
        case "update_friend": {
            const has = (k: string) => Object.prototype.hasOwnProperty.call(a, k);
            let exist: any = null;
            if (kind === "update_friend") {
                const id = validActionId(a.id);
                if (!id) return err("id 必须是正整数（须来自 list_friends 结果）");
                exist = await db.query.friends.findFirst({ where: eq(friends.id, id) });
                if (!exist) return err(`友链 ${id} 不存在`);
                if (!["name", "desc", "avatar", "url", "accepted"].some(has))
                    return err("至少给出 name/desc/avatar/url/accepted 之一");
            }
            payload = kind === "update_friend" ? { id: exist.id } : {};
            const changes: string[] = [];
            const textField = (k: string, max: number, required: boolean) => {
                if (kind === "create_friend" && !has(k)) return required ? `${k} 不能为空` : null;
                if (!has(k)) return null;
                const v = clampText(a[k], max);
                if (required && !v) return `${k} 不能为空`;
                payload[k] = v;
                changes.push(`${k}→${v.slice(0, 60) || "（空）"}`);
                return null;
            };
            for (const [k, max, req] of [
                ["name", LIMITS.friendName, true], ["desc", LIMITS.friendDesc, kind === "create_friend"],
                ["avatar", LIMITS.friendUrl, true], ["url", LIMITS.friendUrl, true],
            ] as const) {
                const e = textField(k, max, req);
                if (e) return err(e);
            }
            if (kind === "create_friend" && (payload.avatar.length > 100 || payload.url.length > 100))
                return err("新建友链 avatar/url ≤100 字（与友链申请接口同限）");
            for (const k of ["url", "avatar"] as const) {
                if (payload[k] !== undefined && !isHttpUrl(payload[k]))
                    return err(`${k} 必须是 http/https URL`);
            }
            if (has("accepted") || kind === "create_friend") {
                const accepted = a.accepted === undefined ? 1 : bool01(a.accepted);
                if (accepted === null) return err("accepted 必须是布尔值");
                payload.accepted = accepted;
                changes.push(accepted ? "已通过（前台可见）" : "未通过（前台隐藏）");
            }
            if (exist) {
                snapshot = { friend: friendSnapshot(exist) };
                payload.before = {
                    name: exist.name, desc: exist.desc, avatar: exist.avatar,
                    url: exist.url, accepted: exist.accepted,
                };
                title = `修改友链「${exist.name}」`;
                summary = `${changes.join("；")}。确认后才执行。`;
            } else {
                title = `新建友链「${payload.name}」`;
                summary = `${payload.url}，${payload.accepted ? "已通过前台可见" : "未通过前台隐藏"}。确认后才创建（排到末尾）。`;
            }
            break;
        }
        case "delete_friend": {
            const id = validActionId(a.id);
            if (!id) return err("id 必须是正整数（须来自 list_friends 结果）");
            const exist = await db.query.friends.findFirst({ where: eq(friends.id, id) });
            if (!exist) return err(`友链 ${id} 不存在`);
            snapshot = { friend: friendSnapshot(exist) };
            payload = { id: exist.id, name: exist.name, url: exist.url };
            title = `删除友链「${exist.name}」`;
            summary = `${exist.url}。确认后删除（高危，需额外确认；可撤销恢复）。`;
            break;
        }
        case "reorder_friends": {
            if (!Array.isArray(a.ids) || !a.ids.length || a.ids.length > 500)
                return err("ids 必须是 1–500 个友链 id 的数组（目标顺序，来自 list_friends）");
            const ids = a.ids.map((v: unknown) => validActionId(v));
            if (ids.some((v: number | null) => !v)) return err("ids 必须全部是正整数");
            if (new Set(ids).size !== ids.length) return err("ids 不能重复");
            const rows = await db.select().from(friends).where(inArray(friends.id, ids as number[]));
            if (rows.length !== ids.length) return err("ids 含不存在的友链（不得编造）");
            const byId = new Map(rows.map((r: any) => [r.id, r]));
            snapshot = { sorts: (ids as number[]).map((id) => ({ id, sort: byId.get(id).sort })) };
            payload = { ids, names: (ids as number[]).map((id) => byId.get(id).name) };
            title = "调整友链顺序";
            summary = `新顺序：${payload.names.join(" → ")}。确认后才执行（未列出的友链顺序不变）。`;
            break;
        }
        case "sync_file_refs": {
            const r = await feedById(a.id ?? a.feedId);
            if ("error" in r) return err(r.error);
            const desired = await desiredFileRefs(db, r.feed.content);
            const current = await currentFileRefs(db, r.feed.id);
            const currentIds = current.map((x: any) => x.fileId);
            const addIds = desired.fileIds.filter((id) => !currentIds.includes(id));
            const removeIds = currentIds.filter((id: number) => !desired.fileIds.includes(id));
            if (!addIds.length && !removeIds.length)
                return err("文件引用已与正文一致，无需同步");
            const fileRows = removeIds.length
                ? await db.select({ id: files.id, path: files.path }).from(files)
                    .where(inArray(files.id, removeIds))
                : [];
            const pathOf = new Map<number, string>([...desired.pathOf, ...fileRows.map((f: any) => [f.id, f.path] as [number, string])]);
            snapshot = {
                feedId: r.feed.id, contentHash: await contentHash(r.feed.content),
                fileRefs: current,
            };
            payload = {
                id: r.feed.id, title: r.feed.title,
                add: addIds.map((id) => pathOf.get(id) ?? `#${id}`),
                remove: removeIds.map((id: number) => pathOf.get(id) ?? `#${id}`),
                missingFiles: desired.missing,
            };
            title = `同步《${r.feed.title || r.feed.id}》文件引用`;
            summary = `增补 ${addIds.length} 条缺失关联、清除 ${removeIds.length} 条陈旧关联，不删任何文件。确认后才执行。`;
            break;
        }
        case "update_settings": {
            // C1+C2：白名单注册表唯一入口。键枚举外一律拒（L3 明示理由），
            // 值强校验、no-op 拦截、单卡 ≤5 键、URL 来源规则；diff 卡
            // 写人话标签+旧→新+影响，主人确认才落库（execute 重读复核）。
            if (!Array.isArray(a.changes) || !a.changes.length)
                return err("changes 必须是 [{key, value}] 数组（key 只能取 get_settings_schema 注册表内的键）");
            if (a.changes.length > MAX_SETTING_CHANGES)
                return err(`一次最多改 ${MAX_SETTING_CHANGES} 个设置，请拆分提议`);
            const seen = new Set<string>();
            const defs: { def: SettingDef; value: unknown }[] = [];
            for (const raw of a.changes) {
                if (!raw || typeof raw !== "object" || typeof raw.key !== "string")
                    return err("changes 每项必须是 {key, value}");
                const key = raw.key.trim();
                if (seen.has(key)) return err(`键 ${key} 重复提议`);
                seen.add(key);
                const def = settingDef(key);
                if (!def) return err(forbiddenSettingReason(key)
                    ?? `键 ${key} 不在白名单注册表内（先用 get_settings_schema 看菜单，不得编造键名）`);
                if (!Object.prototype.hasOwnProperty.call(raw, "value"))
                    return err(`${key} 缺 value`);
                const v = validateSettingValue(def, raw.value);
                if (!v.ok) return err(v.error);
                defs.push({ def, value: v.value });
            }
            const rawByScope = new Map<SettingScope, Record<string, unknown>>();
            for (const scope of new Set(defs.map((d) => d.def.scope)))
                rawByScope.set(scope, await readRawConfig(db, scope));
            const changes: any[] = [];
            for (const { def, value } of defs) {
                const before = effectiveSettingValue(def, rawByScope.get(def.scope)!);
                // 公告：结构化数组拼装为落库 JSON 字符串再比对/落卡
                const after = def.type === "announcements"
                    ? assembleAnnouncements(value as any, before.stored, ctx.now ?? Date.now())
                    : value;
                const annCore = (v: unknown) => {
                    try {
                        const arr = typeof v === "string" ? JSON.parse(v || "[]") : v;
                        return Array.isArray(arr)
                            ? arr.map((x: any) => [x?.title, x?.content, x?.priority ?? "normal"]) : null;
                    } catch { return null; }
                };
                if (sameSettingValue(before.effective, after)
                    || (def.type === "announcements"
                        && sameSettingValue(annCore(before.effective), annCore(after))))
                    return err(`${def.key}（${def.label}）提议值与现值相同（${formatSettingValue(def, before.effective)}），无需生成卡片`);
                // URL 来源规则：非空新 URL 须主人原话给过、文件管理已有
                // （站内路径或其公开 URL）、或等于现值；模型自创一律拒。
                if (def.type === "url" && after) {
                    const url = after as string;
                    const inUserText = (ctx.userTexts ?? []).some((t) => t.includes(url));
                    let inFiles = false;
                    if (!inUserText) {
                        let pathname = "";
                        try { pathname = decodeURIComponent(new URL(url).pathname); } catch { /* 已校验 http */ }
                        const env: any = (() => { try { return getEnv(); } catch { return {}; } })();
                        const host = String(env.S3_ACCESS_HOST || env.S3_ENDPOINT || "").replace(/\/+$/, "");
                        const candidates = [pathname, pathname.replace(/^\//, "")].filter(Boolean);
                        if (candidates.length) {
                            const rows = await db.select({ path: files.path }).from(files)
                                .where(inArray(files.path, candidates.flatMap((p) => [p, `/${p.replace(/^\//, "")}`])));
                            inFiles = rows.some((r: any) =>
                                url === r.path || url === `${host}${r.path.startsWith("/") ? r.path : `/${r.path}`}`
                                || (host && url.startsWith(`${host}/`) && pathname === r.path));
                        }
                    }
                    if (!inUserText && !inFiles)
                        return err(`${def.key}（${def.label}）的 URL 不是主人对话里给的、也不在文件管理中，拒绝建卡（防模型编造/盗链地址）。请主人把地址发到对话里，或先用 list_files 找到文件管理已有文件再提议其公开 URL`);
                }
                changes.push({
                    key: def.key, label: def.label, scope: def.scope,
                    type: def.type, danger: def.danger, effect: def.effect,
                    before: { exists: before.exists, value: before.exists ? before.stored : null },
                    beforeEffective: before.effective, after,
                });
            }
            danger = dangerFor(kind, { settingsHigh: changes.some((c) => c.danger === "high") });
            payload = { changes };
            snapshot = { changes: changes.map((c) => ({
                key: c.key, scope: c.scope, before: c.before, after: c.after,
            })) };
            title = `修改站点设置（${changes.length} 项）`;
            summary = changes.map((c) => {
                const def = settingDef(c.key)!;
                return `${c.label}：${formatSettingValue(def, c.beforeEffective)} → ${formatSettingValue(def, c.after)}（${c.effect}）`;
            }).join("；") + `。确认后才落库${danger === "high" ? "（含功能/外链项，高危需额外确认）" : ""}，执行后可撤销；各镜像最长约 10 分钟内生效。`;
            break;
        }
    }

    const now = ctx.now ?? Date.now();
    const inserted = await db.insert(aiPendingActions).values({
        conversationId: ctx.conversationId ?? null,
        kind, title, summary, danger, status: "pending",
        payload: JSON.stringify(payload),
        snapshot: snapshot ? JSON.stringify(snapshot) : null,
        createdAt: new Date(now), expiresAt: new Date(now + ACTION_TTL_MS),
        updatedAt: new Date(now),
    }).returning();
    return { ok: true, action: shapeAction(inserted[0], now) };
}

export async function listActions(status?: string, limit = 50): Promise<ActionCard[]> {
    const db = getDB();
    await expireStaleActions();
    const rows = await db.select().from(aiPendingActions)
        .where(status ? eq(aiPendingActions.status, status) : undefined)
        .orderBy(desc(aiPendingActions.id))
        .limit(Math.min(100, Math.max(1, limit)));
    return rows.map((r: any) => shapeAction(r));
}
export async function expireStaleActions(now = Date.now()): Promise<void> {
    const db = getDB();
    const rows = await db.select({ id: aiPendingActions.id, expiresAt: aiPendingActions.expiresAt })
        .from(aiPendingActions).where(eq(aiPendingActions.status, "pending"));
    for (const row of rows) {
        if (new Date(row.expiresAt).getTime() <= now)
            await db.update(aiPendingActions)
                .set({ status: "expired", updatedAt: new Date(now) })
                .where(and(eq(aiPendingActions.id, row.id), eq(aiPendingActions.status, "pending")));
    }
}

// ---- 执行（confirm 内调用）：先 stale 复核，再按既有语义写库 ----
class StaleError extends Error {}
const stale = (msg: string) => { throw new StaleError(`目标已变化（stale）：${msg}，请重新生成卡片`); };

async function executeAction(db: any, row: any, uid: number): Promise<any> {
    const payload = parseJson(row.payload) ?? {};
    const snapshot = parseJson(row.snapshot);
    const kind = row.kind as ActionKind;
    const getFeed = async (id: number) => db.query.feeds.findFirst({ where: eq(feeds.id, id) });

    switch (kind) {
        case "create_draft": {
            const precomputed = computeSummaryCover(payload.content, payload.summary);
            const resolvedCover = resolveCover({
                cover: payload.cover || undefined, coverSource: "manual",
                precomputedCover: precomputed.cover,
            });
            if (payload.alias) {
                const dup = await db.query.feeds.findFirst({ where: eq(feeds.alias, payload.alias) });
                if (dup) stale(`别名「${payload.alias}」已被文章 ${dup.id} 占用`);
            }
            const now = new Date();
            const inserted = await db.insert(feeds).values({
                title: payload.title, content: payload.content,
                summary: precomputed.summary,
                summarySource: payload.summary ? "ai" : "excerpt",
                contentHash: await contentHash(payload.content),
                aiSummaryStatus: payload.summary ? "done" : "idle",
                cover: resolvedCover.cover, coverSource: resolvedCover.coverSource,
                uid, alias: payload.alias || null, top: payload.top ?? 0,
                listed: 0, draft: 1,
                createdAt: now, updatedAt: now,
            }).returning({ id: feeds.id });
            const feedId = inserted[0].id;
            if (payload.tags?.length) await bindTags(db, feedId, payload.tags);
            const refs = await syncFileRefs(db, feedId, payload.content);
            await clearFeedCache(feedId);
            return { feedId, status: "draft", fileRefs: refs };
        }
        case "update_draft":
        case "update_article": {
            const feed = await getFeed(payload.id);
            if (!feed) stale("文章已不存在");
            // 状态须与 propose 时一致：草稿卡不能在发布后偷偷改已发布，
            // 已发布卡也不能在下线后按高危口径执行（重新 propose 定级）
            if (feed.draft !== snapshot.feed.draft || feed.listed !== snapshot.feed.listed)
                stale("文章发布状态已变化");
            if ((await contentHash(feed.content)) !== snapshot.contentHash
                || feed.title !== snapshot.feed.title
                || (feed.summary || "") !== (snapshot.feed.summary || "")
                || (feed.alias || "") !== (snapshot.feed.alias || "")
                || feed.top !== snapshot.feed.top
                || (feed.cover || "") !== (snapshot.feed.cover || "")
                || !sameSet(await tagsOfFeed(db, feed.id), snapshot.tags))
                stale("文章已被修改");
            if (payload.alias) {
                const dup = await db.query.feeds.findFirst({ where: eq(feeds.alias, payload.alias) });
                if (dup && dup.id !== feed.id) stale(`别名「${payload.alias}」已被文章 ${dup.id} 占用`);
            }
            const content = payload.content ?? feed.content;
            const summaryInput = payload.summary !== undefined ? payload.summary : feed.summary;
            const precomputed = computeSummaryCover(content, summaryInput);
            const resolvedSource = payload.summary === undefined ? feed.summarySource
                : !payload.summary ? "excerpt" : "ai";
            const resolvedCover = resolveCover({
                cover: payload.cover, coverSource: "manual",
                existingCover: feed.cover, existingSource: feed.coverSource,
                precomputedCover: precomputed.cover,
            });
            const newHash = await contentHash(content);
            await db.update(feeds).set({
                title: payload.title ?? feed.title, content,
                summary: precomputed.summary, summarySource: resolvedSource,
                contentHash: newHash,
                aiSummaryStatus: resolvedSource === "ai" ? "done"
                    : newHash !== snapshot.contentHash && resolvedSource !== "manual" ? "idle"
                    : feed.aiSummaryStatus,
                cover: resolvedCover.cover, coverSource: resolvedCover.coverSource,
                alias: payload.alias !== undefined ? (payload.alias || null) : feed.alias,
                top: payload.top !== undefined ? payload.top : feed.top,
                listed: payload.listed !== undefined ? payload.listed : feed.listed,
                updatedAt: new Date(),
            }).where(eq(feeds.id, feed.id));
            if (payload.tags) await bindTags(db, feed.id, payload.tags);
            if (payload.content !== undefined) await syncFileRefs(db, feed.id, content);
            await clearFeedCache(feed.id, feed.alias);
            if (payload.alias !== undefined && payload.alias !== feed.alias)
                await clearFeedCache(feed.id, payload.alias || null);
            return {
                feedId: feed.id,
                status: feed.draft === 1 ? "draft"
                    : (payload.listed ?? feed.listed) ? "published" : "unlisted",
                contentChanged: newHash !== snapshot.contentHash,
            };
        }
        case "publish_article":
        case "unpublish_article": {
            const feed = await getFeed(payload.id);
            if (!feed) stale("文章已不存在");
            if (kind === "publish_article") {
                if (feed.draft !== 1) stale("文章已发布");
                if ((await contentHash(feed.content)) !== snapshot.contentHash)
                    stale("正文已被修改，发布内容与卡片不一致");
                await db.update(feeds).set({ draft: 0, listed: 1, updatedAt: new Date() })
                    .where(eq(feeds.id, feed.id));
            } else {
                if (feed.draft !== snapshot.feed.draft || feed.listed !== snapshot.feed.listed)
                    stale("文章发布状态已变化");
                await db.update(feeds).set({ draft: 1, updatedAt: new Date() })
                    .where(eq(feeds.id, feed.id));
            }
            await clearFeedCache(feed.id, feed.alias);
            return { feedId: feed.id, status: kind === "publish_article" ? "published" : "draft" };
        }
        case "delete_draft": {
            const feed = await getFeed(payload.id);
            if (!feed) stale("草稿已不存在");
            if (feed.draft !== 1) stale("文章已发布，不能删除");
            if ((await contentHash(feed.content)) !== snapshot.contentHash
                || feed.title !== snapshot.feed.title)
                stale("草稿已被修改");
            await db.delete(feeds).where(eq(feeds.id, feed.id));
            await clearFeedCache(feed.id, feed.alias);
            await clearCommentsCache(feed.id);
            return { feedId: feed.id, deleted: true };
        }
        case "set_tags": {
            const feed = await getFeed(payload.id);
            if (!feed) stale("文章已不存在");
            if (!sameSet(await tagsOfFeed(db, feed.id), snapshot.tags))
                stale("文章标签已被修改");
            await bindTags(db, feed.id, payload.tags);
            await clearFeedCache(feed.id, feed.alias);
            return { feedId: feed.id, tags: payload.tags };
        }
        case "delete_tag": {
            const tag = await db.query.hashtags.findFirst({ where: eq(hashtags.id, payload.id) });
            if (!tag) stale("标签已不存在");
            const refs = await db.select({ feedId: feedHashtags.feedId })
                .from(feedHashtags).where(eq(feedHashtags.hashtagId, tag.id));
            if (!sameSet(refs.map((r: any) => r.feedId), snapshot.feedIds))
                stale("标签引用文章已变化");
            await db.delete(feedHashtags).where(eq(feedHashtags.hashtagId, tag.id));
            await db.delete(hashtags).where(eq(hashtags.id, tag.id));
            try {
                const cache = PublicCache();
                await cache.deletePrefix("feeds_");
                await cache.delete("tags_list", false);
            } catch { /* TTL 收敛 */ }
            return { tagId: tag.id, name: tag.name, unbound: snapshot.feedIds.length };
        }
        case "publish_comment_draft":
        case "discard_comment_draft": {
            const row2 = await db.query.comments.findFirst({ where: eq(comments.id, payload.id) });
            if (!row2 || row2.source !== "ai" || row2.status !== "pending")
                stale("评论草稿已不在待审状态");
            if (row2.content !== snapshot.comment.content) stale("评论草稿已被修改");
            if (kind === "publish_comment_draft") {
                await db.update(comments)
                    .set({ content: payload.content, status: "published", updatedAt: new Date() })
                    .where(eq(comments.id, row2.id));
            } else {
                await db.delete(comments).where(eq(comments.id, row2.id));
            }
            await clearCommentsCache(row2.feedId);
            return { commentId: row2.id, feedId: row2.feedId, status: kind === "publish_comment_draft" ? "published" : "discarded" };
        }
        case "reply_comment": {
            const parent = await db.query.comments.findFirst({ where: eq(comments.id, payload.commentId) });
            if (!parent || parent.status !== "published") stale("被回复评论已不存在或未发布");
            const feed = await getFeed(parent.feedId);
            if (!feed || feed.draft !== 0) stale("所属文章已下线或不存在");
            const inserted = await db.insert(comments).values({
                feedId: parent.feedId, userId: uid, parentId: parent.id,
                nickname: "AI 助手", content: payload.content,
                status: "published", source: "ai",
            }).returning({ id: comments.id });
            await clearCommentsCache(parent.feedId);
            return { commentId: inserted[0].id, feedId: parent.feedId, parentId: parent.id };
        }
        case "rename_tag": {
            const tag = await db.query.hashtags.findFirst({ where: eq(hashtags.id, payload.id) });
            if (!tag) stale("标签已不存在");
            if (tag.name !== snapshot.tag.name
                || (tag.description || "") !== (snapshot.tag.description || ""))
                stale("标签已被修改");
            if (payload.newName && payload.newName !== tag.name) {
                const dup = await db.query.hashtags.findFirst({ where: eq(hashtags.name, payload.newName) });
                if (dup) stale(`标签「${payload.newName}」已存在`);
            }
            await db.update(hashtags).set({
                name: payload.newName ?? tag.name,
                description: payload.description !== undefined
                    ? (payload.description || null) : tag.description,
                updatedAt: new Date(),
            }).where(eq(hashtags.id, tag.id));
            try {
                const cache = PublicCache();
                await cache.deletePrefix("feeds_");
                await cache.delete("tags_list", false);
            } catch { /* TTL 收敛 */ }
            return { tagId: tag.id, name: payload.newName ?? tag.name };
        }
        case "delete_comment": {
            const row2 = await db.query.comments.findFirst({ where: eq(comments.id, payload.id) });
            if (!row2) stale("评论已不存在");
            if (row2.status !== snapshot.comment.status
                || row2.content !== snapshot.comment.content)
                stale("评论已被修改");
            // 回复提升为根评论（与 FK ON DELETE SET NULL 同语义，显式写
            // 保证无 FK 约束的环境也一致；undo 按 childIds 恢复父级）
            for (const childId of snapshot.childIds ?? [])
                await db.update(comments).set({ parentId: null })
                    .where(eq(comments.id, childId));
            await db.delete(comments).where(eq(comments.id, row2.id));
            await clearCommentsCache(row2.feedId);
            return { commentId: row2.id, feedId: row2.feedId, deleted: true };
        }
        case "create_friend": {
            const maxRow = await db.select({ m: sql<number>`COALESCE(MAX(${friends.sort}), 0)` }).from(friends);
            const inserted = await db.insert(friends).values({
                name: payload.name, desc: payload.desc, avatar: payload.avatar,
                url: payload.url, uid, accepted: payload.accepted ?? 1,
                sort: (maxRow[0]?.m ?? 0) + 10,
            }).returning({ id: friends.id });
            await clearFriendsCache();
            return { friendId: inserted[0].id, name: payload.name };
        }
        case "update_friend": {
            const exist = await db.query.friends.findFirst({ where: eq(friends.id, payload.id) });
            if (!exist) stale("友链已不存在");
            const b = snapshot.friend;
            if (exist.name !== b.name || (exist.desc || "") !== (b.desc || "")
                || exist.avatar !== b.avatar || exist.url !== b.url
                || exist.accepted !== b.accepted)
                stale("友链已被修改");
            await db.update(friends).set({
                name: payload.name ?? exist.name,
                desc: payload.desc !== undefined ? payload.desc : exist.desc,
                avatar: payload.avatar ?? exist.avatar,
                url: payload.url ?? exist.url,
                accepted: payload.accepted !== undefined ? payload.accepted : exist.accepted,
                updatedAt: new Date(),
            }).where(eq(friends.id, exist.id));
            await clearFriendsCache();
            return { friendId: exist.id, name: payload.name ?? exist.name };
        }
        case "delete_friend": {
            const exist = await db.query.friends.findFirst({ where: eq(friends.id, payload.id) });
            if (!exist) stale("友链已不存在");
            if (exist.name !== snapshot.friend.name || exist.url !== snapshot.friend.url)
                stale("友链已被修改");
            await db.delete(friends).where(eq(friends.id, exist.id));
            await clearFriendsCache();
            return { friendId: exist.id, deleted: true };
        }
        case "reorder_friends": {
            const rows = await db.select().from(friends)
                .where(inArray(friends.id, payload.ids));
            if (rows.length !== payload.ids.length) stale("友链已被删除");
            const byId = new Map<number, any>(rows.map((r: any) => [r.id, r]));
            for (const item of snapshot.sorts)
                if (byId.get(item.id)?.sort !== item.sort) stale("友链顺序已被修改");
            for (let i = 0; i < payload.ids.length; i++)
                await db.update(friends).set({ sort: (i + 1) * 10, updatedAt: new Date() })
                    .where(eq(friends.id, payload.ids[i]));
            await clearFriendsCache();
            return { ids: payload.ids };
        }
        case "sync_file_refs": {
            const feed = await getFeed(payload.id);
            if (!feed) stale("文章已不存在");
            if ((await contentHash(feed.content)) !== snapshot.contentHash)
                stale("正文已被修改");
            const current = await currentFileRefs(db, feed.id);
            if (!sameSet(current.map((r: any) => r.fileId), snapshot.fileRefs.map((r: any) => r.fileId)))
                stale("文件关联已被修改");
            const refs = await syncFileRefs(db, feed.id, feed.content);
            await clearFeedCache(feed.id, feed.alias);
            return { feedId: feed.id, ...refs };
        }
        case "update_settings": {
            // 强制重读最新整包逐键复核快照（主人可能已在设置页手改），
            // 任一 stale 整卡失效不执行；只合并白名单键写回、回读校验。
            // 边缘缓存 bump 由 _worker 对 confirm/undo 路径统一做。
            const byScope = new Map<SettingScope, Record<string, unknown>>();
            for (const c of payload.changes) {
                if (!byScope.has(c.scope)) byScope.set(c.scope, await readRawConfig(db, c.scope));
                const raw = byScope.get(c.scope)!;
                const def = settingDef(c.key);
                if (!def) stale(`键 ${c.key} 已不在白名单注册表`);
                const cur = effectiveSettingValue(def!, raw);
                if (cur.exists !== c.before.exists
                    || (cur.exists && !sameSettingValue(cur.stored, c.before.value)))
                    stale(`设置 ${c.key} 已被修改（现值 ${formatSettingValue(def!, cur.effective)}）`);
            }
            for (const c of payload.changes) byScope.get(c.scope)![c.key] = c.after;
            for (const [scope, data] of byScope) await writeRawConfig(db, scope, data);
            for (const c of payload.changes) {
                const back = await readRawConfig(db, c.scope);
                if (!sameSettingValue(back[c.key], c.after))
                    throw new Error(`设置 ${c.key} 写后回读不一致`);
            }
            return {
                changed: payload.changes.map((c: any) => c.key),
                message: `已修改 ${payload.changes.length} 项设置（${payload.changes.map((c: any) => c.label).join("、")}），各镜像最长约 10 分钟内生效；设置页若开着请刷新再改，免旧页面覆盖。`,
            };
        }
    }
    throw new Error(`未知 action kind: ${kind}`);
}

// ---- undo（仅 executed）：按 snapshot 恢复；新建撤销=删草稿，
// 已发布/内容已改需 confirmDanger；回复撤销=删已发布回复需 confirmDanger ----
async function undoNeedsDanger(db: any, row: any): Promise<string | null> {
    const payload = parseJson(row.payload) ?? {};
    const result = parseJson(row.result) ?? {};
    if (row.kind === "create_draft" && result.feedId) {
        const feed = await db.query.feeds.findFirst({ where: eq(feeds.id, result.feedId) });
        if (feed && feed.draft === 0) return "该草稿已发布，撤销将删除已发布文章，需 confirmDanger";
        if (feed && (await contentHash(feed.content)) !== (await contentHash(payload.content || "")))
            return "该草稿内容已被修改，撤销将删除修改后内容，需 confirmDanger";
    }
    if (row.kind === "update_draft" || row.kind === "update_article") {
        const feed = await db.query.feeds.findFirst({ where: eq(feeds.id, payload.id) });
        if (feed && feed.draft === 0) return "该文章已发布，撤销将改动已发布内容，需 confirmDanger";
    }
    if (row.kind === "create_friend" && result.friendId) {
        const friend = await db.query.friends.findFirst({ where: eq(friends.id, result.friendId) });
        if (friend && friend.accepted) return "该友链已通过且前台可见，撤销将删除它，需 confirmDanger";
    }
    if (row.kind === "reply_comment") return "撤销将删除已发布的 AI 回复，需 confirmDanger";
    if (row.kind === "update_settings") {
        // 执行后主人又手改过任一键：撤销会覆盖手改值，须二次确认明示
        for (const c of payload.changes ?? []) {
            const raw = await readRawConfig(db, c.scope);
            if (!sameSettingValue(raw[c.key] ?? null, c.after ?? null))
                return `设置 ${c.key} 在执行后已被修改，撤销将覆盖现值恢复到改前，需 confirmDanger`;
        }
    }
    return null;
}

async function undoActionExec(db: any, row: any): Promise<any> {
    const payload = parseJson(row.payload) ?? {};
    const snapshot = parseJson(row.snapshot);
    const result = parseJson(row.result) ?? {};
    const getFeed = async (id: number) => db.query.feeds.findFirst({ where: eq(feeds.id, id) });

    switch (row.kind as ActionKind) {
        case "create_draft": {
            const feed = result.feedId ? await getFeed(result.feedId) : null;
            if (feed) {
                await db.delete(feeds).where(eq(feeds.id, feed.id));
                await clearFeedCache(feed.id, feed.alias);
                await clearCommentsCache(feed.id);
            }
            return { feedId: result.feedId ?? null, deleted: !!feed };
        }
        case "update_draft":
        case "update_article": {
            const feed = await getFeed(payload.id);
            if (!feed) throw new Error("文章已不存在，无法撤销");
            const s = snapshot.feed;
            await db.update(feeds).set({
                title: s.title, content: s.content, summary: s.summary,
                summarySource: s.summarySource, contentHash: s.contentHash,
                aiSummaryStatus: s.aiSummaryStatus, cover: s.cover,
                coverSource: s.coverSource, alias: s.alias, top: s.top,
                listed: s.listed, updatedAt: new Date(),
            }).where(eq(feeds.id, feed.id));
            await bindTags(db, feed.id, snapshot.tags);
            await restoreFileRefs(db, feed.id, snapshot.fileRefs);
            await clearFeedCache(feed.id, feed.alias);
            return { feedId: feed.id, restored: true };
        }
        case "publish_article":
        case "unpublish_article": {
            const feed = await getFeed(payload.id);
            if (!feed) throw new Error("文章已不存在，无法撤销");
            await db.update(feeds).set({
                draft: snapshot.feed.draft, listed: snapshot.feed.listed,
                updatedAt: new Date(),
            }).where(eq(feeds.id, feed.id));
            await clearFeedCache(feed.id, feed.alias);
            return { feedId: feed.id, draft: snapshot.feed.draft, listed: snapshot.feed.listed };
        }
        case "delete_draft": {
            const s = snapshot.feed;
            if (await getFeed(s.id)) throw new Error(`文章 id ${s.id} 已被占用，无法恢复`);
            await db.insert(feeds).values({
                id: s.id, alias: s.alias, title: s.title, summary: s.summary,
                summarySource: s.summarySource, contentHash: s.contentHash,
                aiSummaryStatus: s.aiSummaryStatus, cover: s.cover,
                coverSource: s.coverSource, content: s.content,
                listed: s.listed, draft: s.draft, top: s.top, uid: s.uid,
                createdAt: new Date(s.createdAt), updatedAt: new Date(),
            });
            await bindTags(db, s.id, snapshot.tags);
            await restoreFileRefs(db, s.id, snapshot.fileRefs);
            for (const c of snapshot.comments ?? []) {
                const exist = await db.query.comments.findFirst({ where: eq(comments.id, c.id) });
                if (exist) continue;
                await db.insert(comments).values({
                    id: c.id, feedId: s.id, userId: c.userId,
                    parentId: c.parentId, nickname: c.nickname,
                    status: c.status, source: c.source, content: c.content,
                    createdAt: new Date(c.createdAt), updatedAt: new Date(c.updatedAt),
                });
            }
            await clearFeedCache(s.id, s.alias);
            await clearCommentsCache(s.id);
            return { feedId: s.id, restored: true };
        }
        case "set_tags": {
            const feed = await getFeed(payload.id);
            if (!feed) throw new Error("文章已不存在，无法撤销");
            await bindTags(db, feed.id, snapshot.tags);
            await clearFeedCache(feed.id, feed.alias);
            return { feedId: feed.id, tags: snapshot.tags };
        }
        case "delete_tag": {
            const s = snapshot.tag;
            let tag = await db.query.hashtags.findFirst({ where: eq(hashtags.id, s.id) });
            if (!tag) {
                const byName = await db.query.hashtags.findFirst({ where: eq(hashtags.name, s.name) });
                tag = byName ?? (await db.insert(hashtags)
                    .values({ id: s.id, name: s.name, description: s.description })
                    .returning())[0];
            }
            let rebound = 0;
            for (const feedId of snapshot.feedIds) {
                if (!(await getFeed(feedId))) continue;
                const exist = await db.select().from(feedHashtags).where(and(
                    eq(feedHashtags.feedId, feedId), eq(feedHashtags.hashtagId, tag.id)));
                if (!exist.length) {
                    await db.insert(feedHashtags).values({ feedId, hashtagId: tag.id });
                    rebound++;
                }
            }
            try {
                const cache = PublicCache();
                await cache.deletePrefix("feeds_");
                await cache.delete("tags_list", false);
            } catch { /* TTL 收敛 */ }
            return { tagId: tag.id, name: tag.name, rebound };
        }
        case "publish_comment_draft": {
            const c = snapshot.comment;
            const row2 = await db.query.comments.findFirst({ where: eq(comments.id, c.id) });
            if (!row2) throw new Error("评论已不存在，无法撤销");
            await db.update(comments)
                .set({ content: c.content, status: "pending", updatedAt: new Date() })
                .where(eq(comments.id, c.id));
            await clearCommentsCache(c.feedId);
            return { commentId: c.id, status: "pending" };
        }
        case "discard_comment_draft": {
            const c = snapshot.comment;
            const exist = await db.query.comments.findFirst({ where: eq(comments.id, c.id) });
            if (!exist) {
                if (!(await getFeed(c.feedId))) throw new Error("所属文章已不存在，无法恢复评论草稿");
                const parent = c.parentId
                    ? await db.query.comments.findFirst({ where: eq(comments.id, c.parentId) }) : null;
                await db.insert(comments).values({
                    id: c.id, feedId: c.feedId, userId: c.userId,
                    parentId: parent ? c.parentId : null, nickname: c.nickname,
                    status: "pending", source: c.source, content: c.content,
                    createdAt: new Date(c.createdAt), updatedAt: new Date(),
                });
            }
            await clearCommentsCache(c.feedId);
            return { commentId: c.id, status: "pending" };
        }
        case "reply_comment": {
            const row2 = result.commentId
                ? await db.query.comments.findFirst({ where: eq(comments.id, result.commentId) }) : null;
            if (row2) {
                await db.delete(comments).where(eq(comments.id, row2.id));
                await clearCommentsCache(row2.feedId);
            }
            return { commentId: result.commentId ?? null, deleted: !!row2 };
        }
        case "rename_tag": {
            const s = snapshot.tag;
            const tag = await db.query.hashtags.findFirst({ where: eq(hashtags.id, s.id) });
            if (!tag) throw new Error("标签已不存在，无法撤销");
            if (tag.name !== s.name) {
                const dup = await db.query.hashtags.findFirst({ where: eq(hashtags.name, s.name) });
                if (dup) throw new Error(`标签「${s.name}」已被占用，无法恢复原名`);
            }
            await db.update(hashtags).set({
                name: s.name, description: s.description, updatedAt: new Date(),
            }).where(eq(hashtags.id, s.id));
            try {
                const cache = PublicCache();
                await cache.deletePrefix("feeds_");
                await cache.delete("tags_list", false);
            } catch { /* TTL 收敛 */ }
            return { tagId: s.id, name: s.name, restored: true };
        }
        case "delete_comment": {
            const c = snapshot.comment;
            const exist = await db.query.comments.findFirst({ where: eq(comments.id, c.id) });
            if (!exist) {
                if (!(await getFeed(c.feedId))) throw new Error("所属文章已不存在，无法恢复评论");
                const parent = c.parentId
                    ? await db.query.comments.findFirst({ where: eq(comments.id, c.parentId) }) : null;
                await db.insert(comments).values({
                    id: c.id, feedId: c.feedId, userId: c.userId,
                    parentId: parent ? c.parentId : null, nickname: c.nickname,
                    status: c.status, source: c.source, content: c.content,
                    createdAt: new Date(c.createdAt), updatedAt: new Date(),
                });
                for (const childId of snapshot.childIds ?? [])
                    await db.update(comments).set({ parentId: c.id })
                        .where(eq(comments.id, childId));
            }
            await clearCommentsCache(c.feedId);
            return { commentId: c.id, restored: true };
        }
        case "create_friend": {
            const friend = result.friendId
                ? await db.query.friends.findFirst({ where: eq(friends.id, result.friendId) }) : null;
            if (friend) {
                await db.delete(friends).where(eq(friends.id, friend.id));
                await clearFriendsCache();
            }
            return { friendId: result.friendId ?? null, deleted: !!friend };
        }
        case "update_friend": {
            const s = snapshot.friend;
            const friend = await db.query.friends.findFirst({ where: eq(friends.id, s.id) });
            if (!friend) throw new Error("友链已不存在，无法撤销");
            await db.update(friends).set({
                name: s.name, desc: s.desc, avatar: s.avatar, url: s.url,
                accepted: s.accepted, updatedAt: new Date(),
            }).where(eq(friends.id, s.id));
            await clearFriendsCache();
            return { friendId: s.id, restored: true };
        }
        case "delete_friend": {
            const s = snapshot.friend;
            const exist = await db.query.friends.findFirst({ where: eq(friends.id, s.id) });
            if (!exist) {
                await db.insert(friends).values({
                    id: s.id, name: s.name, desc: s.desc, avatar: s.avatar,
                    url: s.url, uid: s.uid, accepted: s.accepted,
                    health: s.health, sort: s.sort,
                    createdAt: new Date(s.createdAt), updatedAt: new Date(),
                });
            }
            await clearFriendsCache();
            return { friendId: s.id, restored: true };
        }
        case "reorder_friends": {
            for (const item of snapshot.sorts)
                await db.update(friends).set({ sort: item.sort, updatedAt: new Date() })
                    .where(eq(friends.id, item.id));
            await clearFriendsCache();
            return { restored: true };
        }
        case "sync_file_refs": {
            const feed = await getFeed(payload.id);
            if (!feed) throw new Error("文章已不存在，无法撤销");
            await restoreFileRefs(db, feed.id, snapshot.fileRefs);
            await clearFeedCache(feed.id, feed.alias);
            return { feedId: feed.id, restored: true };
        }
        case "update_settings": {
            // 按快照恢复改前状态：原本不存在的键删除（回落默认值），
            // 原本存在恢复原值（含空串）；只动卡内键，不整包回滚。
            const byScope = new Map<SettingScope, Record<string, unknown>>();
            for (const c of snapshot.changes ?? []) {
                if (!byScope.has(c.scope)) byScope.set(c.scope, await readRawConfig(db, c.scope));
                const raw = byScope.get(c.scope)!;
                if (c.before.exists) raw[c.key] = c.before.value;
                else delete raw[c.key];
            }
            for (const [scope, data] of byScope) await writeRawConfig(db, scope, data);
            return {
                restored: (snapshot.changes ?? []).map((c: any) => c.key),
                message: "设置已恢复到修改前，各镜像最长约 10 分钟内生效。",
            };
        }
    }
    throw new Error(`未知 action kind: ${row.kind}`);
}

// ---- confirm / reject / undo 入口（服务层调用，admin 校验在服务层）----
async function getActionRow(db: any, id: number) {
    return db.query.aiPendingActions.findFirst({ where: eq(aiPendingActions.id, id) });
}
const feedIdOf = (row: any, result?: any) => {
    const payload = parseJson(row.payload) ?? {};
    return result?.feedId ?? payload.id ?? payload.feedId ?? undefined;
};

export async function confirmAction(
    id: number, opts: { confirmDanger?: boolean; uid?: number; now?: number } = {},
): Promise<ActionResult> {
    const db = getDB();
    const now = opts.now ?? Date.now();
    const row = await getActionRow(db, id);
    if (!row) return { ok: false, statusCode: 404, error: "待确认卡不存在" };
    if (row.status === "pending" && new Date(row.expiresAt).getTime() <= now) {
        await db.update(aiPendingActions)
            .set({ status: "expired", updatedAt: new Date(now) })
            .where(and(eq(aiPendingActions.id, id), eq(aiPendingActions.status, "pending")));
        const fresh = await getActionRow(db, id);
        return { ok: false, statusCode: 410, kind: row.kind, feedId: feedIdOf(row), action: shapeAction(fresh, now), error: "卡片已过期（24h），请重新生成" };
    }
    if (row.status !== "pending")
        return { ok: false, statusCode: 409, kind: row.kind, feedId: feedIdOf(row), action: shapeAction(row, now), error: `卡片状态为 ${row.status}，仅 pending 可确认` };
    if (row.danger === "high" && !opts.confirmDanger)
        return { ok: false, statusCode: 400, kind: row.kind, feedId: feedIdOf(row), action: shapeAction(row, now), error: "高危操作需带 confirmDanger=true 二次确认" };
    // 条件更新抢占：并发/重复 confirm 只有一个能进入 executing
    const claimed = await db.update(aiPendingActions)
        .set({ status: "executing", updatedAt: new Date(now) })
        .where(and(eq(aiPendingActions.id, id), eq(aiPendingActions.status, "pending")))
        .returning({ id: aiPendingActions.id });
    if (!claimed.length) {
        const fresh = await getActionRow(db, id);
        return { ok: false, statusCode: 409, kind: row.kind, action: fresh ? shapeAction(fresh, now) : undefined, error: "卡片已被处理，不能重复执行" };
    }
    try {
        const result = await executeAction(db, row, opts.uid ?? 1);
        await db.update(aiPendingActions).set({
            status: "executed", result: JSON.stringify(result), error: null,
            executedAt: new Date(), updatedAt: new Date(),
        }).where(eq(aiPendingActions.id, id));
        const fresh = await getActionRow(db, id);
        return { ok: true, statusCode: 200, kind: row.kind, feedId: feedIdOf(row, result), action: shapeAction(fresh) };
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        await db.update(aiPendingActions).set({
            status: "failed", error: msg.slice(0, 500), updatedAt: new Date(),
        }).where(eq(aiPendingActions.id, id));
        const fresh = await getActionRow(db, id);
        return {
            ok: false, statusCode: error instanceof StaleError ? 409 : 500,
            kind: row.kind, feedId: feedIdOf(row),
            action: shapeAction(fresh), error: msg,
        };
    }
}

export async function rejectAction(id: number): Promise<ActionResult> {
    const db = getDB();
    const row = await getActionRow(db, id);
    if (!row) return { ok: false, statusCode: 404, error: "待确认卡不存在" };
    if (row.status === "pending" && new Date(row.expiresAt).getTime() <= Date.now()) {
        await expireStaleActions();
        const fresh = await getActionRow(db, id);
        return { ok: false, statusCode: 410, kind: row.kind, action: shapeAction(fresh), error: "卡片已过期" };
    }
    if (row.status !== "pending")
        return { ok: false, statusCode: 409, kind: row.kind, action: shapeAction(row), error: `卡片状态为 ${row.status}，仅 pending 可拒绝` };
    const claimed = await db.update(aiPendingActions)
        .set({ status: "rejected", updatedAt: new Date() })
        .where(and(eq(aiPendingActions.id, id), eq(aiPendingActions.status, "pending")))
        .returning({ id: aiPendingActions.id });
    if (!claimed.length)
        return { ok: false, statusCode: 409, kind: row.kind, error: "卡片已被处理" };
    const fresh = await getActionRow(db, id);
    return { ok: true, statusCode: 200, kind: row.kind, feedId: feedIdOf(row), action: shapeAction(fresh) };
}

export async function undoAction(
    id: number, opts: { confirmDanger?: boolean; uid?: number } = {},
): Promise<ActionResult> {
    const db = getDB();
    const row = await getActionRow(db, id);
    if (!row) return { ok: false, statusCode: 404, error: "待确认卡不存在" };
    if (row.status !== "executed")
        return { ok: false, statusCode: 409, kind: row.kind, action: shapeAction(row), error: `卡片状态为 ${row.status}，仅 executed 可撤销` };
    const dangerReason = await undoNeedsDanger(db, row);
    if (dangerReason && !opts.confirmDanger)
        // 卡片 danger 升级为 high 回传：前端据此进二次确认态，
        // 再次撤销时带 confirmDanger=true（新建已发布/回复撤销等场景）
        return {
            ok: false, statusCode: 400, kind: row.kind, feedId: feedIdOf(row),
            action: { ...shapeAction(row), danger: "high" as ActionDanger, undoRequiresConfirmDanger: true },
            error: dangerReason,
        };
    const claimed = await db.update(aiPendingActions)
        .set({ status: "undoing", updatedAt: new Date() })
        .where(and(eq(aiPendingActions.id, id), eq(aiPendingActions.status, "executed")))
        .returning({ id: aiPendingActions.id });
    if (!claimed.length)
        return { ok: false, statusCode: 409, kind: row.kind, error: "卡片已被处理，不能重复撤销" };
    try {
        const undoResult = await undoActionExec(db, row);
        const result = { ...(parseJson(row.result) ?? {}), undo: undoResult };
        await db.update(aiPendingActions).set({
            status: "undone", result: JSON.stringify(result), error: null,
            updatedAt: new Date(),
        }).where(eq(aiPendingActions.id, id));
        const fresh = await getActionRow(db, id);
        return { ok: true, statusCode: 200, kind: row.kind, feedId: feedIdOf(row, result), action: shapeAction(fresh) };
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        // 撤销失败回到 executed，可排查后重试（不吞掉已执行状态）
        await db.update(aiPendingActions).set({
            status: "executed", error: `撤销失败：${msg}`.slice(0, 500), updatedAt: new Date(),
        }).where(eq(aiPendingActions.id, id));
        const fresh = await getActionRow(db, id);
        return { ok: false, statusCode: 500, kind: row.kind, feedId: feedIdOf(row), action: shapeAction(fresh), error: msg };
    }
}
