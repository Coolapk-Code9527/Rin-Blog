// AI 服务（第0+1期地基/摘要 + 第2期写作优化）：设置页 AI 中枢接口 + 摘要预览/入队/批量补生成。
// 全部 admin-only；key 只写不读；结果先预览后落库（preview 不写库，
// 自动/批量走 Queues 异步落库且永不覆盖人工摘要）。
import { and, desc, eq, ne, or } from "drizzle-orm";
import Elysia, { t } from "elysia";
import type { DB } from "../_worker";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { aiUsage, feeds, files } from "../db/schema";
import { setup } from "../setup";
import {
    aiSettingsToConfig, apiKeyStatus, contentHash, enqueueSummary,
    generateImage, generateSummary, generateText, generateWriting, isWritingAction,
    sniffImageMime, IMAGE_MAX_BYTES,
    loadAiSettings, normalizeAiSettings,
    saveApiKey, usageToday, validateBaseUrl,
} from "../utils/ai";
import { PublicCache, ServerConfig } from "../utils/cache";
import { getDB, getEnv } from "../utils/di";
import { createS3Client, normalizePath } from "../utils/s3";
import { logError, logEvent } from "../utils/log";

async function queueSummaryForFeed(db: DB, feedId: number, force: boolean) {
    const feed = await db.query.feeds.findFirst({ where: eq(feeds.id, feedId) });
    if (!feed) return { ok: false as const, error: "文章不存在" };
    if (feed.summarySource === "manual" && !force) return { ok: false as const, error: "人工摘要不被 AI 覆盖（force 可强制）" };
    const hash = feed.contentHash || (await contentHash(feed.content));
    const queued = await enqueueSummary(feedId, hash, force);
    await db.update(feeds).set({
        contentHash: hash,
        aiSummaryStatus: queued ? "queued" : "failed",
    }).where(eq(feeds.id, feedId));
    if (!queued) return { ok: false as const, error: "未绑定 Queues（部署时配置 AI_QUEUE producer/consumer）" };
    return { ok: true as const };
}

