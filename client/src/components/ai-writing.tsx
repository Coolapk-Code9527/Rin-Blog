// AI 写作优化抽屉（第2期）：润色/扩写/缩写/标题建议/标签建议。
// 结果永远先预览：主人点「接受替换」才由写作页写回编辑器，不接受不改原文。
// 窄屏底部 sheet、宽屏右侧抽屉；生成可取消（AbortController），可重新生成。
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { endpoint } from "../main";
import { headersWithAuth } from "../utils/auth";
import { useModalBodyLock, useModalKeyboard } from "../utils/modal-config";
import { AiQuotaHint } from "./ai-quota";
import { refreshAiStatus } from "../hooks/useAiStatus";

export type AiWritingAction = "polish" | "expand" | "shorten" | "title" | "tags";

export interface AiWritingRequest {
    action: AiWritingAction;
    /** 送给 AI 的文本（选区/全文/正文节选由写作页决定） */
    text: string;
    title: string;
    /** selection=选区替换 full=全文替换 article=标题/标签建议 */
    scope: "selection" | "full" | "article";
}

const ACTION_LABEL: Record<AiWritingAction, string> = {
    polish: "AI 润色", expand: "AI 扩写", shorten: "AI 缩写",
    title: "AI 标题建议", tags: "AI 标签建议",
};

