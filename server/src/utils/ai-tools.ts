// AI 助手只读工具层（A期）：模型只能提出调用，服务端按白名单注册表
// 校验参数后执行。全部只读——无写工具、无任意 SQL/URL、读不到密钥与
// AI 设置；文章/评论/文件名是不可信数据，结果摘要化回填（列表钳制、
// 正文节选），同时省 Neurons 与 D1 rows_read（走既有索引查询）。
import { and, desc, eq, inArray, like, or, sql } from "drizzle-orm";
import { comments, feedFiles, feedHashtags, feeds, files, friends, hashtags, visits } from "../db/schema";
import { getDB } from "./di";
import { markdownToPlainText } from "./markdown";
import { usageToday } from "./ai";

export const TOOL_RESULT_LIMIT = 6000; // 单工具结果回填上限（字符）
export const TOOL_LIST_LIMIT = 20;

export function clampLimit(v: unknown, def = 10): number {
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) ? Math.min(TOOL_LIST_LIMIT, Math.max(1, Math.floor(n))) : def;
}
export function validId(v: unknown): number | null {
    const n = typeof v === "number" ? v : Number(v);
    return Number.isInteger(n) && n > 0 ? n : null;
}
const str = (v: unknown, max = 100) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const likeEsc = (s: string) => `%${s.replace(/[%_\\]/g, "\\$&")}%`;
const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString().slice(0, 10) : null);

export function truncateToolResult(text: string): string {
    return text.length > TOOL_RESULT_LIMIT
        ? `${text.slice(0, TOOL_RESULT_LIMIT)}…（结果已截断，请缩小查询范围）`
        : text;
}

async function tagsForFeeds(ids: number[]): Promise<Map<number, string[]>> {
    const map = new Map<number, string[]>();
    if (!ids.length) return map;
    const rows = await getDB().select({ feedId: feedHashtags.feedId, name: hashtags.name })
        .from(feedHashtags).innerJoin(hashtags, eq(feedHashtags.hashtagId, hashtags.id))
        .where(inArray(feedHashtags.feedId, ids));
    for (const r of rows) map.set(r.feedId, [...(map.get(r.feedId) ?? []), r.name]);
    return map;
}

const articleCols = {
    id: feeds.id, title: feeds.title, summary: feeds.summary, alias: feeds.alias,
    draft: feeds.draft, listed: feeds.listed, top: feeds.top,
    createdAt: feeds.createdAt, updatedAt: feeds.updatedAt,
};
async function shapeArticles(rows: any[]) {
    const tags = await tagsForFeeds(rows.map((r) => r.id));
    return rows.map((r) => ({
        id: r.id, title: r.title, summary: (r.summary || "").slice(0, 200),
        status: r.draft ? "draft" : r.listed ? "published" : "unlisted",
        top: !!r.top, tags: tags.get(r.id) ?? [],
        createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt),
    }));
}

type ToolDef = {
    description: string;
    parameters: Record<string, unknown>;
    execute: (args: Record<string, unknown>) => Promise<unknown>;
};
const obj = (properties: Record<string, unknown>) => ({ type: "object", properties });

