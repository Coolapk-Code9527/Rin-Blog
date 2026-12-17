// 日期/数字 locale（体感批）：此前多处 toLocaleDateString() 不带参数，
// 跟浏览器语言走，与界面语言（i18n）不一致——界面切英文日期仍是
// 中文格式。统一传 i18n.language；无效日期返回空串不抛错。
export function formatDate(
    value: string | number | Date | null | undefined,
    locale: string,
    options?: Intl.DateTimeFormatOptions,
): string {
    if (value === null || value === undefined || value === "") return "";
    const d = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(d.getTime())) return "";
    try {
        return new Intl.DateTimeFormat(locale, options).format(d);
    } catch {
        return new Intl.DateTimeFormat(undefined, options).format(d);
    }
}

export function formatDateTime(
    value: string | number | Date | null | undefined,
    locale: string,
): string {
    return formatDate(value, locale, {
        year: "numeric", month: "numeric", day: "numeric",
        hour: "numeric", minute: "2-digit",
    });
}

export function formatNumber(value: number, locale: string): string {
    try {
        return new Intl.NumberFormat(locale).format(value);
    } catch {
        return new Intl.NumberFormat(undefined).format(value);
    }
}