export function AiWritingDrawer({ request, onClose, onAccept, onInsert, onApplyTitle, onApplyTags }: {
    request: AiWritingRequest | null;
    onClose: () => void;
    /** 接受替换：返回错误文案表示未写入（如原文已被改动），返回 null 表示已写入 */
    onAccept: (result: string) => string | null;
    onInsert?: (result: string) => string | null;
    onApplyTitle: (title: string) => void;
    onApplyTags: (tags: string[]) => void;
}) {
    const { t } = useTranslation();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [result, setResult] = useState("");
    const [suggestions, setSuggestions] = useState<string[]>([]);
    const [pickedTags, setPickedTags] = useState<Set<string>>(new Set());
    const abortRef = useRef<AbortController | null>(null);
    // 上一次请求对象：同一请求「重新生成」失败时保留旧结果（体感批），
    // 换了新请求（不同动作/选区）才清——旧结果绝不能替换新选区。
    const lastRequestRef = useRef<AiWritingRequest | null>(null);

    const generate = useCallback(async (req: AiWritingRequest) => {
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;
        const isRegenerate = lastRequestRef.current === req;
        lastRequestRef.current = req;
        setBusy(true); setError("");
        if (!isRegenerate) { setResult(""); setSuggestions([]); setPickedTags(new Set()); }
        try {
            const resp = await fetch(`${endpoint}/ai/writing/preview`, {
                method: "POST",
                headers: { "content-type": "application/json", ...headersWithAuth() },
                body: JSON.stringify({ action: req.action, text: req.text, title: req.title }),
                signal: controller.signal,
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok) throw new Error(data?.error || `HTTP ${resp.status}`);
            setResult(data.result || "");
            const sugg: string[] = Array.isArray(data.suggestions) ? data.suggestions : [];
            setSuggestions(sugg);
            if (req.action === "tags") setPickedTags(new Set(sugg));
            refreshAiStatus();
        } catch (e) {
            if ((e as Error)?.name !== "AbortError") {
                setError(e instanceof Error ? e.message : String(e));
                refreshAiStatus();
            }
        } finally {
            if (abortRef.current === controller) setBusy(false);
        }
    }, []);

    useEffect(() => {
        if (request) generate(request);
        return () => abortRef.current?.abort();
    }, [request, generate]);

    // 焦点管理（体感批）：Esc/Tab 陷阱/初始焦点落关闭钮/关闭恢复焦点
    useModalKeyboard(!!request, onClose);
    useModalBodyLock(!!request);

    if (!request) return null;
    const isSuggest = request.action === "title" || request.action === "tags";

    const accept = () => {
        const err = onAccept(result);
        if (err) setError(err); else onClose();
    };
    const insert = () => {
        if (!onInsert) return;
        const err = onInsert(result);
        if (err) setError(err); else onClose();
    };

    // Portal 到 body + z-modal（小修批）：原 z-50 低于顶栏（10050），
    // 标题/关闭被压；嵌在写作页毛玻璃容器里 fixed 还会被劫持/裁切，
    // 与 ai-image/ai-assistant 同口径。
    return createPortal(
        <div className="fixed inset-0 z-modal" role="dialog" aria-modal="true"
            aria-label={t(`ai.writing_${request.action}`, { defaultValue: ACTION_LABEL[request.action] })}>
            <button type="button" aria-hidden="true" tabIndex={-1} data-focus-skip onClick={onClose}
                className="absolute inset-0 bg-black/40 cursor-default" />
            <aside className="absolute inset-x-0 bottom-0 max-h-[85dvh] sm:inset-x-auto sm:right-0 sm:top-0 sm:bottom-0 sm:max-h-none sm:w-[min(92vw,480px)] overflow-y-auto custom-scrollbar rounded-t-2xl sm:rounded-none bg-surface border-t sm:border-t-0 sm:border-l border-line-subtle shadow-enhanced-lg p-4 flex flex-col gap-3">
                <div className="flex items-center gap-2">
                    <i className="ri-sparkling-line text-brand-text" aria-hidden="true"></i>
                    <h2 className="text-base font-semibold text-ink">
                        {t(`ai.writing_${request.action}`, { defaultValue: ACTION_LABEL[request.action] })}
                    </h2>
                    <span className="text-xs text-ink-3">
                        {request.scope === "selection"
                            ? t("ai.writing_scope_selection", { defaultValue: "选区" })
                            : request.scope === "full"
                                ? t("ai.writing_scope_full", { defaultValue: "全文" })
                                : t("ai.writing_scope_article", { defaultValue: "整篇" })}
                        {` · ${request.text.length} ${t("ai.writing_chars", { defaultValue: "字" })}`}
                    </span>
                    <button type="button" onClick={onClose} data-autofocus aria-label={t("close", { defaultValue: "关闭" })}
                        className="ml-auto min-w-touch min-h-touch flex items-center justify-center rounded-lg text-ink-3 hover:bg-brand/10 hover:text-brand-text">
                        <i className="ri-close-line" aria-hidden="true"></i>
                    </button>
                </div>

                {!isSuggest && (
                    <details className="rounded-lg border border-line-subtle px-3 py-2">
                        <summary className="text-xs text-ink-3 cursor-pointer min-h-touch flex items-center">
                            {t("ai.writing_original", { defaultValue: "原文" })}
                        </summary>
                        <pre className="whitespace-pre-wrap break-words text-sm text-ink-2 max-h-40 overflow-y-auto custom-scrollbar">{request.text}</pre>
                    </details>
                )}

                {busy && (
                    <p className="text-sm text-ink-3 flex items-center gap-2 py-6 justify-center" role="status">
                        <i className="ri-loader-4-line animate-spin" aria-hidden="true"></i>
                        {t("ai.generating", { defaultValue: "生成中…" })}
                    </p>
                )}
                {error && (
                    <p className="text-sm text-error" role="alert">
                        {error}
                        {(result || suggestions.length > 0) && (
                            <span className="block text-ink-3 mt-0.5">
                                {t("ai.writing_kept_previous", { defaultValue: "已保留上一次结果，可继续接受或重新生成。" })}
                            </span>
                        )}
                    </p>
                )}
                <AiQuotaHint />

                {isSuggest && request.action === "title" && suggestions.length > 0 && (
                    <ul className="flex flex-col gap-2">
                        {suggestions.map((s) => (
                            <li key={s}>
                                <button type="button" onClick={() => { onApplyTitle(s); onClose(); }}
                                    className="w-full min-h-touch text-left px-3 py-2 rounded-lg border border-line-subtle text-sm text-ink hover:border-brand hover:bg-brand/5 transition-colors">
                                    {s}
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
                {isSuggest && request.action === "tags" && suggestions.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                        {suggestions.map((s) => {
                            const picked = pickedTags.has(s);
                            return (
                                <button key={s} type="button" aria-pressed={picked}
                                    onClick={() => setPickedTags((prev) => {
                                        const next = new Set(prev);
                                        if (next.has(s)) next.delete(s); else next.add(s);
                                        return next;
                                    })}
                                    className={`min-h-touch px-3 rounded-lg text-sm border transition-colors ${picked
                                        ? "bg-brand text-white border-brand"
                                        : "border-line-subtle text-ink-2 hover:border-brand"}`}>
                                    {s}
                                </button>
                            );
                        })}
                    </div>
                )}
                {!isSuggest && result && (
                    <label className="flex flex-col gap-1">
                        <span className="text-xs text-ink-3">
                            {t("ai.writing_result_hint", { defaultValue: "结果（可直接编辑，接受才替换原文）" })}
                        </span>
                        <textarea value={result} onChange={(e) => setResult(e.target.value)}
                            rows={12}
                            className="w-full rounded-lg border border-line-subtle bg-transparent px-3 py-2 text-sm leading-relaxed text-ink outline-none focus:border-brand resize-y" />
                    </label>
                )}

                <div className="mt-auto flex flex-wrap gap-2 pt-1">
                    {busy ? (
                        <button type="button" onClick={() => abortRef.current?.abort()}
                            className="min-h-touch rounded-lg px-4 text-sm border border-line-subtle text-ink">
                            {t("ai.writing_cancel", { defaultValue: "取消生成" })}
                        </button>
                    ) : (
                        <button type="button" onClick={() => generate(request)}
                            className="min-h-touch rounded-lg px-4 text-sm border border-line-subtle text-ink">
                            {t("ai.writing_regenerate", { defaultValue: "重新生成" })}
                        </button>
                    )}
                    <button type="button" onClick={onClose}
                        className="min-h-touch rounded-lg px-4 text-sm border border-line-subtle text-ink">
                        {t("ai.writing_discard", { defaultValue: "放弃" })}
                    </button>
                    {!busy && request.action === "tags" && suggestions.length > 0 && (
                        <button type="button" disabled={pickedTags.size === 0}
                            onClick={() => { onApplyTags([...pickedTags]); onClose(); }}
                            className="ml-auto min-h-touch rounded-lg px-4 text-sm font-medium bg-brand text-white disabled:opacity-50">
                            {t("ai.writing_apply_tags", { defaultValue: "加入标签" })}
                        </button>
                    )}
                    {!busy && !isSuggest && result && (
                        <>
                            {onInsert && request.scope === "selection" && (
                                <button type="button" onClick={insert}
                                    className="ml-auto min-h-touch rounded-lg px-4 text-sm border border-brand text-brand-text">
                                    {t("ai.writing_insert", { defaultValue: "插入选区后" })}
                                </button>
                            )}
                            <button type="button" onClick={accept}
                                className={`${onInsert && request.scope === "selection" ? "" : "ml-auto"} min-h-touch rounded-lg px-4 text-sm font-medium bg-brand text-white`}>
                                {t("ai.writing_accept", { defaultValue: "接受替换" })}
                            </button>
                        </>
                    )}
                </div>
            </aside>
        </div>,
        document.body,
    );
}
