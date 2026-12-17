// AI 助手工具层（A期只读 + B期待确认写）：模型只能提出调用，服务端按
// 白名单注册表校验参数后执行。只读工具直接检索；写操作只有 propose_*
// 生成待确认卡（不动业务数据，管理员 confirm 才执行，见 ai-actions.ts），
// 无直接写/删除/发布工具、无任意 SQL/URL、读不到密钥与 AI 设置；
// 文章/评论/文件名是不可信数据，结果摘要化回填（列表钳制、正文节选），
// 同时省 Neurons 与 D1 rows_read（走既有索引查询）。
import { and, desc, eq, inArray, like, or, sql } from "drizzle-orm";
import { comments, feedFiles, feedHashtags, feeds, files, friends, hashtags, visits } from "../db/schema";
import { getSiteVisitStats } from "./visit-stats";
import { getDB } from "./di";
import { markdownToPlainText } from "./markdown";
import { usageToday } from "./ai";
import {
    effectiveSettingValue, formatSettingValue, readRawConfig,
    SETTING_KEYS, SETTINGS_REGISTRY, type SettingScope,
} from "./settings-registry";
import {
    PROPOSE_TOOL_NAMES, PROPOSE_TOOL_TO_KIND, proposeAction, type ActionCard,
} from "./ai-actions";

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
        alias: r.alias || null, top: !!r.top, tags: tags.get(r.id) ?? [],
        createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt),
    }));
}

export type ToolContext = {
    conversationId?: number | null; uid?: number;
    userTexts?: string[]; // 主人原话，设置 URL 来源规则核对用
};
type ToolDef = {
    description: string;
    parameters: Record<string, unknown>;
    execute: (args: Record<string, unknown>, ctx: ToolContext) => Promise<unknown>;
};
const obj = (properties: Record<string, unknown>, required: string[] = []) =>
    ({ type: "object", properties, ...(required.length ? { required } : {}) });

