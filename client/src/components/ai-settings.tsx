// 设置页 AI 中枢（第0+1期）：provider/key 加密填/测试连接/用量/批量补摘要。
// key 只写不读：输入框永远空白，已配置时只显示末 4 位。
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { endpoint } from "../main";
import { headersWithAuth } from "../utils/auth";
import { useToast } from "../hooks/useToast";
import { refreshAiStatus } from "../hooks/useAiStatus";
import { formatDateTime } from "../utils/date";

interface AiSettingsState {
    enabled: boolean; provider: string; model: string; baseUrl: string;
    summaryAuto: boolean; writingEnabled: boolean; imageEnabled: boolean; imageModel: string;
    commentMode: number; commentKeywords: string; assistantEnabled: boolean;
    dailyLimit: number; dailyNeurons: number;
    budgetUsd: number; externalFreeTier: boolean;
}

async function aiFetch(path: string, init?: RequestInit) {
    const resp = await fetch(`${endpoint}${path}`, {
        ...init,
        headers: { "content-type": "application/json", ...headersWithAuth(), ...(init?.headers || {}) },
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data?.error || `HTTP ${resp.status}`);
    return data;
}

const inputCls = "w-full min-h-touch rounded-lg border border-line-subtle bg-transparent px-3 py-2 text-sm text-ink outline-none focus:border-brand";
const labelCls = "block text-sm font-medium text-ink mb-1";
const hintCls = "text-xs text-ink-3 mt-1 leading-relaxed";
const btnCls = "min-h-touch rounded-lg px-4 py-2 text-sm font-medium bg-brand text-white disabled:opacity-50";
const btnGhostCls = "min-h-touch rounded-lg px-4 py-2 text-sm font-medium border border-line-subtle text-ink disabled:opacity-50";

export function AiSettings() {
    const { t, i18n } = useTranslation();
    const { showToast } = useToast();
    const [form, setForm] = useState<AiSettingsState | null>(null);
    const [apiKey, setApiKey] = useState("");
    const [keyInfo, setKeyInfo] = useState<{ configured: boolean; last4: string | null }>({ configured: false, last4: null });
    const [bindings, setBindings] = useState<{ workersAi: boolean; queue: boolean; encryptionKey: boolean } | null>(null);
    const [usage, setUsage] = useState<{ calls: number; neurons: number } | null>(null);
    const [recent, setRecent] = useState<any[]>([]);
    const [busy, setBusy] = useState("");
    const [pending, setPending] = useState<any[]>([]);
    const [pendingError, setPendingError] = useState("");
    const [draftEdits, setDraftEdits] = useState<Record<number, string>>({});
    // 加载失败错误态（体感批）：旧版只弹 toast，form 永远 null，
    // 页面永久停在「加载 AI 设置…」，只能刷新整页。
    const [loadError, setLoadError] = useState("");
    const [loading, setLoading] = useState(true);

    const loadPending = useCallback(async () => {
        try {
            const data = await aiFetch("/ai/comment/pending");
            setPending(data.pending || []);
            setPendingError("");
        } catch (e) {
            setPendingError(e instanceof Error ? e.message : String(e));
        }
    }, []);

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const data = await aiFetch("/ai/settings");
            setForm(data.settings);
            setKeyInfo({ configured: data.apiKeyConfigured, last4: data.apiKeyLast4 });
            setBindings(data.bindings);
            setUsage(data.usageToday);
            setRecent(data.recent || []);
            setLoadError("");
        } catch (e) {
            setLoadError(e instanceof Error ? e.message : String(e));
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { load(); loadPending(); }, [load, loadPending]);

    if (!form) {
        if (loadError) return (
            <div className="rounded-lg border border-error/40 bg-error/5 p-4" role="alert">
                <p className="text-sm font-medium text-error">
                    {t("ai.load_failed", { defaultValue: "AI 设置加载失败" })}
                </p>
                <p className="text-sm text-ink-2 mt-1 break-words">{loadError}</p>
                <button type="button" className={`${btnGhostCls} mt-3`} disabled={loading}
                    onClick={() => { load(); loadPending(); }}>
                    {loading
                        ? t("config.retrying", { defaultValue: "重试中…" })
                        : t("config.retry", { defaultValue: "重试" })}
                </button>
            </div>
        );
        return <p className="text-sm text-ink-3">{t("ai.loading", { defaultValue: "加载 AI 设置…" })}</p>;
    }

    const set = <K extends keyof AiSettingsState>(key: K, value: AiSettingsState[K]) =>
        setForm({ ...form, [key]: value });

    const run = async (name: string, fn: () => Promise<void>) => {
        setBusy(name);
        try { await fn(); } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
        finally { setBusy(""); }
    };

    const save = () => run("save", async () => {
        let confirmFullAuto = false;
        if ((form.commentMode ?? 1) >= 3) {
            confirmFullAuto = window.confirm(t("ai.comment_full_auto_confirm", {
                defaultValue: "全自动档位：AI 将直接发布评论回复（仍受限流与链接钳制）。确认开启？",
            }));
            if (!confirmFullAuto) return;
        }
        const data = await aiFetch("/ai/settings", {
            method: "POST",
            body: JSON.stringify({ ...form, confirmFullAuto, ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}) }),
        });
        setApiKey("");
        setKeyInfo({ configured: data.apiKeyConfigured, last4: data.apiKeyLast4 });
        showToast(t("ai.saved", { defaultValue: "AI 设置已保存" }));
        refreshAiStatus(); // 入口显隐随开关即时更新，不用刷新整页
        load();
    });

    return (
        <div className="mb-8 space-y-6">
            <div>
                <h2 className="text-lg font-semibold text-ink flex items-center gap-2">
                    <i className="ri-sparkling-line" aria-hidden="true"></i>
                    {t("ai.title", { defaultValue: "AI 设置" })}
                </h2>
                <p className={hintCls}>
                    {t("ai.desc", { defaultValue: "Workers AI 免费额度打底，外部 OpenAI 兼容接口兜底。月预算默认 $0，只用免费额度。" })}
                </p>
                {bindings && (!bindings.workersAi || !bindings.queue) && (
                    <p className="text-xs text-warning mt-2">
                        {t("ai.binding_missing", { defaultValue: "部署提示：尚未绑定" })}
                        {!bindings.workersAi && " Workers AI"}
                        {!bindings.queue && " Queues"}
                        {t("ai.binding_missing2", { defaultValue: "，绑定后自动摘要才生效。" })}
                    </p>
                )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <label className="flex items-center gap-3 min-h-touch cursor-pointer">
                    <input type="checkbox" checked={form.enabled} onChange={(e) => set("enabled", e.target.checked)} className="w-5 h-5" />
                    <span className="text-sm text-ink">{t("ai.enabled", { defaultValue: "启用 AI" })}</span>
                </label>
                <label className="flex items-center gap-3 min-h-touch cursor-pointer">
                    <input type="checkbox" checked={form.writingEnabled ?? true} onChange={(e) => set("writingEnabled", e.target.checked)} className="w-5 h-5" />
                    <span className="text-sm text-ink">{t("ai.writing_enabled", { defaultValue: "写作优化（润色/扩写/缩写/标题/标签）" })}</span>
                </label>
                <label className="flex items-center gap-3 min-h-touch cursor-pointer">
                    <input type="checkbox" checked={form.assistantEnabled ?? true} onChange={(e) => set("assistantEnabled", e.target.checked)} className="w-5 h-5" />
                    <span className="text-sm text-ink">{t("ai.assistant_enabled", { defaultValue: "AI 助手抽屉（检索+讨论+待确认写操作）" })}</span>
                </label>
                <label className="flex items-center gap-3 min-h-touch cursor-pointer">
                    <input type="checkbox" checked={form.imageEnabled ?? true} onChange={(e) => set("imageEnabled", e.target.checked)} className="w-5 h-5" />
                    <span className="text-sm text-ink">{t("ai.image_enabled", { defaultValue: "AI 生图（封面/文件管理，Flux 免费额度）" })}</span>
                </label>
                <div>
                    <label className={labelCls}>{t("ai.image_model", { defaultValue: "生图模型" })}</label>
                    <input className={inputCls} value={form.imageModel ?? "@cf/black-forest-labs/flux-1-schnell"} onChange={(e) => set("imageModel", e.target.value)} />
                </div>
                <div>
                    <label className={labelCls}>{t("ai.comment_mode", { defaultValue: "评论回复自动化" })}</label>
                    <select className={inputCls} value={form.commentMode ?? 1}
                        onChange={(e) => set("commentMode", Number(e.target.value))}>
                        <option value={0}>{t("ai.comment_mode_0", { defaultValue: "0 关闭" })}</option>
                        <option value={1}>{t("ai.comment_mode_1", { defaultValue: "1 草稿待审（推荐）" })}</option>
                        <option value={2}>{t("ai.comment_mode_2", { defaultValue: "2 白名单半自动" })}</option>
                        <option value={3}>{t("ai.comment_mode_3", { defaultValue: "3 全自动（慎用）" })}</option>
                    </select>
                    <p className={hintCls}>{t("ai.comment_mode_hint", { defaultValue: "AI 以独立身份回复，不冒充博主；待审草稿在下方队列或文章详情页确认发布。" })}</p>
                </div>
                {(form.commentMode ?? 1) === 2 && (
                    <div>
                        <label className={labelCls}>{t("ai.comment_keywords", { defaultValue: "半自动白名单关键词" })}</label>
                        <input className={inputCls} value={form.commentKeywords ?? ""}
                            onChange={(e) => set("commentKeywords", e.target.value)}
                            placeholder={t("ai.comment_keywords_ph", { defaultValue: "逗号分隔，空=不要求命中" })} />
                    </div>
                )}
                <label className="flex items-center gap-3 min-h-touch cursor-pointer">
                    <input type="checkbox" checked={form.summaryAuto} onChange={(e) => set("summaryAuto", e.target.checked)} className="w-5 h-5" />
                    <span className="text-sm text-ink">{t("ai.summary_auto", { defaultValue: "发文自动生成摘要（人工摘要不覆盖）" })}</span>
                </label>
                <div>
                    <label className={labelCls}>{t("ai.provider", { defaultValue: "Provider" })}</label>
                    <select className={inputCls} value={form.provider} onChange={(e) => set("provider", e.target.value)}>
                        <option value="workers-ai">Cloudflare Workers AI（免费额度）</option>
                        <option value="openai-compatible">OpenAI 兼容（外部 key）</option>
                    </select>
                </div>
                <div>
                    <label className={labelCls}>{t("ai.model", { defaultValue: "模型" })}</label>
                    <input className={inputCls} value={form.model} onChange={(e) => set("model", e.target.value)} />
                </div>
                {form.provider === "openai-compatible" && (
                    <>
                        <div>
                            <label className={labelCls}>Base URL</label>
                            <input className={inputCls} value={form.baseUrl} onChange={(e) => set("baseUrl", e.target.value)}
                                placeholder="https://open.bigmodel.cn/api/paas/v4" />
                            <p className={hintCls}>{t("ai.base_url_hint", { defaultValue: "仅 https，禁止内网地址。" })}</p>
                        </div>
                        <div>
                            <label className={labelCls}>API Key</label>
                            <input className={inputCls} type="password" autoComplete="new-password" value={apiKey}
                                onChange={(e) => setApiKey(e.target.value)}
                                placeholder={keyInfo.configured
                                    ? t("ai.key_configured", { defaultValue: "已配置（末 4 位 {{last4}}），留空不改", last4: keyInfo.last4 || "" })
                                    : t("ai.key_empty", { defaultValue: "未配置，加密保存只写不读" })} />
                            {keyInfo.configured && (
                                <button type="button" className="text-xs text-error mt-1 min-h-touch"
                                    onClick={() => run("clear", async () => {
                                        await aiFetch("/ai/settings", { method: "POST", body: JSON.stringify({ ...form, clearApiKey: true }) });
                                        setKeyInfo({ configured: false, last4: null });
                                    })}>
                                    {t("ai.key_clear", { defaultValue: "清除已保存的 key" })}
                                </button>
                            )}
                        </div>
                        <label className="flex items-center gap-3 min-h-touch cursor-pointer">
                            <input type="checkbox" checked={form.externalFreeTier} onChange={(e) => set("externalFreeTier", e.target.checked)} className="w-5 h-5" />
                            <span className="text-sm text-ink">{t("ai.external_free", { defaultValue: "外部 key 为免费额度（$0 预算下可用）" })}</span>
                        </label>
                    </>
                )}
                <div>
                    <label className={labelCls}>{t("ai.daily_limit", { defaultValue: "每日调用上限" })}</label>
                    <input className={inputCls} type="number" min={1} value={form.dailyLimit}
                        onChange={(e) => set("dailyLimit", Number(e.target.value))} />
                </div>
                <div>
                    <label className={labelCls}>{t("ai.budget", { defaultValue: "月预算硬上限（美元）" })}</label>
                    <input className={inputCls} type="number" min={0} step="0.5" value={form.budgetUsd}
                        onChange={(e) => set("budgetUsd", Number(e.target.value))} />
                </div>
            </div>

            <div className="flex flex-wrap gap-3">
                <button type="button" className={btnCls} disabled={!!busy} onClick={save}>
                    {t("ai.save", { defaultValue: "保存" })}
                </button>
                <button type="button" className={btnGhostCls} disabled={!!busy}
                    onClick={() => run("test", async () => {
                        // 测当前表单配置（体感批）：未保存的 provider/模型/
                        // Base URL/刚填的 key 都按表单测，测完不落库。
                        const data = await aiFetch("/ai/test", {
                            method: "POST",
                            body: JSON.stringify({
                                provider: form.provider, model: form.model,
                                baseUrl: form.baseUrl,
                                externalFreeTier: form.externalFreeTier,
                                ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
                            }),
                        });
                        showToast(t("ai.test_ok_current", {
                            defaultValue: "连接正常（{{model}}），延迟 {{ms}}ms",
                            model: data.model || form.model, ms: data.latencyMs,
                        }));
                        refreshAiStatus();
                        load();
                    })}>
                    {t("ai.test", { defaultValue: "测试连接" })}
                </button>
                <button type="button" className={btnGhostCls} disabled={!!busy}
                    onClick={() => run("batch", async () => {
                        const data = await aiFetch("/ai/summary/batch", { method: "POST", body: JSON.stringify({ limit: 50 }) });
                        showToast(t("ai.batch_queued", { defaultValue: "已入队 {{count}} 篇待补摘要", count: data.queued }));
                    })}>
                    {t("ai.batch", { defaultValue: "存量批量补摘要" })}
                </button>
            </div>
            <p className={hintCls}>
                {t("ai.test_current_hint", { defaultValue: "「测试连接」测的是当前表单配置（含未保存的模型与刚填的 key），不会自动保存；改完记得点保存。" })}
            </p>

            <div>
                <h3 className="text-base font-semibold text-ink">
                    {t("ai.comment_pending_title", { defaultValue: "待审 AI 回复草稿" })}
                    {pending.length > 0 && `（${pending.length}）`}
                </h3>
                {pendingError ? (
                    <p className="text-sm text-error flex items-center gap-2 flex-wrap mt-1" role="alert">
                        <span className="break-words">
                            {t("ai.comment_pending_failed", { defaultValue: "待审草稿加载失败" })}：{pendingError}
                        </span>
                        <button type="button" onClick={() => loadPending()}
                            className="min-h-touch px-2 text-ink-2 underline shrink-0">
                            {t("config.retry", { defaultValue: "重试" })}
                        </button>
                    </p>
                ) : pending.length === 0 ? (
                    <p className={hintCls}>{t("ai.comment_pending_empty", { defaultValue: "暂无待审草稿。" })}</p>
                ) : (
                    <div className="space-y-3 mt-3">
                        {pending.map((d) => (
                            <div key={d.id} className="rounded-lg border border-line-subtle p-3">
                                <p className="text-xs text-ink-3 break-words">
                                    {d.feedTitle} · {d.parentNickname}：{d.parentContent}
                                </p>
                                <textarea className={`${inputCls} mt-2`} rows={3}
                                    value={draftEdits[d.id] ?? d.content}
                                    onChange={(e) => setDraftEdits({ ...draftEdits, [d.id]: e.target.value })} />
                                <div className="flex gap-2 mt-2">
                                    <button type="button" className={btnCls} disabled={!!busy}
                                        onClick={() => run(`pub-${d.id}`, async () => {
                                            await aiFetch(`/ai/comment/pending/${d.id}/publish`, {
                                                method: "POST",
                                                body: JSON.stringify({ content: draftEdits[d.id] ?? d.content }),
                                            });
                                            showToast(t("ai.comment_published", { defaultValue: "AI 回复已发布" }));
                                            loadPending();
                                        })}>
                                        {t("ai.comment_publish", { defaultValue: "发布" })}
                                    </button>
                                    <button type="button" className={btnGhostCls} disabled={!!busy}
                                        onClick={() => run(`dis-${d.id}`, async () => {
                                            await aiFetch(`/ai/comment/pending/${d.id}/discard`, { method: "POST", body: "{}" });
                                            loadPending();
                                        })}>
                                        {t("ai.comment_discard", { defaultValue: "丢弃" })}
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </div>

            {usage && (
                <div>
                    <p className="text-sm text-ink">
                        {t("ai.usage_today", { defaultValue: "今日调用 {{calls}} 次，Neurons 估算 {{neurons}} / {{limit}}", calls: usage.calls, neurons: usage.neurons, limit: form.dailyNeurons })}
                    </p>
                    <div className="h-2 rounded-full bg-line-subtle mt-2 overflow-hidden">
                        <div className="h-full bg-brand" style={{ width: `${Math.min(100, (usage.neurons / Math.max(1, form.dailyNeurons)) * 100)}%` }} />
                    </div>
                </div>
            )}

            {recent.length > 0 && (
                <div className="overflow-x-auto">
                    <table className="w-full text-xs text-ink-3">
                        <thead><tr className="text-left">
                            <th className="py-1 pr-3">{t("ai.usage_feature", { defaultValue: "功能" })}</th>
                            <th className="py-1 pr-3">{t("ai.usage_model", { defaultValue: "模型" })}</th>
                            <th className="py-1 pr-3">{t("ai.usage_status", { defaultValue: "状态" })}</th>
                            <th className="py-1">{t("ai.usage_time", { defaultValue: "时间" })}</th>
                        </tr></thead>
                        <tbody>
                            {recent.slice(0, 20).map((r) => (
                                <tr key={r.id} className="border-t border-line-subtle">
                                    <td className="py-1 pr-3">{r.feature}</td>
                                    <td className="py-1 pr-3 break-all">{r.model}</td>
                                    <td className="py-1 pr-3">{r.status}{r.error ? `：${r.error}` : ""}</td>
                                    <td className="py-1">{r.createdAt ? formatDateTime(r.createdAt, i18n.language) : ""}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}