export function AiService() {
    return new Elysia({ aot: false })
        .use(setup())
        .group("/ai", (group) => group
            .get("/settings", async ({ admin, set }) => {
                if (!admin) { set.status = 401; return "Unauthorized"; }
                const settings = await loadAiSettings();
                const key = await apiKeyStatus();
                const env = getEnv() as any;
                const recent = await getDB().select().from(aiUsage)
                    .orderBy(desc(aiUsage.id)).limit(50);
                return {
                    settings,
                    apiKeyConfigured: key.configured,
                    apiKeyLast4: key.last4,
                    bindings: { workersAi: !!env.AI, queue: !!env.AI_QUEUE, encryptionKey: !!env.AI_ENCRYPTION_KEY },
                    usageToday: await usageToday(),
                    recent,
                };
            })
            .post("/settings", async ({ admin, set, body }) => {
                if (!admin) { set.status = 401; return "Unauthorized"; }
                const settings = normalizeAiSettings({
                    "ai.enabled": body.enabled, "ai.provider": body.provider,
                    "ai.model": body.model, "ai.base_url": body.baseUrl,
                    "ai.summary_auto": body.summaryAuto,
                    "ai.writing_enabled": body.writingEnabled ?? true,
                    "ai.image_enabled": body.imageEnabled ?? true,
                    "ai.image_model": body.imageModel ?? "",
                    "ai.daily_limit": body.dailyLimit,
                    "ai.daily_neurons": body.dailyNeurons, "ai.budget_usd": body.budgetUsd,
                    "ai.external_free_tier": body.externalFreeTier,
                });
                if (settings.provider === "openai-compatible" && settings.baseUrl) {
                    const valid = validateBaseUrl(settings.baseUrl);
                    if (!valid.ok) { set.status = 400; return { error: valid.error }; }
                    settings.baseUrl = valid.url;
                }
                try {
                    if (body.clearApiKey) await saveApiKey(null);
                    else if (body.apiKey) await saveApiKey(body.apiKey.trim());
                } catch (error) {
                    set.status = 400;
                    return { error: error instanceof Error ? error.message : String(error) };
                }
                const config = ServerConfig();
                for (const [key, value] of Object.entries(aiSettingsToConfig(settings))) {
                    await config.set(key, value, false);
                }
                await config.save();
                const key = await apiKeyStatus();
                return { ok: true, settings, apiKeyConfigured: key.configured, apiKeyLast4: key.last4 };
            }, {
                body: t.Object({
                    enabled: t.Boolean(), provider: t.String(), model: t.String(),
                    baseUrl: t.String(), summaryAuto: t.Boolean(),
                    writingEnabled: t.Optional(t.Boolean()),
                    imageEnabled: t.Optional(t.Boolean()),
                    imageModel: t.Optional(t.String()),
                    dailyLimit: t.Number(), dailyNeurons: t.Number(),
                    budgetUsd: t.Number(), externalFreeTier: t.Boolean(),
                    apiKey: t.Optional(t.String()), clearApiKey: t.Optional(t.Boolean()),
                }),
            })
            .post("/test", async ({ admin, set }) => {
                if (!admin) { set.status = 401; return "Unauthorized"; }
                const started = Date.now();
                try {
                    const settings = await loadAiSettings();
                    if (!settings.enabled) { set.status = 400; return { error: "AI 未启用，先开启并保存" }; }
                    const { text } = await generateText(settings, "只回复 OK", "ping", "test");
                    return { ok: true, latencyMs: Date.now() - started, sample: text.slice(0, 50) };
                } catch (error) {
                    set.status = 502;
                    return { error: error instanceof Error ? error.message : String(error) };
                }
            })
            // 写作页「AI 生成」：只预览不落库，填入摘要框待主人确认保存
            .post("/summary/preview", async ({ admin, set, body }) => {
                if (!admin) { set.status = 401; return "Unauthorized"; }
                if (!body.content?.trim()) { set.status = 400; return { error: "正文为空" }; }
                try {
                    const summary = await generateSummary(body.title || "", body.content);
                    return { summary, source: "ai" };
                } catch (error) {
                    set.status = 502;
                    return { error: error instanceof Error ? error.message : String(error) };
                }
            }, { body: t.Object({ title: t.Optional(t.String()), content: t.String() }) })
            // 写作优化（第2期）：润色/扩写/缩写/标题/标签，只预览不落库，
            // 抽屉里主人接受才替换原文。复用 provider/限流/用量。
            .post("/writing/preview", async ({ admin, set, body }) => {
                if (!admin) { set.status = 401; return "Unauthorized"; }
                if (!isWritingAction(body.action)) { set.status = 400; return { error: "未知写作动作" }; }
                try {
                    const { result, suggestions } = await generateWriting(body.action, body.text || "", body.title || "");
                    return { action: body.action, result, suggestions };
                } catch (error) {
                    const msg = error instanceof Error ? error.message : String(error);
                    set.status = /为空|超过|未知|关闭|未启用/.test(msg) ? 400 : 502;
                    return { error: msg };
                }
            }, { body: t.Object({
                action: t.String(), text: t.String(),
                title: t.Optional(t.String()),
            }) })
            // AI 生图（第3期）：预览只返回 base64 不落库，选图确认后 /image/save 存 R2 登记 files
            .post("/image/preview", async ({ admin, set, body }) => {
                if (!admin) { set.status = 401; return "Unauthorized"; }
                try {
                    const { bytes, mimeType } = await generateImage(body.prompt || "");
                    let bin = "";
                    for (let i = 0; i < bytes.length; i += 0x8000)
                        bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
                    return { image: `data:${mimeType};base64,${btoa(bin)}`, mimeType, size: bytes.length };
                } catch (error) {
                    const msg = error instanceof Error ? error.message : String(error);
                    set.status = /为空|超过|关闭|未启用|上限|额度/.test(msg) ? 400 : 502;
                    return { error: msg };
                }
            }, { body: t.Object({ prompt: t.String() }) })
            .post("/image/save", async ({ admin, set, body }) => {
                if (!admin) { set.status = 401; return "Unauthorized"; }
                try {
                    const b64 = (body.image || "").replace(/^data:image\/[a-z]+;base64,/, "");
                    if (!b64) { set.status = 400; return { error: "图片为空" }; }
                    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
                    if (bytes.length > IMAGE_MAX_BYTES) { set.status = 413; return { error: "图片过大" }; }
                    const mimeType = sniffImageMime(bytes);
                    if (!mimeType) { set.status = 400; return { error: "不是有效图片（仅 JPEG/PNG/WebP）" }; }
                    const ext = mimeType === "image/png" ? "png" : mimeType === "image/webp" ? "webp" : "jpg";
                    const digest = await crypto.subtle.digest("SHA-256", bytes);
                    const hash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
                    const parentPath = normalizePath(body.parentPath || "/ai-images");
                    if (parentPath.includes("..")) { set.status = 400; return { error: "父路径不合法" }; }
                    const name = (body.name || `ai-${hash.slice(0, 8)}.${ext}`).replace(/[\\/]/g, "_");
                    const s3Key = `${parentPath.replace(/^\//, "")}/${hash}`;
                    const env = getEnv() as any;
                    await createS3Client().send(new PutObjectCommand({
                        Bucket: env.S3_BUCKET, Key: s3Key, Body: bytes,
                        ContentType: mimeType,
                        ContentDisposition: `attachment; filename="${name}"`,
                    }));
                    const filePath = normalizePath(`${parentPath}/${hash}`);
                    const db = getDB();
                    const exist = await db.select({ id: files.id }).from(files).where(eq(files.path, filePath));
                    const values = {
                        path: filePath, name, size: bytes.length, mimeType,
                        userId: 1, hash, parentPath, width: 1024, height: 1024,
                    };
                    const result = exist.length > 0
                        ? await db.update(files).set(values).where(eq(files.path, filePath)).returning({ id: files.id })
                        : await db.insert(files).values(values).returning({ id: files.id });
                    const host = (env.S3_ACCESS_HOST || env.S3_ENDPOINT || "").replace(/\/+$/, "");
                    return { id: result[0].id, path: filePath, url: `${host}/${s3Key}`, name, size: bytes.length, mimeType };
                } catch (error) {
                    set.status = 502;
                    return { error: error instanceof Error ? error.message : String(error) };
                }
            }, { body: t.Object({
                image: t.String(),
                parentPath: t.Optional(t.String()),
                name: t.Optional(t.String()),
            }) })
            .post("/summary/generate/:id", async ({ admin, set, params, body }) => {
                if (!admin) { set.status = 401; return "Unauthorized"; }
                const settings = await loadAiSettings();
                if (!settings.enabled) { set.status = 400; return { error: "AI 未启用" }; }
                const result = await queueSummaryForFeed(getDB(), Number(params.id), !!body?.force);
                if (!result.ok) { set.status = 400; return { error: result.error }; }
                return { ok: true, status: "queued" };
            }, { body: t.Optional(t.Object({ force: t.Optional(t.Boolean()) })) })
            // 存量批量补生成：默认跳过人工摘要与已完成，force 才覆盖非人工
            .post("/summary/batch", async ({ admin, set, body }) => {
                if (!admin) { set.status = 401; return "Unauthorized"; }
                const settings = await loadAiSettings();
                if (!settings.enabled) { set.status = 400; return { error: "AI 未启用" }; }
                const limit = Math.min(100, Math.max(1, body?.limit ?? 50));
                const rows = await getDB().select({ id: feeds.id }).from(feeds)
                    .where(body?.force
                        ? ne(feeds.summarySource, "manual")
                        : and(ne(feeds.summarySource, "manual"),
                            or(ne(feeds.aiSummaryStatus, "done"), eq(feeds.summarySource, "excerpt"))))
                    .limit(limit);
                let queued = 0;
                for (const row of rows) {
                    const r = await queueSummaryForFeed(getDB(), row.id, !!body?.force);
                    if (r.ok) queued++;
                }
                return { ok: true, queued, total: rows.length };
            }, { body: t.Optional(t.Object({ force: t.Optional(t.Boolean()), limit: t.Optional(t.Number()) })) })
        );
}

