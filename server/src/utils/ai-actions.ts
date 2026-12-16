// AI 助手 B期写操作待确认卡：模型只能用 propose_* 生成卡片（落
// ai_pending_actions，不动业务数据），管理员 confirm 后服务端才执行真实
// 写；reject 丢弃，executed 可 undo 按 snapshot 恢复。安全边界：
// - 参数强校验：id 必须是正整数且目标真实存在（防模型编造 id），
//   内容长度钳制，标签去重限量；update/delete 只允许草稿。
// - danger=high（发布/删除/删有引用标签）confirm 必须带 confirmDanger。
// - 仅 pending 可 confirm（条件更新 pending->executing 防重复执行），
//   卡片 24h 过期失效；执行前按 snapshot 复核目标状态/内容 hash，
//   已变化（stale）拒绝执行并标 failed，需重新 propose。
// - 执行复用既有语义：摘要/封面预计算（feed-precompute）、标签绑定、
//   文件引用同步（只增补缺失关联+清陈旧关联，永不删文件）、
//   文章/标签/评论缓存清理。审计由服务层记 ai_usage chat:action:<kind>。
import { and, desc, eq, inArray } from "drizzle-orm";
import {
    aiPendingActions, comments, feedFiles, feedHashtags, feeds, files, hashtags,
} from "../db/schema";
import { contentHash, cleanCommentReply } from "./ai";
import { PublicCache } from "./cache";
import { getDB } from "./di";
import { computeSummaryCover, resolveCover } from "./feed-precompute";
import { extractFileReferences, filterFileReferences } from "./file-references";
import { normalizePath } from "./s3";

export const ACTION_KINDS = [
    "create_draft", "update_draft", "publish_article", "unpublish_article",
    "delete_draft", "set_tags", "delete_tag", "publish_comment_draft",
    "discard_comment_draft", "reply_comment", "sync_file_refs",
] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];
export type ActionDanger = "normal" | "high";
export const ACTION_STATUSES = [
    "pending", "executing", "executed", "rejected", "expired", "failed", "undoing", "undone",
] as const;

export const PROPOSE_TOOL_TO_KIND: Record<string, ActionKind> = {
    propose_create_draft: "create_draft",
    propose_update_draft: "update_draft",
    propose_publish_article: "publish_article",
    propose_unpublish_article: "unpublish_article",
    propose_delete_draft: "delete_draft",
    propose_set_tags: "set_tags",
    propose_delete_tag: "delete_tag",
    propose_publish_comment_draft: "publish_comment_draft",
    propose_discard_comment_draft: "discard_comment_draft",
    propose_reply_comment: "reply_comment",
    propose_sync_file_refs: "sync_file_refs",
};
export const PROPOSE_TOOL_NAMES = Object.keys(PROPOSE_TOOL_TO_KIND);

export const ACTION_TTL_MS = 24 * 60 * 60 * 1000;
export const LIMITS = {
    title: 200, content: 50000, summary: 500, tag: 50, tags: 20,
    comment: 500, reply: 300,
} as const;

// danger 判定（纯函数）：发布/删除恒 high；删标签仅有文章引用时 high
// （无引用删空标签 normal）；其余 normal，卡片确认本身即闸门。
export function dangerFor(kind: ActionKind, opts: { tagRefs?: number } = {}): ActionDanger {
    if (kind === "publish_article" || kind === "publish_comment_draft"
        || kind === "delete_draft" || kind === "discard_comment_draft") return "high";
    if (kind === "delete_tag") return (opts.tagRefs ?? 0) > 0 ? "high" : "normal";
    return "normal";
}

