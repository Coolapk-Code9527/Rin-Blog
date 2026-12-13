// 游标格式 v2："top|createdAt毫秒|id"，与默认排序键 (top desc, createdAt desc, id desc) 对应。
// 旧格式 "createdAt毫秒|id" 仍可解析，按 top=0 段兼容。
export function encodeFeedCursor(
    item: { top?: number | null; createdAt: Date | string; id: number } | undefined | null
): string | null {
    if (!item) return null;
    return `${item.top ?? 0}|${new Date(item.createdAt).getTime()}|${item.id}`;
}

export interface ParsedFeedCursor {
    top: number;
    timestamp: number;
    id: number;
    legacy: boolean;
}

export function parseFeedCursor(raw: string): ParsedFeedCursor | null {
    const parts = raw.split('|');
    if (parts.length !== 2 && parts.length !== 3) return null;
    const legacy = parts.length === 2;
    const top = legacy ? 0 : Number(parts[0]);
    const timestamp = Number(parts[legacy ? 0 : 1]);
    const id = Number(parts[legacy ? 1 : 2]);
    if (!Number.isInteger(top) || !Number.isInteger(timestamp) || timestamp < 0) return null;
    if (!Number.isInteger(id) || id <= 0) return null;
    return { top, timestamp, id, legacy };
}