const READ_ONLY_TOOLS: Record<string, ToolDef> = {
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
            const tag = str(args.tag, 50);
            if (tag) conds.push(inArray(feeds.id,
                db.select({ feedId: feedHashtags.feedId }).from(feedHashtags)
                    .innerJoin(hashtags, eq(feedHashtags.hashtagId, hashtags.id))
                    .where(eq(hashtags.name, tag))));
            const rows = await db.select(articleCols).from(feeds)
                .where(conds.length ? and(...conds) : undefined)
                .orderBy(desc(feeds.updatedAt)).limit(clampLimit(args.limit));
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
                ...shaped, summarySource: row.summarySource,
                cover: row.cover || null, coverSource: row.coverSource,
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
        description: "列评论（只读）：status pending=待审AI草稿 published=已发布 all=全部，默认 pending；feedId 可限定文章。",
        parameters: obj({
            status: { type: "string", enum: ["pending", "published", "all"] },
            feedId: { type: "number" }, limit: { type: "number" },
        }),
        async execute(args) {
            const status = str(args.status, 20) || "pending";
            if (!["pending", "published", "all"].includes(status)) return { error: `未知 status: ${status}` };
            const feedId = args.feedId === undefined ? null : validId(args.feedId);
            if (args.feedId !== undefined && !feedId) return { error: "feedId 必须是正整数" };
            const conds: any[] = [];
            if (status !== "all") conds.push(eq(comments.status, status));
            if (feedId) conds.push(eq(comments.feedId, feedId));
            const rows = await getDB().select({
                id: comments.id, feedId: comments.feedId, feedTitle: feeds.title,
                nickname: comments.nickname, content: comments.content,
                status: comments.status, source: comments.source, createdAt: comments.createdAt,
            }).from(comments).innerJoin(feeds, eq(comments.feedId, feeds.id))
                .where(conds.length ? and(...conds) : undefined)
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
                // 结构批：PV/UV 读全站汇总单行，汇总缺失才回退 visits 聚合
                getSiteVisitStats(db).catch(() => null).then(async (site) => site
                    ? [{ pv: site.totalViews, uv: site.totalVisitors }]
                    : db.select({
                        pv: sql<number>`COUNT(*)`,
                        uv: sql<number>`COUNT(DISTINCT ${visits.ip})`,
                    }).from(visits)),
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
                id: hashtags.id, name: hashtags.name, articles: sql<number>`COUNT(${feedHashtags.feedId})`,
            }).from(hashtags).leftJoin(feedHashtags, eq(feedHashtags.hashtagId, hashtags.id))
                .groupBy(hashtags.id).limit(clampLimit(args.limit, 20));
            return { tags: rows.map((r) => ({ id: r.id, name: r.name, articles: Number(r.articles) })) };
        },
    },
    list_friends: {
        description: "列友链（只读）：名称/描述/网址/头像/排序/是否已通过/健康状态。",
        parameters: obj({ limit: { type: "number" } }),
        async execute(args) {
            const rows = await getDB().select().from(friends)
                .orderBy(friends.sort, friends.id).limit(clampLimit(args.limit, 20));
            return {
                friends: rows.map((r) => ({
                    id: r.id, name: r.name, desc: r.desc || "", url: r.url,
                    avatar: r.avatar, sort: r.sort,
                    accepted: !!r.accepted, health: r.health || null,
                })),
            };
        },
    },
    get_settings_schema: {
        description: "读设置白名单菜单（只读）：可改键的标签/类型/现值/确认等级；带 prefix（如 music.）时附影响说明/可选值/默认值。改设置前必须先读它（建议带 prefix）；菜单外键（footer/ai.*/webhook 等）永不开放。",
        parameters: obj({ prefix: { type: "string" } }),
        async execute(args) {
            const prefix = str(args.prefix, 50);
            const db = getDB();
            const rawByScope = new Map<SettingScope, Record<string, unknown>>();
            for (const scope of ["client", "server"] as const)
                rawByScope.set(scope, await readRawConfig(db, scope));
            const settings = SETTINGS_REGISTRY
                .filter((d) => !prefix || d.key.startsWith(prefix))
                .map((d) => {
                    const cur = effectiveSettingValue(d, rawByScope.get(d.scope)!);
                    return {
                        key: d.key, label: d.label, type: d.type,
                        danger: d.danger === "high" ? "L2" : "L1",
                        current: d.type === "announcements"
                            ? formatSettingValue(d, cur.effective) : cur.effective,
                        // 全量菜单带 effect 会超工具结果上限被截断成坏 JSON，
                        // 无 prefix 只给精简版，带 prefix 给全量说明
                        ...(prefix ? {
                            effect: d.effect,
                            ...(d.options ? { options: d.options } : {}),
                            default: d.type === "announcements" ? "[]" : d.defaultValue,
                        } : {}),
                    };
                });
            return { settings };
        },
    },
    get_site_config: {
        description: "读站点设置现值（只读，仅白名单注册表内键；prefix 按键前缀过滤）。不含 footer/ai.*/webhook/密钥；改设置用 propose_update_settings 生成待确认卡。",
        parameters: obj({ prefix: { type: "string" } }),
        async execute(args) {
            const prefix = str(args.prefix, 50);
            const db = getDB();
            const rawByScope = new Map<SettingScope, Record<string, unknown>>();
            for (const scope of ["client", "server"] as const)
                rawByScope.set(scope, await readRawConfig(db, scope));
            const entries = SETTINGS_REGISTRY
                .filter((d) => !prefix || d.key.startsWith(prefix))
                .map((d) => [d.key, effectiveSettingValue(d, rawByScope.get(d.scope)!).effective] as const);
            return { config: Object.fromEntries(entries) };
        },
    },
};

