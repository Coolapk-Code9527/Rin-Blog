// AI 生图弹窗（第3期）：提示词→Flux 预览→确认才存 R2 登记文件。
// 封面区与文件管理共用；onSaved 回调拿文件 URL，放弃不落库。
import { useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { endpoint } from "../main";
import { headersWithAuth } from "../utils/auth";
import { useModalBodyLock, useModalKeyboard } from "../utils/modal-config";
import { AiQuotaHint } from "./ai-quota";
import { refreshAiStatus } from "../hooks/useAiStatus";

async function aiFetch(path: string, body: unknown) {
    const resp = await fetch(`${endpoint}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headersWithAuth() },
        body: JSON.stringify(body),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data?.error || `HTTP ${resp.status}`);
    return data;
}

export function AiImageModal({ open, initialPrompt, parentPath, onClose, onSaved }: {
    open: boolean;
    initialPrompt?: string;
    parentPath?: string;
    onClose: () => void;
    onSaved: (file: { url: string; path: string; name: string }) => void;
}) {
    const { t } = useTranslation();
    const [prompt, setPrompt] = useState(initialPrompt || "");
    const [preview, setPreview] = useState("");
    const [busy, setBusy] = useState("");
    const [error, setError] = useState("");
    // 焦点管理（体感批）：此前无 Esc/Tab 陷阱/初始焦点/关闭恢复。
    // hooks 必须在早退前无条件调用。
    useModalKeyboard(open, onClose);
    useModalBodyLock(open);
    if (!open) return null;

    const generate = async () => {
        if (!prompt.trim() || busy) return;
        setBusy("gen"); setError("");
        try {
            const data = await aiFetch("/ai/image/preview", { prompt: prompt.trim() });
            setPreview(data.image || "");
            refreshAiStatus();
        } catch (e) { setError(e instanceof Error ? e.message : String(e)); refreshAiStatus(); }
        finally { setBusy(""); }
    };
    const save = async () => {
        if (!preview || busy) return;
        setBusy("save"); setError("");
        try {
            const data = await aiFetch("/ai/image/save", { image: preview, parentPath });
            onSaved({ url: data.url, path: data.path, name: data.name });
            onClose();
        } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
        finally { setBusy(""); }
    };

    // Portal 到 body：写作页毛玻璃容器（backdrop-filter）会劫持 fixed 定位、
    // overflow-hidden 还会裁切，弹窗嵌在里面必然超出/被切；z-modal 高于顶栏。
    return createPortal(
        <div className="fixed inset-0 z-modal flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-4" role="dialog" aria-modal="true"
            aria-label={t("ai.image_title", { defaultValue: "AI 生图" })}
            onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
            <div className="w-full sm:max-w-lg max-h-[92dvh] flex flex-col rounded-t-2xl sm:rounded-2xl bg-surface p-4">
              <div className="overflow-y-auto min-h-0 space-y-3 pr-0.5">
                <div className="flex items-center gap-2">
                    <i className="ri-sparkling-line text-brand-text" aria-hidden="true"></i>
                    <h3 className="text-base font-semibold text-ink">{t("ai.image_title", { defaultValue: "AI 生图" })}</h3>
                    <button type="button" onClick={onClose} aria-label={t("close", { defaultValue: "关闭" })}
                        className="ml-auto min-h-touch min-w-touch inline-flex items-center justify-center rounded-md text-ink-3">
                        <i className="ri-close-line text-lg" aria-hidden="true"></i>
                    </button>
                </div>
                <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={3} data-autofocus
                    placeholder={t("ai.image_prompt_placeholder", { defaultValue: "描述想要的画面，英文效果更好，如：a calm lake at dawn, minimalist illustration" })}
                    className="w-full rounded-lg border border-line-subtle bg-transparent px-3 py-2 text-sm text-ink outline-none focus:border-brand resize-y" />
                {error && (
                    <p className="text-xs text-error" role="alert">
                        {error}
                        {preview && (
                            <span className="block text-ink-3 mt-0.5">
                                {t("ai.image_kept_previous", { defaultValue: "已保留上一张预览，可继续使用或重新生成。" })}
                            </span>
                        )}
                    </p>
                )}
                <AiQuotaHint />
                {preview && <img src={preview} alt={t("ai.image_preview_alt", { defaultValue: "AI 生成预览" })}
                    className="w-full max-h-[38dvh] object-contain rounded-lg border border-line-subtle bg-surface-secondary" />}
              </div>
                <div className="flex flex-wrap gap-2 shrink-0 pt-3">
                    <button type="button" onClick={generate} disabled={!!busy || !prompt.trim()}
                        className="min-h-touch rounded-lg px-4 py-2 text-sm font-medium bg-brand text-white disabled:opacity-50">
                        {busy === "gen" ? t("ai.generating", { defaultValue: "生成中…" })
                            : preview ? t("ai.image_regenerate", { defaultValue: "重新生成" })
                            : t("ai.image_generate", { defaultValue: "生成预览" })}
                    </button>
                    {preview && (
                        <button type="button" onClick={save} disabled={!!busy}
                            className="min-h-touch rounded-lg px-4 py-2 text-sm font-medium border border-brand text-brand-text disabled:opacity-50">
                            {busy === "save" ? t("ai.image_saving", { defaultValue: "保存中…" })
                                : t("ai.image_use", { defaultValue: "使用这张" })}
                        </button>
                    )}
                    <button type="button" onClick={onClose} disabled={!!busy}
                        className="min-h-touch rounded-lg px-4 py-2 text-sm font-medium border border-line-subtle text-ink disabled:opacity-50 ml-auto">
                        {t("cancel", { defaultValue: "取消" })}
                    </button>
                </div>
                <p className="text-xs text-ink-3 shrink-0 pt-2">
                    {t("ai.image_hint", { defaultValue: "Workers AI Flux 免费额度生成，预览不落库，确认使用才存入文件管理。" })}
                </p>
            </div>
        </div>,
        document.body,
    );
}
