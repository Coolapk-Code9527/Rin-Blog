// AI 助手抽屉（A期只读）：管理员专属，顶栏头像菜单/移动菜单唤起。
// 日常讨论 + 只读检索（文章/文件/评论/统计），工具执行轨迹透明展示；
// 会话服务端存档可续聊。窄屏全屏 sheet、宽屏右侧抽屉，Portal 到 body
// 避开毛玻璃容器的 fixed 劫持（生图弹窗同款教训）。
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useLocation } from "wouter";
import { endpoint } from "../main";
import { headersWithAuth } from "../utils/auth";

interface ToolTrace { name: string; args: Record<string, unknown>; summary: string }
interface Msg { role: "user" | "assistant"; content: string; toolCalls?: ToolTrace[] }
interface Conv { id: number; title: string; updatedAt: string }

import { OPEN_AI_ASSISTANT_EVENT } from "../utils/ai-assistant-event";

async function aiFetch(path: string, init?: RequestInit) {
    const resp = await fetch(`${endpoint}${path}`, {
        ...init,
        headers: { "content-type": "application/json", ...headersWithAuth(), ...(init?.headers || {}) },
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data?.error || `HTTP ${resp.status}`);
    return data;
}

export function AiAssistant() {
    const { t } = useTranslation();
    const [location] = useLocation();
    const [open, setOpen] = useState(false);
    const [messages, setMessages] = useState<Msg[]>([]);
    const [conversationId, setConversationId] = useState<number | null>(null);
    const [conversations, setConversations] = useState<Conv[]>([]);
    const [showHistory, setShowHistory] = useState(false);
    const [input, setInput] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const abortRef = useRef<AbortController | null>(null);
    const scrollRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const onOpen = () => setOpen(true);
        window.addEventListener(OPEN_AI_ASSISTANT_EVENT, onOpen);
        return () => window.removeEventListener(OPEN_AI_ASSISTANT_EVENT, onOpen);
    }, []);

    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, [open]);

    useEffect(() => {
        scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
    }, [messages, busy, open]);

    const loadConversations = useCallback(async () => {
        try {
            const data = await aiFetch("/ai/chat/conversations");
            setConversations(data.conversations || []);
        } catch { /* 历史加载失败不挡对话 */ }
    }, []);
    useEffect(() => { if (open) loadConversations(); }, [open, loadConversations]);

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
            setMessages((prev) => [...prev, {
                role: "assistant", content: data.reply || "",
                toolCalls: data.toolCalls || [],
            }]);
            loadConversations();
        } catch (e) {
            if ((e as Error)?.name !== "AbortError")
                setError(e instanceof Error ? e.message : String(e));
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

    if (!open) return null;
    const chips = [
        t("ai.assistant_chip_recent", { defaultValue: "最近写了什么？" }),
        t("ai.assistant_chip_unreferenced", { defaultValue: "哪些文件没被引用？" }),
        t("ai.assistant_chip_pending", { defaultValue: "待审评论有哪些？" }),
        t("ai.assistant_chip_stats", { defaultValue: "博客现在什么情况？" }),
    ];

    return createPortal(
        <div className="fixed inset-0 z-modal" role="dialog" aria-modal="true"
            aria-label={t("ai.assistant_title", { defaultValue: "AI 助手" })}>
            <button type="button" aria-label={t("close", { defaultValue: "关闭" })}
                onClick={() => setOpen(false)} className="absolute inset-0 bg-black/40 cursor-default" />
            <aside className="absolute inset-0 sm:inset-y-0 sm:left-auto sm:right-0 sm:w-[min(92vw,480px)] bg-surface border-l border-line-subtle shadow-enhanced-lg flex flex-col">
                <div className="flex items-center gap-2 px-4 py-3 border-b border-line-subtle">
                    <i className="ri-sparkling-line text-brand-text" aria-hidden="true"></i>
                    <h2 className="text-base font-semibold text-ink">
                        {t("ai.assistant_title", { defaultValue: "AI 助手" })}
                    </h2>
                    <span className="text-xs px-2 py-0.5 rounded-full border border-line-subtle text-ink-3">
                        {t("ai.assistant_readonly", { defaultValue: "只读" })}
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
                        {conversations.length === 0 && (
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
                    {messages.length === 0 && (
                        <div className="m-auto text-center flex flex-col items-center gap-3 px-2">
                            <p className="text-sm text-ink-3 leading-relaxed">
                                {t("ai.assistant_hint", {
                                    defaultValue: "可以日常讨论，也可以让我查文章、文件、评论与统计。本期只读，不会改动任何内容。",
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

                <form className="border-t border-line-subtle p-3 flex items-end gap-2"
                    onSubmit={(e) => { e.preventDefault(); send(input); }}>
                    <textarea value={input} onChange={(e) => setInput(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(input); }
                        }}
                        rows={2} maxLength={4000}
                        placeholder={t("ai.assistant_placeholder", { defaultValue: "聊聊，或让我查博客数据…" })}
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
