import React from "react";
import { useTranslation } from "react-i18next";
import { ProfileContext } from "../state/profile";
import { ClientConfigContext } from "../state/config";
import { getMusicConfig } from "../utils/sidebarConfig";
import { useMusic } from "../context/MusicContext";
import { openAiAssistant } from "../utils/ai-assistant-event";

// AI 助手悬浮快捷按钮（管理员专属）：与音乐播放/回到顶部同为右下悬浮
// 圆钮，纵向堆叠不重叠——回到顶部 bottom-5，音乐在其上 5rem，助手再
// 上一层 8.5rem；音乐未启用/未就绪时助手落回 5rem 层，不留空档。
// 入口原在导航栏，桌面+移动抽屉都挤，改悬浮后导航只留常规链接
// （头像菜单内仍保留一项作备用入口）。
export function AiAssistantButton() {
    const { t } = useTranslation();
    const profile = React.useContext(ProfileContext);
    const config = React.useContext(ClientConfigContext);
    const { visible: musicVisible } = useMusic();
    if (!profile?.permission) return null;
    const musicConfig = getMusicConfig(config);
    const musicShown = musicConfig.enabled && !!musicConfig.url && musicVisible;
    const label = t("ai.assistant_title", { defaultValue: "AI 助手" });
    return (
        <button
            type="button"
            onClick={openAiAssistant}
            className={`fixed right-4 sm:right-5 z-sticky w-11 h-11 rounded-full bg-theme text-white shadow-lg flex items-center justify-center transition-all duration-300 hover:bg-theme-hover active:bg-theme-active hover:scale-110 focus:outline-none focus:ring-2 focus:ring-theme focus:ring-offset-2 dark:focus:ring-offset-gray-900 ${musicShown
                ? "bottom-[calc(8.5rem+env(safe-area-inset-bottom))]"
                : "bottom-[calc(5rem+env(safe-area-inset-bottom))]"}`}
            aria-label={label}
            title={label}
        >
            <i className="ri-sparkling-line text-lg" aria-hidden="true"></i>
        </button>
    );
}