export function clampText(v: unknown, max: number): string {
    return typeof v === "string" ? v.trim().slice(0, max) : "";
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

type Ctx = { conversationId?: number | null; uid?: number; now?: number };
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
            const content = rawContent.trim().slice(0, LIMITS.content);
            if (!t) return err("title 不能为空");
            if (!content) return err("content 不能为空");
            const tags = a.tags === undefined ? [] : normalizeTags(a.tags);
            if (!tags) return err("tags 必须是字符串数组");
            payload = {
                title: t, content, summary: clampText(a.summary, LIMITS.summary), tags,
                ...(rawContent.trim().length > LIMITS.content ? { truncated: true } : {}),
            };
            title = `新建草稿《${t}》`;
            summary = `正文 ${content.length} 字${tags.length ? `，标签：${tags.join("、")}` : ""}。确认后才创建为草稿，不发布。`;
            break;
        }
        case "update_draft": {
            const r = await feedById(a.id);
            if ("error" in r) return err(r.error);
            if (r.feed.draft !== 1) return err(`文章 ${r.feed.id} 已发布，只能修改草稿`);
            const has = (k: string) => Object.prototype.hasOwnProperty.call(a, k);
            if (!has("title") && !has("content") && !has("summary") && !has("tags"))
                return err("至少给出 title/content/summary/tags 之一");
            payload = { id: r.feed.id };
            const changes: string[] = [];
            if (has("title")) {
                payload.title = clampText(a.title, LIMITS.title);
                if (!payload.title) return err("title 不能为空");
                changes.push(`标题→《${payload.title}》`);
            }
            if (has("content")) {
                const raw = typeof a.content === "string" ? a.content : "";
                payload.content = raw.trim().slice(0, LIMITS.content);
                if (!payload.content) return err("content 不能为空");
                if (raw.trim().length > LIMITS.content) payload.truncated = true;
                changes.push(`正文→${payload.content.length} 字`);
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
            snapshot = await feedSnapshot(db, r.feed);
            payload.before = {
                title: r.feed.title, summary: r.feed.summary,
                tags: snapshot.tags, contentChars: r.feed.content.length,
            };
            title = `修改草稿《${r.feed.title || r.feed.id}》`;
            summary = `${changes.join("；")}。确认后才写入草稿。`;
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
            const resolvedCover = resolveCover({ precomputedCover: precomputed.cover });
            const now = new Date();
            const inserted = await db.insert(feeds).values({
                title: payload.title, content: payload.content,
                summary: precomputed.summary,
                summarySource: payload.summary ? "ai" : "excerpt",
                contentHash: await contentHash(payload.content),
                aiSummaryStatus: payload.summary ? "done" : "idle",
                cover: resolvedCover.cover, coverSource: resolvedCover.coverSource,
                uid, alias: null, listed: 0, draft: 1,
                createdAt: now, updatedAt: now,
            }).returning({ id: feeds.id });
            const feedId = inserted[0].id;
            if (payload.tags?.length) await bindTags(db, feedId, payload.tags);
            const refs = await syncFileRefs(db, feedId, payload.content);
            await clearFeedCache(feedId);
            return { feedId, status: "draft", fileRefs: refs };
        }
        case "update_draft": {
            const feed = await getFeed(payload.id);
            if (!feed) stale("草稿已不存在");
            if (feed.draft !== 1) stale("文章已发布，不再是草稿");
            if ((await contentHash(feed.content)) !== snapshot.contentHash
                || feed.title !== snapshot.feed.title
                || (feed.summary || "") !== (snapshot.feed.summary || "")
                || !sameSet(await tagsOfFeed(db, feed.id), snapshot.tags))
                stale("草稿已被修改");
            const content = payload.content ?? feed.content;
            const summaryInput = payload.summary !== undefined ? payload.summary : feed.summary;
            const precomputed = computeSummaryCover(content, summaryInput);
            const resolvedSource = payload.summary === undefined ? feed.summarySource
                : !payload.summary ? "excerpt" : "ai";
            const resolvedCover = resolveCover({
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
                updatedAt: new Date(),
            }).where(eq(feeds.id, feed.id));
            if (payload.tags) await bindTags(db, feed.id, payload.tags);
            if (payload.content !== undefined) await syncFileRefs(db, feed.id, content);
            await clearFeedCache(feed.id, feed.alias);
            return { feedId: feed.id, status: "draft" };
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
    if (row.kind === "update_draft") {
        const feed = await db.query.feeds.findFirst({ where: eq(feeds.id, payload.id) });
        if (feed && feed.draft === 0) return "该文章已发布，撤销将改动已发布内容，需 confirmDanger";
    }
    if (row.kind === "reply_comment") return "撤销将删除已发布的 AI 回复，需 confirmDanger";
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
        case "update_draft": {
            const feed = await getFeed(payload.id);
            if (!feed) throw new Error("文章已不存在，无法撤销");
            const s = snapshot.feed;
            await db.update(feeds).set({
                title: s.title, content: s.content, summary: s.summary,
                summarySource: s.summarySource, contentHash: s.contentHash,
                aiSummaryStatus: s.aiSummaryStatus, cover: s.cover,
                coverSource: s.coverSource, updatedAt: new Date(),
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
        case "sync_file_refs": {
            const feed = await getFeed(payload.id);
            if (!feed) throw new Error("文章已不存在，无法撤销");
            await restoreFileRefs(db, feed.id, snapshot.fileRefs);
            await clearFeedCache(feed.id, feed.alias);
            return { feedId: feed.id, restored: true };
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