// B期写工具：全部 propose_*，只生成待确认卡不落业务库。描述里明示
// 未确认不执行，防模型向主人谎称已完成；id 必须来自只读工具结果。
const PROPOSE_DEFS: Record<string, { description: string; parameters: Record<string, unknown> }> = {
    propose_create_draft: {
        description: "提议新建草稿（只生成待确认卡，主人确认后才创建，不发布）。可带 alias/cover/top。",
        parameters: obj({ title: { type: "string" }, content: { type: "string" }, summary: { type: "string" }, tags: { type: "array", items: { type: "string" } }, alias: { type: "string" }, cover: { type: "string" }, top: { type: "boolean" } }, ["title", "content"]),
    },
    propose_update_article: {
        description: "提议修改文章（草稿/已发布/未列出均可；只生成待确认卡，已发布为高危需主人额外确认）。至少给 title/content/summary/tags/alias/top/cover/listed 之一；改已发布正文时须先 get_article 取原文再给完整新正文，不得只给片段冒充全文，content 不得用 ```markdown 围栏包裹整篇。",
        parameters: obj({ id: { type: "number" }, title: { type: "string" }, content: { type: "string" }, summary: { type: "string" }, tags: { type: "array", items: { type: "string" } }, alias: { type: "string" }, top: { type: "boolean" }, cover: { type: "string" }, listed: { type: "boolean" } }, ["id"]),
    },
    propose_update_draft: {
        description: "同 propose_update_article（旧名兼容）：提议修改文章，草稿/已发布均可，只生成待确认卡。",
        parameters: obj({ id: { type: "number" }, title: { type: "string" }, content: { type: "string" }, summary: { type: "string" }, tags: { type: "array", items: { type: "string" } }, alias: { type: "string" }, top: { type: "boolean" }, cover: { type: "string" }, listed: { type: "boolean" } }, ["id"]),
    },
    propose_publish_article: {
        description: "提议发布草稿文章（高危待确认卡，主人额外确认后才对外可见）。",
        parameters: obj({ id: { type: "number" } }, ["id"]),
    },
    propose_unpublish_article: {
        description: "提议下线已发布文章转回草稿（只生成待确认卡）。",
        parameters: obj({ id: { type: "number" } }, ["id"]),
    },
    propose_delete_draft: {
        description: "提议删除草稿（高危待确认卡；已发布文章不能删，先下线）。",
        parameters: obj({ id: { type: "number" } }, ["id"]),
    },
    propose_set_tags: {
        description: "提议设置文章标签（整表替换，空数组=清空；只生成待确认卡）。",
        parameters: obj({ id: { type: "number" }, tags: { type: "array", items: { type: "string" } } }, ["id", "tags"]),
    },
    propose_delete_tag: {
        description: "提议删除标签（id 或 name 来自 list_tags；有文章引用时高危）。只生成待确认卡。",
        parameters: obj({ id: { type: "number" }, name: { type: "string" } }),
    },
    propose_publish_comment_draft: {
        description: "提议发布待审 AI 评论草稿（高危待确认卡；content 可选为修改后文本）。",
        parameters: obj({ id: { type: "number" }, content: { type: "string" } }, ["id"]),
    },
    propose_discard_comment_draft: {
        description: "提议丢弃待审 AI 评论草稿（高危待确认卡，可撤销恢复）。",
        parameters: obj({ id: { type: "number" } }, ["id"]),
    },
    propose_reply_comment: {
        description: "提议以 AI 助手身份回复已发布评论（只生成待确认卡，确认后才发布；链接会被清洗）。",
        parameters: obj({ commentId: { type: "number" }, content: { type: "string" } }, ["commentId", "content"]),
    },
    propose_rename_tag: {
        description: "提议修改标签名/描述（id 或 name 来自 list_tags；只生成待确认卡，文章绑定不变）。",
        parameters: obj({ id: { type: "number" }, name: { type: "string" }, newName: { type: "string" }, description: { type: "string" } }),
    },
    propose_delete_comment: {
        description: "提议删除已发布评论（高危待确认卡，可撤销恢复；待审 AI 草稿用 discard）。",
        parameters: obj({ id: { type: "number" } }, ["id"]),
    },
    propose_create_friend: {
        description: "提议新建友链（只生成待确认卡；url/avatar 须 http/https，accepted 默认 true 前台可见）。",
        parameters: obj({ name: { type: "string" }, desc: { type: "string" }, avatar: { type: "string" }, url: { type: "string" }, accepted: { type: "boolean" } }, ["name", "desc", "avatar", "url"]),
    },
    propose_update_friend: {
        description: "提议修改友链（id 来自 list_friends；name/desc/avatar/url/accepted 至少一项；只生成待确认卡）。",
        parameters: obj({ id: { type: "number" }, name: { type: "string" }, desc: { type: "string" }, avatar: { type: "string" }, url: { type: "string" }, accepted: { type: "boolean" } }, ["id"]),
    },
    propose_delete_friend: {
        description: "提议删除友链（高危待确认卡，可撤销恢复）。",
        parameters: obj({ id: { type: "number" } }, ["id"]),
    },
    propose_reorder_friends: {
        description: "提议调整友链顺序（ids 为目标顺序的友链 id 数组，未列出的不变；只生成待确认卡）。",
        parameters: obj({ ids: { type: "array", items: { type: "number" } } }, ["ids"]),
    },
    propose_update_settings: {
        description: "提议修改站点设置（只生成待确认 diff 卡，主人确认才落库；含 L2 功能/外链项时高危需额外确认）。changes=[{key,value}]≤5 项，key 只能取 get_settings_schema 菜单内键（footer/ai.*/webhook 永不开放）；布尔必须真布尔；URL 类新值只能用主人对话里给的或文件管理已有的地址，禁止自创；announcements.data 传结构化数组 [{title,content,priority?}]。只在主人明确要求改设置时调用，禁止主动优化配置。",
        parameters: obj({
            changes: {
                type: "array", maxItems: 5,
                items: obj({ key: { type: "string", enum: SETTING_KEYS }, value: {} }, ["key", "value"]),
            },
        }, ["changes"]),
    },
    propose_sync_file_refs: {
        description: "提议同步文章文件引用：增补缺失关联+清陈旧关联，不删文件（只生成待确认卡）。",
        parameters: obj({ id: { type: "number" } }, ["id"]),
    },
};
const PROPOSE_TOOLS: Record<string, ToolDef> = Object.fromEntries(
    PROPOSE_TOOL_NAMES.map((name) => [name, {
        ...PROPOSE_DEFS[name],
        async execute(args: Record<string, unknown>, ctx: ToolContext) {
            const r = await proposeAction(PROPOSE_TOOL_TO_KIND[name], args, ctx);
            if (!r.ok) return { error: r.error };
            return {
                pendingAction: r.action,
                note: "已生成待确认卡，尚未执行。必须告诉主人查看卡片并确认，不得声称操作已完成。",
            };
        },
    }]),
);

