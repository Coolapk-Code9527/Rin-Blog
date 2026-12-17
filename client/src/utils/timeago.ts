import { format } from "@astroimg/timeago";
import i18n from "i18next";

// 深度优化：缓存语言设置，避免重复检查
let cachedLocale: string | null = null;
let lastLanguage: string | null = null;

export function timeago(time: string | number | Date) {
    // 深度优化：只在语言变化时重新计算locale
    const currentLanguage = (i18n as any).language;
    if (lastLanguage !== currentLanguage) {
        // 库只有 zh-CN/en 两包：繁体走中文相对时间比英文更贴近，ja 暂走 en
        cachedLocale = currentLanguage?.startsWith('zh') ? 'zh-CN' : 'en';
        lastLanguage = currentLanguage;
    }

    // 类型安全修复：确保cachedLocale有安全的默认值，避免非空断言风险
    const safeLocale = cachedLocale || 'en';
    return format(time, "DEFAULT", safeLocale);
}