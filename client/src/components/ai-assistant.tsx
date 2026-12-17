// AI 助手抽屉（B期）：管理员专属，顶栏头像菜单/移动菜单唤起。
// 日常讨论 + 只读检索（文章/文件/评论/统计）+ 待确认写操作：助手提出的
// 写操作生成动作卡（pending），主人确认后才执行，高危需二次确认，
// 已执行可撤销。打开抽屉拉取 pending 卡置于消息区顶部（刷新不丢）；
// 卡状态单状态源（actionsById），顶部与消息下两处渲染同步更新。
// 会话服务端存档可续聊。窄屏全屏 sheet、宽屏右侧抽屉，Portal 到 body
// 避开毛玻璃容器的 fixed 劫持（生图弹窗同款教训）。
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useLocation } from "wouter";
import { endpoint } from "../main";
import { headersWithAuth } from "../utils/auth";
import { useModalBodyLock, useModalKeyboard } from "../utils/modal-config";
import { AiQuotaHint } from "./ai-quota";
import { refreshAiStatus } from "../hooks/useAiStatus";

interface ToolTrace { name: string; args: Record<string, unknown>; summary: string }
type ActionStatus = "pending" | "executed" | "rejected" | "failed" | "undone" | "expired";
interface SettingChange {
    key: string; label: string; danger?: string; effect?: string;
    beforeEffective?: unknown; after?: unknown;
}
interface AiAction {
    id: string | number;
    kind: string;
    title: string;
    summary: string;
    danger: "normal" | "high";
    status: ActionStatus;
    createdAt?: string;
    expiresAt?: string;
    result?: unknown;
    error?: string | null;
    payload?: { changes?: SettingChange[] } | null;
}
interface Msg { role: "user" | "assistant"; content: string; toolCalls?: ToolTrace[]; actionIds?: string[] }
interface Conv { id: number; title: string; updatedAt: string }

import { OPEN_AI_ASSISTANT_EVENT } from "../utils/ai-assistant-event";