export const AI_TOOLS: Record<string, ToolDef> = {
    search_articles: {
        description: "按关键词/标签/状态检索文章（只读）。keyword 匹配标题/摘要/正文，status: all|published|draft|unlisted。",
        parameters: obj({
            keyword: { type: "string" }, tag: { type: "string" },
            status: { type: "string", enum: ["all", "published", "draft", "unlisted"] },
            limit: { type: "number" },
        }),
        async execute(args) {
            const db = getDB();
            const conds: any[] = [];
            const keyword = str(args.keyword, 50);
            if (keyword) conds.push(or(
                like(feeds.title, likeEsc(keyword)), like(feeds.summary, likeEsc(keyword)),
                like(feeds.content, likeEsc(keyword)),
            ));
            const status = str(args.status, 20) || "all";
            if (status === "published") conds.push(eq(feeds.draft, 0), eq(feeds.listed, 1));
            else if (status === "draft") conds.push(eq(feeds.draft, 1));
            else if (status === "unlisted") conds.push(eq(feeds.draft, 0), eq(feeds.listed, 0));
            else if (status !== "all") return { error: `未知 status: ${status}` };
            let rows = await db.select(articleCols).from(feeds)
                .where(conds.length ? and(...conds) : undefined)
                .orderBy(desc(feeds.updatedAt)).limit(clampLimit(args.limit));
            const tag = str(args.tag, 50);
            if (tag) {
                const shaped = await shapeArticles(rows);
                return { articles: shaped.filter((a) => a.tags.includes(tag)) };
            }
            return { articles: await shapeArticles(rows) };
        },
    },
    get_article: {
        description: "取单篇文章元信息+摘要；includeContent=true 时附正文纯文本节选（≤3000字）。",
        parameters: obj({ id: { type: "number" }, includeContent: { type: "boolean" } }),
        async execute(args) {
            const id = validId(args.id);
            if (!id) return { error: "id 必须是正整数" };
            const row = await getDB().query.feeds.findFirst({ where: eq(feeds.id, id) });
            if (!row) return { error: `文章 ${id} 不存在` };
            const [shaped] = await shapeArticles([row]);
            return {
                ...shaped, summarySource: row.summarySource, cover: row.cover || null,
                contentChars: row.content.length,
                ...(args.includeContent ? { contentExcerpt: markdownToPlainText(row.content, 3000) } : {}),
            };
        },
    },
    list_drafts: {
        description: "列出草稿文章（只读），按更新时间倒序。",
        parameters: obj({ limit: { type: "number" } }),
        async execute(args) {
            const rows = await getDB().select(articleCols).from(feeds)
                .where(eq(feeds.draft, 1)).orderBy(desc(feeds.updatedAt))
                .limit(clampLimit(args.limit));
            return { drafts: await shapeArticles(rows) };
        },
    },
    list_files: {
        description: "列文件（只读）：parentPath 目录、keyword 匹配名称/路径、unreferencedOnly 只看未被文章引用的。",
        parameters: obj({
            parentPath: { type: "string" }, keyword: { type: "string" },
            unreferencedOnly: { type: "boolean" }, limit: { type: "number" },
        }),
        async execute(args) {
            const db = getDB();
            const conds: any[] = [];
            const parentPath = str(args.parentPath, 200);
            if (parentPath) {
                if (parentPath.includes("..")) return { error: "parentPath 不合法" };
                conds.push(eq(files.parentPath, parentPath.startsWith("/") ? parentPath : `/${parentPath}`));
            }
            const keyword = str(args.keyword, 50);
            if (keyword) conds.push(or(like(files.name, likeEsc(keyword)), like(files.path, likeEsc(keyword))));
            const rows = await db.select().from(files)
                .where(conds.length ? and(...conds) : undefined)
                .orderBy(desc(files.modifiedAt)).limit(args.unreferencedOnly ? 100 : clampLimit(args.limit));
            const refs = rows.length ? await db.select({ fileId: feedFiles.fileId, n: sql<number>`COUNT(*)` })
                .from(feedFiles).where(inArray(feedFiles.fileId, rows.map((r) => r.id)))
                .groupBy(feedFiles.fileId) : [];
            const refMap = new Map(refs.map((r) => [r.fileId, Number(r.n)]));
            let out = rows.map((r) => ({
                id: r.id, name: r.name, path: r.path, size: r.size, mimeType: r.mimeType,
                isFolder: !!r.isFolder, parentPath: r.parentPath,
                references: refMap.get(r.id) ?? 0, modifiedAt: iso(r.modifiedAt),
            }));
            if (args.unreferencedOnly) out = out.filter((f) => !f.isFolder && f.references === 0);
            return { files: out.slice(0, clampLimit(args.limit)) };
        },
    },
    get_file_refs: {
        description: "查文件被哪些文章引用（只读），按 id 或 path。",
        parameters: obj({ id: { type: "number" }, path: { type: "string" } }),
        async execute(args) {
            const db = getDB();
            const id = validId(args.id);
            const path = str(args.path, 300);
            const file = id
                ? await db.query.files.findFirst({ where: eq(files.id, id) })
                : path ? await db.query.files.findFirst({ where: eq(files.path, path) }) : null;
            if (!file) return { error: "文件不存在（id/path 至少给一个且须真实存在）" };
            const rows = await db.select({ feedId: feeds.id, title: feeds.title })
                .from(feedFiles).innerJoin(feeds, eq(feedFiles.feedId, feeds.id))
                .where(eq(feedFiles.fileId, file.id)).limit(TOOL_LIST_LIMIT);
            return { file: { id: file.id, name: file.name, path: file.path }, referencedBy: rows };
        },
    },
    list_comments: {
        description: "列评论（只读）：status pending=待审AI草稿 published=已发布 all=全部，默认 pending。",
        parameters: obj({
            status: { type: "string", enum: ["pending", "published", "all"] },
            limit: { type: "number" },
        }),
        async execute(args) {
            const status = str(args.status, 20) || "pending";
            if (!["pending", "published", "all"].includes(status)) return { error: `未知 status: ${status}` };
            const rows = await getDB().select({
                id: comments.id, feedId: comments.feedId, feedTitle: feeds.title,
                nickname: comments.nickname, content: comments.content,
                status: comments.status, source: comments.source, createdAt: comments.createdAt,
            }).from(comments).innerJoin(feeds, eq(comments.feedId, feeds.id))
                .where(status === "all" ? undefined : eq(comments.status, status))
                .orderBy(desc(comments.id)).limit(clampLimit(args.limit));
            return {
                comments: rows.map((r) => ({
                    ...r, content: r.content.slice(0, 300), createdAt: iso(r.createdAt),
                })),
            };
        },
    },
    get_stats: {
        description: "博客统计（只读）：文章/草稿/评论/文件计数、PV/UV、今日 AI 用量。",
        parameters: obj({}),
        async execute() {
            const db = getDB();
            const count = async (table: any, where?: any) => Number(
                (await db.select({ n: sql<number>`COUNT(*)` }).from(table).where(where))[0]?.n ?? 0);
            const [articles, drafts, commentCount, pending, fileCount, visitAgg, ai] = await Promise.all([
                count(feeds, eq(feeds.draft, 0)), count(feeds, eq(feeds.draft, 1)),
                count(comments, eq(comments.status, "published")),
                count(comments, and(eq(comments.source, "ai"), eq(comments.status, "pending"))),
                count(files, eq(files.isFolder, 0)),
                db.select({
                    pv: sql<number>`COUNT(*)`,
                    uv: sql<number>`COUNT(DISTINCT ${visits.ip})`,
                }).from(visits),
                usageToday(),
            ]);
            return {
                articles, drafts, comments: commentCount, pendingAiDrafts: pending,
                files: fileCount,
                totalViews: Number(visitAgg[0]?.pv ?? 0),
                totalVisitors: Number(visitAgg[0]?.uv ?? 0),
                aiUsageToday: ai,
            };
        },
    },
    list_tags: {
        description: "列标签及文章数（只读）。",
        parameters: obj({ limit: { type: "number" } }),
        async execute(args) {
            const rows = await getDB().select({
                name: hashtags.name, articles: sql<number>`COUNT(${feedHashtags.feedId})`,
            }).from(hashtags).leftJoin(feedHashtags, eq(feedHashtags.hashtagId, hashtags.id))
                .groupBy(hashtags.id).limit(clampLimit(args.limit, 20));
            return { tags: rows.map((r) => ({ name: r.name, articles: Number(r.articles) })) };
        },
    },
    list_friends: {
        description: "列友链（只读）：名称/网址/是否已通过/健康状态。",
        parameters: obj({ limit: { type: "number" } }),
        async execute(args) {
            const rows = await getDB().select().from(friends)
                .orderBy(friends.sort, friends.id).limit(clampLimit(args.limit, 20));
            return {
                friends: rows.map((r) => ({
                    id: r.id, name: r.name, url: r.url,
                    accepted: !!r.accepted, health: r.health || null,
                })),
            };
        },
    },
};