// Queues consumer：生成并落库。校验 hash 未变、非人工摘要，失败标 failed 可重试。
export async function handleAiQueue(batch: { messages: { body: any; ack: () => void; retry: () => void }[] }) {
    const db = getDB();
    for (const message of batch.messages) {
        const job = message.body;
        try {
            if (job?.type !== "summary" || !job.feedId) { message.ack(); continue; }
            const feed = await db.query.feeds.findFirst({ where: eq(feeds.id, job.feedId) });
            if (!feed) { message.ack(); continue; }
            if (feed.summarySource === "manual" && !job.force) { message.ack(); continue; }
            const hash = await contentHash(feed.content);
            if (job.contentHash && job.contentHash !== hash && !job.force) {
                // 正文已再改，旧任务作废（新保存会再入队）
                message.ack(); continue;
            }
            const summary = await generateSummary(feed.title || "", feed.content, feed.id);
            await db.update(feeds).set({
                summary, summarySource: "ai", contentHash: hash, aiSummaryStatus: "done",
            }).where(eq(feeds.id, feed.id));
            await PublicCache().deletePrefix("feeds_");
            await PublicCache().delete(`feed_id:${feed.id}`, false);
            logEvent("info", "ai.summary.done", { feedId: feed.id });
            message.ack();
        } catch (error) {
            logError("ai.summary.failed", error, { feedId: job?.feedId });
            try {
                if (job?.feedId) await db.update(feeds).set({ aiSummaryStatus: "failed" }).where(eq(feeds.id, job.feedId));
            } catch { /* 标记失败不影响重试判定 */ }
            // 额度/未启用类错误重试无意义，直接 ack 等主人手动重试
            const msg = error instanceof Error ? error.message : "";
            if (/未启用|上限|额度|未绑定|未配置/.test(msg)) message.ack();
            else message.retry();
        }
    }
}

// 发文/改正文后自动入队（feed 服务调用）：不阻塞发布，失败只标状态。
export async function maybeAutoSummary(feedId: number, opts: {
    draft: boolean; summarySource: string; content: string;
}): Promise<void> {
    try {
        if (opts.draft || opts.summarySource === "manual") return;
        const settings = await loadAiSettings();
        if (!settings.enabled || !settings.summaryAuto) return;
        await queueSummaryForFeed(getDB(), feedId, false);
    } catch (error) {
        logError("ai.summary.auto_enqueue_failed", error, { feedId });
    }
}