async function aiFetch(path: string, init?: RequestInit) {
    const resp = await fetch(`${endpoint}${path}`, {
        ...init,
        headers: { "content-type": "application/json", ...headersWithAuth(), ...(init?.headers || {}) },
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
        // 错误响应可能带最新动作卡（如已过期），挂到异常上供调用方同步状态
        const err = new Error(data?.error || `HTTP ${resp.status}`) as Error & { data?: any };
        err.data = data;
        throw err;
    }
    return data;
}

const ACTION_STATUSES: ActionStatus[] = ["pending", "executed", "rejected", "failed", "undone", "expired"];

function normalizeAction(raw: any): AiAction | null {
    if (!raw || raw.id === undefined || raw.id === null) return null;
    return {
        id: raw.id,
        kind: String(raw.kind ?? ""),
        title: String(raw.title ?? ""),
        summary: String(raw.summary ?? ""),
        danger: raw.danger === "high" ? "high" : "normal",
        status: ACTION_STATUSES.includes(raw.status) ? raw.status : "pending",
        createdAt: raw.createdAt,
        expiresAt: raw.expiresAt,
        result: raw.result,
        error: raw.error ?? null,
        payload: raw.payload ?? raw.payloadPreview ?? null,
    };
}

// 响应形状兼容：{action:{...}} 或卡本身；无卡返回 null，调用方按操作结果兜底
function extractAction(data: any): AiAction | null {
    return normalizeAction(data?.action ?? data);
}

function resultText(result: unknown): string {
    if (result === undefined || result === null || result === "") return "";
    if (typeof result === "string") return result;
    if (typeof result === "object") {
        const r = result as Record<string, unknown>;
        for (const key of ["message", "summary", "title"]) {
            if (typeof r[key] === "string" && r[key]) return r[key] as string;
        }
        try { return JSON.stringify(result); } catch { return ""; }
    }
    return String(result);
}

export function AiAssistant() {
    const { t, i18n } = useTranslation();
    const [location] = useLocation();
    const [open, setOpen] = useState(false);
    const [messages, setMessages] = useState<Msg[]>([]);
    const [conversationId, setConversationId] = useState<number | null>(null);
    const [conversations, setConversations] = useState<Conv[]>([]);
    const [showHistory, setShowHistory] = useState(false);
    const [historyError, setHistoryError] = useState("");
    const [input, setInput] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    // 动作卡单状态源：顶部 pending 列表与消息下卡片都按 id 从这里取，天然同步
    const [actionsById, setActionsById] = useState<Record<string, AiAction>>({});
    const [pendingActionIds, setPendingActionIds] = useState<string[]>([]);
    const [pendingError, setPendingError] = useState("");
    const [busyActionIds, setBusyActionIds] = useState<Record<string, boolean>>({});
    const [actionErrors, setActionErrors] = useState<Record<string, string>>({});
    // 高危二次确认态：`${id}:confirm` / `${id}:undo`，首次点击只进入此态不发请求
    const [dangerConfirmKey, setDangerConfirmKey] = useState<string | null>(null);
    const abortRef = useRef<AbortController | null>(null);
    const scrollRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const onOpen = () => setOpen(true);
        window.addEventListener(OPEN_AI_ASSISTANT_EVENT, onOpen);
        return () => window.removeEventListener(OPEN_AI_ASSISTANT_EVENT, onOpen);
    }, []);

    // 焦点管理（体感批）：Esc 关闭、Tab 陷阱、初始焦点落输入框
    // （data-autofocus）、关闭后焦点还给打开抽屉的按钮；锁背景滚动。
    useModalKeyboard(open, useCallback(() => setOpen(false), []));
    useModalBodyLock(open);

    // 只在新消息/思考态变化时滚到底；打开抽屉不滚，顶部 pending 卡保持可见
    useEffect(() => {
        scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
    }, [messages, busy]);

    const mergeActions = useCallback((list: AiAction[]) => {
        if (list.length === 0) return;
        setActionsById((prev) => {
            const next = { ...prev };
            for (const a of list) next[String(a.id)] = { ...next[String(a.id)], ...a };
            return next;
        });
    }, []);

    // 把一批卡登记进状态源，并把其中 pending 的并入顶部列表（去重保序）
    const registerActions = useCallback((rawList: any): string[] => {
        const list = (Array.isArray(rawList) ? rawList : [])
            .map(normalizeAction).filter((a): a is AiAction => a !== null);
        mergeActions(list);
        const pendingIds = list.filter((a) => a.status === "pending").map((a) => String(a.id));
        if (pendingIds.length > 0) {
            setPendingActionIds((prev) => [...prev, ...pendingIds.filter((id) => !prev.includes(id))]);
        }
        return list.map((a) => String(a.id));
    }, [mergeActions]);

    const loadConversations = useCallback(async () => {
        try {
            const data = await aiFetch("/ai/chat/conversations");
            setConversations(data.conversations || []);
            setHistoryError("");
        } catch (e) {
            // 静默失败改显式提示（体感批）：旧版吞掉错误，历史面板
            // 显示「暂无历史会话」，看起来像会话全丢了。
            setHistoryError(e instanceof Error ? e.message : String(e));
        }
    }, []);

    const loadPendingActions = useCallback(async () => {
        try {
            const data = await aiFetch("/ai/actions?status=pending");
            const list = (Array.isArray(data?.actions) ? data.actions : Array.isArray(data) ? data : [])
                .map(normalizeAction).filter((a: AiAction | null): a is AiAction => a !== null);
            mergeActions(list);
            // 以服务端 pending 为准重建顶部列表：刷新/重开不丢，已处理的自然消失
            setPendingActionIds(list.map((a: AiAction) => String(a.id)));
            setPendingError("");
        } catch (e) {
            setPendingError(e instanceof Error ? e.message : String(e));
        }
    }, [mergeActions]);

    useEffect(() => {
        if (open) { loadConversations(); loadPendingActions(); }
    }, [open, loadConversations, loadPendingActions]);

    const performAction = async (action: AiAction, op: "confirm" | "reject" | "undo") => {
        const id = String(action.id);
        if (busyActionIds[id]) return;
        const key = `${id}:${op}`;
        // 高危首次点击只进二次确认态；再次点击才带 confirmDanger=true 发请求
        if (op !== "reject" && action.danger === "high" && dangerConfirmKey !== key) {
            setDangerConfirmKey(key);
            return;
        }
        setBusyActionIds((prev) => ({ ...prev, [id]: true }));
        setActionErrors((prev) => ({ ...prev, [id]: "" }));
        setDangerConfirmKey(null);
        try {
            const data = await aiFetch(`/ai/actions/${encodeURIComponent(id)}/${op}`, {
                method: "POST",
                body: JSON.stringify(op === "reject" ? {} : { confirmDanger: action.danger === "high" }),
            });
            const updated = extractAction(data);
            if (updated) {
                mergeActions([updated]);
            } else {
                const fallback: ActionStatus = op === "confirm" ? "executed" : op === "reject" ? "rejected" : "undone";
                mergeActions([{ ...action, status: fallback, error: null }]);
            }
        } catch (e) {
            const returned = extractAction((e as { data?: any })?.data);
            if (returned) mergeActions([returned]);
            setActionErrors((prev) => ({
                ...prev, [id]: e instanceof Error ? e.message : String(e),
            }));
        } finally {
            setBusyActionIds((prev) => ({ ...prev, [id]: false }));
        }
    };

    // 页面上下文：详情页带文章 id、文件页带目录，让「这篇」可指代
    const feedMatch = location.match(/^\/feed\/(\d+)/);
    const context = {
        path: location,
        ...(feedMatch ? { feedId: Number(feedMatch[1]) } : {}),
        ...(location.startsWith("/files") ? { parentPath: "/" } : {}),
    };
    const contextLabel = feedMatch
        ? t("ai.assistant_ctx_article", { defaultValue: "当前文章" }) + ` #${feedMatch[1]}`
        : location.startsWith("/writing")
            ? t("ai.assistant_ctx_writing", { defaultValue: "写作页" })
            : location.startsWith("/files")
                ? t("ai.assistant_ctx_files", { defaultValue: "文件管理" })
                : null;

    const send = async (text: string) => {
        const message = text.trim();
        if (!message || busy) return;
        setInput(""); setError("");
        setMessages((prev) => [...prev, { role: "user", content: message }]);
        setBusy(true);
        const controller = new AbortController();
        abortRef.current = controller;
        try {
            const resp = await fetch(`${endpoint}/ai/chat`, {
                method: "POST",
                headers: { "content-type": "application/json", ...headersWithAuth() },
                body: JSON.stringify({
                    message, context,
                    ...(conversationId ? { conversationId } : {}),
                }),
                signal: controller.signal,
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok) throw new Error(data?.error || `HTTP ${resp.status}`);
            setConversationId(data.conversationId ?? conversationId);
            const actionIds = registerActions(data.actions);
            setMessages((prev) => [...prev, {
                role: "assistant", content: data.reply || "",
                toolCalls: data.toolCalls || [], actionIds,
            }]);
            loadConversations();
            refreshAiStatus();
        } catch (e) {
            if ((e as Error)?.name !== "AbortError") {
                setError(e instanceof Error ? e.message : String(e));
                // 发送失败把原文还回输入框（未被新输入占用时），
                // 不用凭记忆重打一遍；消息气泡保留作上下文。
                setInput((prev) => prev || message);
                refreshAiStatus();
            }
        } finally {
            if (abortRef.current === controller) setBusy(false);
        }
    };

    const newConversation = () => {
        abortRef.current?.abort();
        setConversationId(null); setMessages([]); setError(""); setShowHistory(false);
    };
    const openConversation = async (id: number) => {
        try {
            const data = await aiFetch(`/ai/chat/conversations/${id}`);
            setConversationId(id);
            setMessages((data.messages || []).map((m: any) => ({
                role: m.role, content: m.content, toolCalls: m.toolCalls || [],
                actionIds: registerActions(m.actions),
            })));
            setShowHistory(false); setError("");
        } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    };
    const deleteConversation = async (id: number) => {
        try {
            await aiFetch(`/ai/chat/conversations/${id}`, { method: "DELETE" });
            if (id === conversationId) newConversation();
            loadConversations();
        } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    };

    const statusLabel = (status: ActionStatus) => t(`ai.action_status_${status}`, {
        defaultValue: {
            pending: "待确认", executed: "已执行", rejected: "已拒绝",
            failed: "执行失败", undone: "已撤销", expired: "已过期",
        }[status],
    });

    const renderActionCard = (action: AiAction) => {
        const id = String(action.id);
        const actionBusy = !!busyActionIds[id];
        const confirmArmed = dangerConfirmKey === `${id}:confirm`;
        const undoArmed = dangerConfirmKey === `${id}:undo`;
        const cardError = actionErrors[id] || action.error || "";
        const result = resultText(action.result);
        const expires = action.status === "pending" && action.expiresAt
            ? new Date(action.expiresAt) : null;
        const btnBase = "min-h-touch px-3 rounded-lg text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed";
        return (
            <div key={id} data-action-id={id} aria-busy={actionBusy}
                className={`w-full rounded-xl border px-3 py-2.5 bg-surface ${
                    action.danger === "high" ? "border-error/40" : "border-line-subtle"}`}>
                <div className="flex items-start gap-2 flex-wrap">
                    <p className="flex-1 min-w-0 text-sm font-semibold text-ink break-words">{action.title}</p>
                    {action.danger === "high" && (
                        <span className="shrink-0 text-xs px-2 py-0.5 rounded-full bg-error/10 text-error-text border border-error/30">
                            {t("ai.action_high_danger", { defaultValue: "高危" })}
                        </span>
                    )}
                    <span className={`shrink-0 text-xs px-2 py-0.5 rounded-full border ${
                        action.status === "pending"
                            ? "bg-warning/10 text-warning-text border-warning/30"
                            : action.status === "failed" || action.status === "expired"
                                ? "bg-error/10 text-error-text border-error/30"
                                : "border-line-subtle text-ink-3"}`}>
                        {statusLabel(action.status)}
                    </span>
                </div>
                {action.summary && (
                    <p className="mt-1 text-sm text-ink-2 leading-relaxed whitespace-pre-wrap break-words">
                        {action.summary}
                    </p>
                )}
                {action.kind === "update_settings" && Array.isArray(action.payload?.changes) && (
                    <ul className="mt-2 space-y-1.5" aria-label={t("ai.action_settings_diff", { defaultValue: "设置变更明细" })}>
                        {action.payload.changes.map((c) => {
                            const fmt = (v: unknown) => v === true ? t("ai.action_settings_on", { defaultValue: "开" })
                                : v === false ? t("ai.action_settings_off", { defaultValue: "关" })
                                : v === "" || v === null || v === undefined
                                    ? t("ai.action_settings_empty", { defaultValue: "（空）" })
                                    : String(v);
                            const after = typeof c.after === "string" ? c.after : "";
                            const isImage = (c.key === "background.url" || c.key === "author.avatar")
                                && /^https?:\/\//.test(after);
                            return (
                                <li key={c.key} className="rounded-lg border border-line-subtle px-2.5 py-1.5 text-sm">
                                    <span className="font-medium text-ink">{c.label}</span>
                                    {c.danger === "high" && (
                                        <span className="ml-1.5 text-xs px-1.5 py-0.5 rounded-full bg-error/10 text-error-text border border-error/30">
                                            {t("ai.action_high_danger", { defaultValue: "高危" })}
                                        </span>
                                    )}
                                    <span className="block mt-0.5 text-ink-2 break-words">
                                        {fmt(c.beforeEffective)} → <span className="text-ink font-medium">{fmt(c.after)}</span>
                                    </span>
                                    {isImage && (
                                        <img src={after} alt={c.label} loading="lazy"
                                            className="mt-1.5 max-h-32 w-auto rounded-lg border border-line-subtle object-cover" />
                                    )}
                                    {c.key === "music.url" && /^https?:\/\//.test(after) && (
                                        <a href={after} target="_blank" rel="noreferrer"
                                            className="mt-1 inline-block text-brand-text underline break-all">
                                            {t("ai.action_settings_preview_audio", { defaultValue: "试听新音乐链接" })}
                                        </a>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                )}
                {expires && !Number.isNaN(expires.getTime()) && (
                    <p className="mt-1 text-xs text-ink-3">
                        {t("ai.action_expires", {
                            defaultValue: "有效期至 {{time}}",
                            time: expires.toLocaleString(i18n.language),
                        })}
                    </p>
                )}
                {result && (
                    <p className="mt-1 text-xs text-ink-3 break-words whitespace-pre-wrap">
                        {t("ai.action_result", { defaultValue: "执行结果" })}：{result}
                    </p>
                )}
                {cardError && <p className="mt-1 text-sm text-error break-words" role="alert">{cardError}</p>}
                {(confirmArmed || undoArmed) && (
                    <p className="mt-2 rounded-lg bg-warning/10 border border-warning/30 px-2.5 py-2 text-sm text-warning-text" role="alert">
                        {confirmArmed
                            ? t("ai.action_confirm_danger_warning", {
                                defaultValue: "这是高危操作，执行后可能难以恢复。请核对标题与摘要，再次确认后才会执行。",
                            })
                            : t("ai.action_undo_danger_warning", {
                                defaultValue: "这是高危操作，撤销同样可能影响现有内容。请核对后再次确认撤销。",
                            })}
                    </p>
                )}
                {(action.status === "pending" || action.status === "executed") && (
                    <div className="mt-2 flex items-center gap-2 flex-wrap">
                        {action.status === "pending" && (
                            <>
                                <button type="button" disabled={actionBusy}
                                    onClick={() => performAction(action, "confirm")}
                                    className={`${btnBase} text-white ${confirmArmed ? "bg-error" : "bg-brand"}`}>
                                    {confirmArmed
                                        ? t("ai.action_confirm_again", { defaultValue: "再次确认执行" })
                                        : t("ai.action_confirm", { defaultValue: "确认执行" })}
                                </button>
                                <button type="button" disabled={actionBusy}
                                    onClick={() => performAction(action, "reject")}
                                    className={`${btnBase} border border-line-subtle text-ink-2 hover:text-error-text`}>
                                    {t("ai.action_reject", { defaultValue: "拒绝" })}
                                </button>
                            </>
                        )}
                        {action.status === "executed" && (
                            <button type="button" disabled={actionBusy}
                                onClick={() => performAction(action, "undo")}
                                className={`${btnBase} ${undoArmed
                                    ? "bg-error text-white"
                                    : "border border-line-subtle text-ink-2 hover:text-brand-text"}`}>
                                {undoArmed
                                    ? t("ai.action_undo_again", { defaultValue: "再次确认撤销" })
                                    : t("ai.action_undo", { defaultValue: "撤销" })}
                            </button>
                        )}
                        {(confirmArmed || undoArmed) && (
                            <button type="button" disabled={actionBusy}
                                onClick={() => setDangerConfirmKey(null)}
                                className={`${btnBase} text-ink-2 underline`}>
                                {t("ai.writing_cancel", { defaultValue: "取消" })}
                            </button>
                        )}
                        {actionBusy && (
                            <span className="text-sm text-ink-3 flex items-center gap-1" role="status">
                                <i className="ri-loader-4-line animate-spin" aria-hidden="true"></i>
                                {t("ai.action_processing", { defaultValue: "处理中…" })}
                            </span>
                        )}
                    </div>
                )}
            </div>
        );
    };

    if (!open) return null;
    const chips = [
        t("ai.assistant_chip_recent", { defaultValue: "最近写了什么？" }),
        t("ai.assistant_chip_unreferenced", { defaultValue: "哪些文件没被引用？" }),
        t("ai.assistant_chip_pending", { defaultValue: "待审评论有哪些？" }),
        t("ai.assistant_chip_stats", { defaultValue: "博客现在什么情况？" }),
    ];
    const pendingCards = pendingActionIds
        .map((id) => actionsById[id]).filter((a): a is AiAction => !!a);
    const pendingCount = pendingCards.filter((a) => a.status === "pending").length;

    return createPortal(
        <div className="fixed inset-0 z-modal" role="dialog" aria-modal="true"
            aria-label={t("ai.assistant_title", { defaultValue: "AI 助手" })}>
            <button type="button" aria-hidden="true" tabIndex={-1} data-focus-skip
                onClick={() => setOpen(false)} className="absolute inset-0 bg-black/40 cursor-default" />
            <aside className="absolute inset-0 sm:inset-y-0 sm:left-auto sm:right-0 sm:w-[min(92vw,480px)] glass-layer-3 !border-y-0 !border-r-0 shadow-enhanced-lg flex flex-col">
                <div className="flex items-center gap-2 px-4 py-3 border-b border-line-subtle">
                    <i className="ri-sparkling-line text-brand-text" aria-hidden="true"></i>
                    <h2 className="text-base font-semibold text-ink">
                        {t("ai.assistant_title", { defaultValue: "AI 助手" })}
                    </h2>
                    <span className="text-xs px-2 py-0.5 rounded-full border border-warning/30 bg-warning/10 text-warning-text whitespace-nowrap">
                        {t("ai.action_badge", { defaultValue: "写操作待确认" })}
                    </span>
                    {contextLabel && (
                        <span className="text-xs px-2 py-0.5 rounded-full bg-brand/10 text-brand-text truncate max-w-[10rem]">
                            {contextLabel}
                        </span>
                    )}
                    <div className="ml-auto flex items-center">
                        <button type="button" onClick={() => setShowHistory((v) => !v)}
                            aria-label={t("ai.assistant_history", { defaultValue: "历史会话" })}
                            className="min-w-touch min-h-touch flex items-center justify-center rounded-lg text-ink-3 hover:bg-brand/10 hover:text-brand-text">
                            <i className="ri-history-line" aria-hidden="true"></i>
                        </button>
                        <button type="button" onClick={newConversation}
                            aria-label={t("ai.assistant_new", { defaultValue: "新会话" })}
                            className="min-w-touch min-h-touch flex items-center justify-center rounded-lg text-ink-3 hover:bg-brand/10 hover:text-brand-text">
                            <i className="ri-add-line" aria-hidden="true"></i>
                        </button>
                        <button type="button" onClick={() => setOpen(false)}
                            aria-label={t("close", { defaultValue: "关闭" })}
                            className="min-w-touch min-h-touch flex items-center justify-center rounded-lg text-ink-3 hover:bg-brand/10 hover:text-brand-text">
                            <i className="ri-close-line" aria-hidden="true"></i>
                        </button>
                    </div>
                </div>

                {showHistory && (
                    <ul className="border-b border-line-subtle max-h-56 overflow-y-auto custom-scrollbar">
                        {historyError && (
                            <li className="px-4 py-3 text-sm text-error flex items-center gap-2 flex-wrap" role="alert">
                                <span className="break-words">
                                    {t("ai.assistant_history_failed", { defaultValue: "历史会话加载失败" })}：{historyError}
                                </span>
                                <button type="button" onClick={() => loadConversations()}
                                    className="min-h-touch px-2 text-ink-2 underline shrink-0">
                                    {t("config.retry", { defaultValue: "重试" })}
                                </button>
                            </li>
                        )}
                        {!historyError && conversations.length === 0 && (
                            <li className="px-4 py-3 text-sm text-ink-3">
                                {t("ai.assistant_no_history", { defaultValue: "暂无历史会话" })}
                            </li>
                        )}
                        {conversations.map((c) => (
                            <li key={c.id} className="flex items-center gap-1 px-2">
                                <button type="button" onClick={() => openConversation(c.id)}
                                    className="flex-1 min-w-0 min-h-touch text-left px-2 text-sm text-ink truncate hover:text-brand-text">
                                    {c.title || `#${c.id}`}
                                </button>
                                <button type="button" onClick={() => deleteConversation(c.id)}
                                    aria-label={t("ai.assistant_delete", { defaultValue: "删除会话" })}
                                    className="min-w-touch min-h-touch flex items-center justify-center rounded-lg text-ink-3 hover:text-error-text">
                                    <i className="ri-delete-bin-line" aria-hidden="true"></i>
                                </button>
                            </li>
                        ))}
                    </ul>
                )}

                <div ref={scrollRef} className="flex-1 overflow-y-auto custom-scrollbar px-4 py-3 flex flex-col gap-3">
                    {(pendingCards.length > 0 || pendingError) && (
                        <section aria-label={t("ai.action_pending_title", { defaultValue: "待确认操作" })}
                            className="flex flex-col gap-2">
                            <h3 className="text-sm font-semibold text-ink flex items-center gap-1.5">
                                <i className="ri-shield-check-line text-warning-text" aria-hidden="true"></i>
                                {t("ai.action_pending_title", { defaultValue: "待确认操作" })}
                                {pendingCount > 0 && (
                                    <span className="text-xs px-1.5 py-0.5 rounded-full bg-warning/10 text-warning-text border border-warning/30">
                                        {pendingCount}
                                    </span>
                                )}
                            </h3>
                            {pendingError && (
                                <p className="text-sm text-error flex items-center gap-2 flex-wrap" role="alert">
                                    <span className="break-words">
                                        {t("ai.action_pending_failed", { defaultValue: "待确认操作加载失败" })}：{pendingError}
                                    </span>
                                    <button type="button" onClick={() => loadPendingActions()}
                                        className="min-h-touch px-2 text-ink-2 underline shrink-0">
                                        {t("config.retry", { defaultValue: "重试" })}
                                    </button>
                                </p>
                            )}
                            {pendingCards.map((a) => renderActionCard(a))}
                        </section>
                    )}
                    {messages.length === 0 && (
                        <div className="m-auto text-center flex flex-col items-center gap-3 px-2">
                            <p className="text-sm text-ink-3 leading-relaxed">
                                {t("ai.assistant_hint", {
                                    defaultValue: "可以日常讨论，也可以让我查文章、文件、评论与统计。写操作会先生成待确认卡片，你确认后才执行，高危操作需二次确认。",
                                })}
                            </p>
                            <div className="flex flex-wrap justify-center gap-2">
                                {chips.map((chip) => (
                                    <button key={chip} type="button" onClick={() => send(chip)}
                                        className="min-h-touch px-3 rounded-full border border-line-subtle text-sm text-ink-2 hover:border-brand hover:text-brand-text transition-colors">
                                        {chip}
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}
                    {messages.map((m, i) => (
                        <div key={i} className={m.role === "user" ? "self-end max-w-[88%]" : "self-start max-w-[94%] w-full"}>
                            {m.toolCalls && m.toolCalls.length > 0 && (
                                <ul className="mb-1 flex flex-col gap-0.5">
                                    {m.toolCalls.map((tc, j) => (
                                        <li key={j} className="text-xs text-ink-3 flex items-center gap-1">
                                            <i className="ri-search-line" aria-hidden="true"></i>
                                            <span className="font-mono">{tc.name}</span>
                                            <span>· {tc.summary}</span>
                                        </li>
                                    ))}
                                </ul>
                            )}
                            <div className={`whitespace-pre-wrap break-words text-sm leading-relaxed rounded-2xl px-3 py-2 ${
                                m.role === "user"
                                    ? "bg-brand text-white rounded-br-md"
                                    : "bg-surface-secondary text-ink rounded-bl-md border border-line-subtle"
                            }`}>
                                {m.content}
                            </div>
                            {m.actionIds && m.actionIds.length > 0 && (
                                <div className="mt-2 flex flex-col gap-2">
                                    {m.actionIds
                                        .map((id) => actionsById[id])
                                        .filter((a): a is AiAction => !!a)
                                        .map((a) => renderActionCard(a))}
                                </div>
                            )}
                        </div>
                    ))}
                    {busy && (
                        <p className="text-sm text-ink-3 flex items-center gap-2" role="status">
                            <i className="ri-loader-4-line animate-spin" aria-hidden="true"></i>
                            {t("ai.assistant_thinking", { defaultValue: "思考/查询中…" })}
                            <button type="button" onClick={() => abortRef.current?.abort()}
                                className="min-h-touch px-2 text-ink-2 underline">
                                {t("ai.writing_cancel", { defaultValue: "取消" })}
                            </button>
                        </p>
                    )}
                    {error && <p className="text-sm text-error" role="alert">{error}</p>}
                </div>

                <div className="border-t border-line-subtle px-3 pt-2">
                    <AiQuotaHint />
                </div>
                <form className="p-3 pt-1.5 flex items-end gap-2"
                    onSubmit={(e) => { e.preventDefault(); send(input); }}>
                    <textarea value={input} onChange={(e) => setInput(e.target.value)} data-autofocus
                        onKeyDown={(e) => {
                            // IME 组字中回车是选词确认，不发送（小修批）
                            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) { e.preventDefault(); send(input); }
                        }}
                        rows={2} maxLength={4000}
                        placeholder={t("ai.assistant_placeholder", { defaultValue: "聊聊、查数据，或让我提出待确认的操作…" })}
                        className="flex-1 min-w-0 rounded-lg border border-line-subtle bg-transparent px-3 py-2 text-sm text-ink outline-none focus:border-brand resize-none" />
                    <button type="submit" disabled={busy || !input.trim()}
                        className="min-h-touch shrink-0 rounded-lg px-4 text-sm font-medium bg-brand text-white disabled:opacity-50">
                        {t("ai.assistant_send", { defaultValue: "发送" })}
                    </button>
                </form>
            </aside>
        </div>,
        document.body,
    );
}