export const AI_TOOL_NAMES = Object.keys(AI_TOOLS);
export const isReadOnlyTool = (name: string) => name in AI_TOOLS;

export function toolDefinitions() {
    return Object.entries(AI_TOOLS).map(([name, def]) => ({
        type: "function",
        function: { name, description: def.description, parameters: def.parameters },
    }));
}

// 执行单个工具：未知工具/参数错误返回 error 结果回填模型纠正，不抛错
// 中断整轮；结果 JSON 化并截断。审计由服务层记 ai_usage。
export async function executeAiTool(
    name: string, args: Record<string, unknown>,
): Promise<{ ok: boolean; result: string; summary: string }> {
    const def = AI_TOOLS[name];
    if (!def) return { ok: false, result: JSON.stringify({ error: `未知工具 ${name}，本期只有只读工具` }), summary: "未知工具" };
    try {
        const data = await def.execute(args && typeof args === "object" ? args : {});
        const result = truncateToolResult(JSON.stringify(data));
        const count = Array.isArray((data as any)?.articles) ? (data as any).articles.length
            : Array.isArray((data as any)?.files) ? (data as any).files.length
            : Array.isArray((data as any)?.comments) ? (data as any).comments.length
            : Array.isArray((data as any)?.drafts) ? (data as any).drafts.length
            : Array.isArray((data as any)?.tags) ? (data as any).tags.length
            : Array.isArray((data as any)?.friends) ? (data as any).friends.length : null;
        const summary = (data as any)?.error ? String((data as any).error)
            : count !== null ? `查到 ${count} 条` : "已查询";
        return { ok: !(data as any)?.error, result, summary };
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        return { ok: false, result: JSON.stringify({ error: msg.slice(0, 200) }), summary: msg.slice(0, 80) };
    }
}
