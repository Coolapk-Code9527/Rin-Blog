// AI 地基（第 0+1 期）：provider 抽象（Workers AI 打底 + OpenAI 兼容兜底）、
// 设置页加密填 key（AES-GCM，主密钥走 Worker secret AI_ENCRYPTION_KEY）、
// 日预算/限流判定、摘要生成。纯函数与 IO 分离，便于 bun test 覆盖判定逻辑。
import { eq, sql } from "drizzle-orm";
import { aiUsage, info } from "../db/schema";
import { ServerConfig } from "./cache";
import { getDB, getEnv } from "./di";
import { markdownToPlainText } from "./markdown";

export type AiProvider = "workers-ai" | "openai-compatible";

export interface AiSettings {
    enabled: boolean;
    provider: AiProvider;
    model: string;
    baseUrl: string;
    summaryAuto: boolean;
    dailyLimit: number;      // 每日调用次数硬上限（$0 预算下的硬闸）
    dailyNeurons: number;    // Workers AI 每日 Neurons 估算上限（免费 10000）
    budgetUsd: number;       // 月预算硬上限，默认 0=只用免费额度
    externalFreeTier: boolean; // 外部 key 为免费额度时允许在 $0 预算下使用
}

export const AI_DEFAULTS: AiSettings = {
    enabled: false,
    provider: "workers-ai",
    model: "@cf/zai-org/glm-4.7-flash",
    baseUrl: "",
    summaryAuto: true,
    dailyLimit: 200,
    dailyNeurons: 10000,
    budgetUsd: 0,
    externalFreeTier: true,
};

const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
const num = (v: unknown, d: number, min: number, max: number) => {
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
};

export function normalizeAiSettings(raw: Record<string, unknown>): AiSettings {
    return {
        enabled: bool(raw["ai.enabled"], AI_DEFAULTS.enabled),
        provider: raw["ai.provider"] === "openai-compatible" ? "openai-compatible" : "workers-ai",
        model: typeof raw["ai.model"] === "string" && raw["ai.model"].trim() ? raw["ai.model"].trim() : AI_DEFAULTS.model,
        baseUrl: typeof raw["ai.base_url"] === "string" ? raw["ai.base_url"].trim() : "",
        summaryAuto: bool(raw["ai.summary_auto"], AI_DEFAULTS.summaryAuto),
        dailyLimit: Math.floor(num(raw["ai.daily_limit"], AI_DEFAULTS.dailyLimit, 1, 10000)),
        dailyNeurons: Math.floor(num(raw["ai.daily_neurons"], AI_DEFAULTS.dailyNeurons, 100, 1000000)),
        budgetUsd: num(raw["ai.budget_usd"], AI_DEFAULTS.budgetUsd, 0, 1000),
        externalFreeTier: bool(raw["ai.external_free_tier"], AI_DEFAULTS.externalFreeTier),
    };
}

export async function loadAiSettings(): Promise<AiSettings> {
    const all = await ServerConfig().all();
    return normalizeAiSettings(Object.fromEntries(all));
}

export function aiSettingsToConfig(s: AiSettings): Record<string, unknown> {
    return {
        "ai.enabled": s.enabled,
        "ai.provider": s.provider,
        "ai.model": s.model,
        "ai.base_url": s.baseUrl,
        "ai.summary_auto": s.summaryAuto,
        "ai.daily_limit": s.dailyLimit,
        "ai.daily_neurons": s.dailyNeurons,
        "ai.budget_usd": s.budgetUsd,
        "ai.external_free_tier": s.externalFreeTier,
    };
}

// ---- SSRF 防护：自定义 base_url 仅 https、禁内网/元数据/本地地址 ----
export function validateBaseUrl(input: string): { ok: true; url: string } | { ok: false; error: string } {
    let u: URL;
    try { u = new URL(input); } catch { return { ok: false, error: "base_url 不是合法 URL" }; }
    if (u.protocol !== "https:") return { ok: false, error: "base_url 必须为 https" };
    const host = u.hostname.toLowerCase();
    const blocked =
        host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") ||
        host === "metadata.google.internal" ||
        /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(host) || /^169\.254\./.test(host) ||
        host === "::1" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd");
    if (blocked) return { ok: false, error: "base_url 不允许指向内网/本地地址" };
    if (u.username || u.password) return { ok: false, error: "base_url 不允许带账号密码" };
    return { ok: true, url: u.toString().replace(/\/+$/, "") };
}

