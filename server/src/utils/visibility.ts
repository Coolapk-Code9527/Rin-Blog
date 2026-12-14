// 文章可见性纯函数（单管理员收敛）：公开=已发布且已列出；
// 草稿仅作者本人或管理员；未列出已发布文章可直链访问但不进列表/搜索/公共缓存。
export interface FeedVisibilityFields {
    draft?: number | boolean | null;
    listed?: number | boolean | null;
    uid?: number | null;
}

export function isPublicFeed(feed: FeedVisibilityFields): boolean {
    return !feed.draft && feed.listed === 1;
}

export function canViewFeed(feed: FeedVisibilityFields, uid?: number | null, admin?: boolean): boolean {
    if (!feed.draft) return true;
    return !!admin || (uid != null && feed.uid === uid);
}

export function canListFeedType(type: string | undefined | null, admin?: boolean): boolean {
    if (type === 'draft' || type === 'unlisted') return !!admin;
    return true;
}

/** 公共缓存只允许公开文章；旧格式缓存（缺 draft/listed）一律不信任。 */
export function isCacheableFeedSnapshot(cached: unknown): boolean {
    if (!cached || typeof cached !== 'object') return false;
    const c = cached as Record<string, unknown>;
    return !!c.etag && c.draft === 0 && c.listed === 1;
}
