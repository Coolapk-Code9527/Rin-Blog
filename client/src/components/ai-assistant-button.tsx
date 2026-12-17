import React from "react";
import { useTranslation } from "react-i18next";
import { ProfileContext } from "../state/profile";
import { openAiAssistant } from "../utils/ai-assistant-event";
import { aiEntryVisible, useAiStatus } from "../hooks/useAiStatus";

// AI 助手悬浮快捷按钮（管理员专属）：定位由 App 的悬浮堆叠容器统一
// 管理（与音乐/回到顶部同列右对齐、间距一致、隐藏不留空档，体感批
// 修复旧版各自 fixed 算 bottom 的错位）。AI 总开关/助手开关关闭时
// 入口隐藏（状态未知时照常显示，服务端仍拦截）。
export function AiAssistantButton() {
    const { t } = useTranslation();
    const profile = React.useContext(ProfileContext);
    const aiStatus = useAiStatus(!!profile?.permission);
    if (!profile?.permission) return null;
    if (!aiEntryVisible(aiStatus, "assistant")) return null;
    const label = t("ai.assistant_title", { defaultValue: "AI 助手" });
    return (
        <button
            type="button"
            onClick={openAiAssistant}
            className="w-11 h-11 rounded-full bg-theme text-white shadow-lg flex items-center justify-center transition-all duration-300 hover:bg-theme-hover active:bg-theme-active hover:scale-110 focus:outline-none focus:ring-2 focus:ring-theme focus:ring-offset-2 dark:focus:ring-offset-gray-900"
            aria-label={label}
            title={label}
        >
            <i className="ri-sparkling-line text-lg" aria-hidden="true"></i>
        </button>
    );
}
