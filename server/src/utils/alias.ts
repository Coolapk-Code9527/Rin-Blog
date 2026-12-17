// 文章别名校验（结构批 2026-12-18）：feed 创建/更新与 AI 助手共用同一
// 口径，此前只有 AI 路径校验、feed 更新路径连查重都没有，靠应用层查重
// 的创建路径也挡不住并发。数据库侧由迁移建部分唯一索引
// idx_feeds_alias_unique（alias 非空时唯一，NULL 可多行），此处负责
// 格式校验与归一化，唯一冲突由调用方转 400。

export const ALIAS_MAX_LENGTH = 100;

// /feed 下的固定子路由段：别名与之同名会被路由遮蔽（/feed/search 等
// 先于 /feed/:id 匹配），禁止占用
export const RESERVED_ALIASES = new Set([
    "adjacent", "search", "timeline", "comment", "top", "wp",
]);

/**
 * 归一化别名：空串/纯空白 -> ""（清除，落库为 NULL）；
 * 非法 -> null。禁空白、路径/查询字符、控制字符、纯数字
 * （与 /feed/:id 数字 id 冲突）、保留段、超长。
 */
export function normalizeAlias(v: unknown): string | null {
    if (typeof v !== "string") return null;
    const alias = v.trim();
    if (!alias) return "";
    if (
        alias.length > ALIAS_MAX_LENGTH ||
        /[\s/?#\\\u0000-\u001f\u007f]/.test(alias) ||
        /^\d+$/.test(alias) ||
        RESERVED_ALIASES.has(alias.toLowerCase())
    ) return null;
    return alias;
}

export const ALIAS_INVALID_MESSAGE =
    "Invalid alias: max 100 chars, no whitespace or /?#\\, not purely numeric, not a reserved word";

/** SQLite/D1 唯一约束冲突判定（别名并发写入的兜底转 400） */
export function isUniqueConstraintError(e: any): boolean {
    return typeof e?.message === "string" &&
        /UNIQUE constraint failed/i.test(e.message);
}