// ---- API Key 加密存储：AES-GCM，主密钥 AI_ENCRYPTION_KEY（Worker secret）----
// info 表只存密文 JSON {iv, data, last4}，接口只写不读、只显末 4 位。
const AI_KEY_INFO = "ai:api_key_encrypted";

async function masterKey(): Promise<CryptoKey> {
    const secret = (getEnv() as any).AI_ENCRYPTION_KEY as string | undefined;
    if (!secret) throw new Error("未配置 AI_ENCRYPTION_KEY secret，无法加密保存外部 key（部署时 wrangler secret put AI_ENCRYPTION_KEY）");
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}

const b64 = (buf: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(buf as any)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function encryptApiKey(plain: string): Promise<{ iv: string; data: string; last4: string }> {
    const key = await masterKey();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plain));
    return { iv: b64(iv), data: b64(data), last4: plain.slice(-4) };
}

export async function decryptApiKey(stored: { iv: string; data: string }): Promise<string> {
    const key = await masterKey();
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(stored.iv) }, key, unb64(stored.data));
    return new TextDecoder().decode(plain);
}

export async function saveApiKey(plain: string | null): Promise<void> {
    const db = getDB();
    if (plain === null) {
        await db.delete(info).where(eq(info.key, AI_KEY_INFO));
        return;
    }
    const value = JSON.stringify(await encryptApiKey(plain));
    await db.insert(info).values({ key: AI_KEY_INFO, value })
        .onConflictDoUpdate({ target: info.key, set: { value } });
}

export async function apiKeyStatus(): Promise<{ configured: boolean; last4: string | null }> {
    const row = await getDB().query.info.findFirst({ where: eq(info.key, AI_KEY_INFO) });
    if (!row) return { configured: false, last4: null };
    try {
        const parsed = JSON.parse(row.value);
        return { configured: true, last4: typeof parsed.last4 === "string" ? parsed.last4 : null };
    } catch { return { configured: false, last4: null }; }
}

async function loadApiKey(): Promise<string | null> {
    const row = await getDB().query.info.findFirst({ where: eq(info.key, AI_KEY_INFO) });
    if (!row) return null;
    return decryptApiKey(JSON.parse(row.value));
}

// ---- 内容哈希与摘要提示词 ----
export async function contentHash(content: string): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content || ""));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const SUMMARY_SYSTEM_PROMPT =
    "你是博客文章摘要助手。用与原文相同的语言写一段 80-160 字的摘要，概括主题与要点，" +
    "只输出摘要正文，不要标题、不要引号、不要 Markdown、不要「本文」以外的套话。";

export function buildSummaryPrompt(title: string, content: string): string {
    const plain = markdownToPlainText(content || "", 6000);
    return `标题：${title || "（无标题）"}\n\n正文：\n${plain}`;
}