export const AI_TOOLS: Record<string, ToolDef> = { ...READ_ONLY_TOOLS, ...PROPOSE_TOOLS };
export const AI_TOOL_NAMES = Object.keys(AI_TOOLS);
export const READ_ONLY_TOOL_NAMES = Object.keys(READ_ONLY_TOOLS);
export { PROPOSE_TOOL_NAMES };
export const isReadOnlyTool = (name: string) => name in READ_ONLY_TOOLS;
export const isProposeTool = (name: string) => name in PROPOSE_TOOLS;

export function toolDefinitions() {
    return Object.entries(AI_TOOLS).map(([name, def]) => ({
        type: "function",
        function: { name, description: def.description, parameters: def.parameters },
    }));
}

// 执行单个工具：未知工具/参数错误返回 error 结果回填模型纠正，不抛错
// 中断整轮；结果 JSON 化并截断。propose 成功时附带 action 卡片供服务层
// 放入响应 actions 数组。审计由服务层记 ai_usage。
export async function executeAiTool(
    name: string, args: Record<string, unknown>, ctx: ToolContext = {},
): Promise<{ ok: boolean; result: string; summary: string; action?: ActionCard }> {
    const def = AI_TOOLS[name];
    if (!def) return { ok: false, result: JSON.stringify({ error: `未知工具 ${name}（写操作只能用 propose_* 生成待确认卡）` }), summary: "未知工具" };
    try {
        const data = await def.execute(args && typeof args === "object" ? args : {}, ctx);
        const result = truncateToolResult(JSON.stringify(data));
        const action = (data as any)?.pendingAction as ActionCard | undefined;
        const count = Array.isArray((data as any)?.articles) ? (data as any).articles.length
            : Array.isArray((data as any)?.files) ? (data as any).files.length
            : Array.isArray((data as any)?.comments) ? (data as any).comments.length
            : Array.isArray((data as any)?.drafts) ? (data as any).drafts.length
            : Array.isArray((data as any)?.tags) ? (data as any).tags.length
            : Array.isArray((data as any)?.friends) ? (data as any).friends.length : null;
        const summary = (data as any)?.error ? String((data as any).error)
            : action ? `已生成待确认卡 #${action.id}（${action.kind}，未执行）`
            : count !== null ? `查到 ${count} 条` : "已查询";
        return { ok: !(data as any)?.error, result, summary, action };
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        return { ok: false, result: JSON.stringify({ error: msg.slice(0, 200) }), summary: msg.slice(0, 80) };
    }
}