export function cleanSummary(text: string): string {
    return (text || "")
        .replace(/^```[a-z]*\n?/i, "").replace(/```$/i, "")
        .replace(/^(摘要|Summary)\s*[:：]\s*/i, "")
        .replace(/^["'“「]+|["'”」]+$/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 500);
}

// Neurons 粗估：按 token 量级估算，仅作日上限软闸（真实计费以 Cloudflare 为准）
export function estimateNeurons(promptChars: number, completionChars: number): number {
    return Math.max(1, Math.ceil((promptChars / 2 + completionChars / 2) * 0.05));
}

// ---- 预算/限流判定（纯函数）----
export interface UsageToday { calls: number; neurons: number; lastMinuteCalls: number }
export function checkBudget(s: AiSettings, usage: UsageToday): { ok: true } | { ok: false; error: string } {
    if (!s.enabled) return { ok: false, error: "AI 未启用（设置页 AI 标签开启）" };
    if (usage.lastMinuteCalls >= 10) return { ok: false, error: "AI 调用太频繁，请稍后再试" };
    if (usage.calls >= s.dailyLimit) return { ok: false, error: "今日 AI 调用次数已达上限，明日恢复" };
    if (s.provider === "workers-ai" && usage.neurons >= s.dailyNeurons)
        return { ok: false, error: "今日 Workers AI 免费额度（Neurons 估算）已用完，明日恢复或配置外部 key" };
    if (s.provider === "openai-compatible" && s.budgetUsd <= 0 && !s.externalFreeTier)
        return { ok: false, error: "月预算为 $0 且未声明外部免费额度，已阻止外部 provider 调用" };
    return { ok: true };
}

export async function usageToday(): Promise<UsageToday> {
    const db = getDB();
    const dayStart = Math.floor(new Date(new Date().toISOString().slice(0, 10)).getTime() / 1000);
    const minuteAgo = Math.floor(Date.now() / 1000) - 60;
    const rows = await db.select({
        calls: sql<number>`COUNT(*)`,
        neurons: sql<number>`COALESCE(SUM(${aiUsage.neuronsEst}),0)`,
        lastMinute: sql<number>`SUM(CASE WHEN ${aiUsage.createdAt} >= ${minuteAgo} THEN 1 ELSE 0 END)`,
    }).from(aiUsage).where(sql`${aiUsage.createdAt} >= ${dayStart}`);
    const r = rows[0] as any;
    return { calls: Number(r?.calls ?? 0), neurons: Number(r?.neurons ?? 0), lastMinuteCalls: Number(r?.lastMinute ?? 0) };
}

export async function recordUsage(entry: {
    feature: string; provider: string; model: string; status: string;
    neuronsEst?: number; durationMs?: number; error?: string; feedId?: number;
}): Promise<void> {
    try {
        await getDB().insert(aiUsage).values({
            feature: entry.feature, provider: entry.provider, model: entry.model,
            status: entry.status, neuronsEst: entry.neuronsEst ?? 0,
            durationMs: entry.durationMs ?? 0, error: entry.error?.slice(0, 300) ?? null,
            feedId: entry.feedId ?? null,
        });
    } catch { /* 用量记录失败不阻断生成 */ }
}

// ---- Provider 调用 ----
export interface GenerateResult { text: string; neuronsEst: number }

// 响应文本提取：兼容 Workers AI {response}、REST {result:{response}}、
// OpenAI 兼容 {choices:[{message:{content}}]}、content 为分段数组、
// {output_text} 等结构。推理模型的 reasoning_content 不算正文（思考过程
// 不是摘要），正文里的 <think> 块一并剥掉；只有思考没有正文时返回空，
// 由调用方关思考重试。
export function extractAiText(resp: any): string {
    const fromContent = (c: any): string => {
        if (typeof c === "string") return c;
        if (Array.isArray(c)) return c.map((p) =>
            typeof p === "string" ? p : (p?.type === "text" || p?.type === "output_text" ? (p.text ?? "") : ""),
        ).join("");
        return "";
    };
    let text = "";
    if (typeof resp === "string") text = resp;
    else if (resp && typeof resp === "object") {
        text = fromContent(resp.response)
            || fromContent(resp.result?.response)
            || fromContent(resp.output_text)
            || fromContent(resp.result?.output_text)
            || fromContent(resp.choices?.[0]?.message?.content)
            || fromContent(resp.result?.choices?.[0]?.message?.content)
            || fromContent(resp.choices?.[0]?.text)
            || fromContent(resp.message?.content)
            || fromContent(resp.content);
    }
    return text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}

// 空返回诊断：只记结构线索（finish_reason/字段名/思考长度），不记正文，
// 便于从 ai_usage.error 看出是截断、只有思考还是结构没认出来。
export function describeEmptyAiResponse(resp: any): string {
    const choice = resp?.choices?.[0] ?? resp?.result?.choices?.[0];
    const reasoning = choice?.message?.reasoning_content ?? resp?.reasoning_content ?? "";
    const parts = [
        choice?.finish_reason ? `finish_reason=${choice.finish_reason}` : "",
        typeof reasoning === "string" && reasoning ? `reasoning_chars=${reasoning.length}` : "",
        resp && typeof resp === "object" ? `keys=${Object.keys(resp).slice(0, 8).join(",")}` : `type=${typeof resp}`,
    ].filter(Boolean);
    return `AI 返回为空（${parts.join("; ")}）`;
}

export async function generateText(
    settings: AiSettings,
    system: string,
    user: string,
    feature: string,
    feedId?: number,
): Promise<GenerateResult> {
    const budget = checkBudget(settings, await usageToday());
    if (!budget.ok) throw new Error(budget.error);
    const started = Date.now();
    try {
        let text = "";
        let emptyResp: any = null;
        if (settings.provider === "workers-ai") {
            const ai = (getEnv() as any).AI;
            if (!ai?.run) throw new Error("未绑定 Workers AI（部署时在 wrangler 配置 [ai] binding = \"AI\"）");
            // 默认 GLM-4.7-Flash 是推理模型：思考会吃光 max_tokens，正文为空
            // （实测 test 短请求正常、摘要长请求全空）。摘要不需要思考，
            // 直接关思考并放大输出上限；个别模型不认参数时回退裸参数重试。
            const messages = [{ role: "system", content: system }, { role: "user", content: user }];
            const attempts: Record<string, unknown>[] = [
                { messages, max_tokens: 2048, chat_template_kwargs: { enable_thinking: false }, reasoning_effort: "low" },
                { messages, max_tokens: 4096 },
            ];
            let lastError: unknown = null;
            for (const input of attempts) {
                try {
                    const resp = await ai.run(settings.model, input);
                    text = extractAiText(resp);
                    if (text) break;
                    emptyResp = resp;
                } catch (error) {
                    lastError = error;
                    text = "";
                }
            }
            if (!text && lastError && !emptyResp) throw lastError;
        } else {
            const valid = validateBaseUrl(settings.baseUrl);
            if (!valid.ok) throw new Error(valid.error);
            const apiKey = await loadApiKey();
            if (!apiKey) throw new Error("未配置外部 API Key（设置页 AI 标签填写）");
            const resp = await fetch(`${valid.url}/chat/completions`, {
                method: "POST",
                redirect: "manual",
                headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
                body: JSON.stringify({
                    model: settings.model,
                    messages: [{ role: "system", content: system }, { role: "user", content: user }],
                    max_tokens: 2048,
                }),
            });
            if (!resp.ok) throw new Error(`外部 provider 返回 ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
            const data: any = await resp.json();
            text = extractAiText(data);
            if (!text) emptyResp = data;
        }
        if (!text.trim()) throw new Error(describeEmptyAiResponse(emptyResp));
        const neuronsEst = settings.provider === "workers-ai" ? estimateNeurons(system.length + user.length, text.length) : 0;
        await recordUsage({ feature, provider: settings.provider, model: settings.model, status: "ok", neuronsEst, durationMs: Date.now() - started, feedId });
        return { text, neuronsEst };
    } catch (error) {
        await recordUsage({ feature, provider: settings.provider, model: settings.model, status: "error", durationMs: Date.now() - started, error: error instanceof Error ? error.message : String(error), feedId });
        throw error;
    }
}

export async function generateSummary(title: string, content: string, feedId?: number): Promise<string> {
    const settings = await loadAiSettings();
    const { text } = await generateText(settings, SUMMARY_SYSTEM_PROMPT, buildSummaryPrompt(title, content), "summary", feedId);
    const summary = cleanSummary(text);
    if (!summary) throw new Error("AI 摘要为空");
    return summary;
}

// ---- 异步入队（Queues）----
export interface AiSummaryJob { type: "summary"; feedId: number; contentHash: string; force?: boolean }

export async function enqueueSummary(feedId: number, hash: string, force = false): Promise<boolean> {
    const queue = (getEnv() as any).AI_QUEUE;
    if (!queue?.send) return false;
    await queue.send({ type: "summary", feedId, contentHash: hash, force } satisfies AiSummaryJob);
    return true;
}
