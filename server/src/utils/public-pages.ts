// 公开页 P1 服务端只读接口纯函数（可单测）

// 实测（2026-12-15 生产）：Elysia/Workers 路径参数不做 decodeURIComponent，
// 中文关键词以 %E6%B5%8B%E8%AF%95 原样进入 handler，LIKE 查不到任何文章，
// 中文标签同样 Not found。前端 treaty 已把字面量 % 编码为 %25，故此处
// 安全解码一层正是还原原词；已解码的纯文本/裸 % 解码失败时原样返回。
export function decodeSlashParam(value: string): string {
  const v = value || '';
  try { return decodeURIComponent(v); } catch { return v.replace(/%2f/gi, '/'); }
}

export interface CommentRow {
  id: number;
  parentId?: number | null;
  createdAt: unknown;
  [key: string]: unknown;
}
export type CommentNode<T extends CommentRow = CommentRow> = T & { replies: CommentNode<T>[]; depth: number };

const timeOf = (v: unknown) => {
  const t = new Date(v as any).getTime();
  return Number.isFinite(t) ? t : 0;
};

// 评论建树：不截断总量（旧实现 slice 200，>200 的新评论永远不可见）；
// 深度超限的回复提升为根评论，保证每条都可见。根倒序、回复正序。
export function buildCommentTree<T extends CommentRow>(
  comments: T[], opts?: { maxDepth?: number },
): CommentNode<T>[] {
  // 默认深度上限 3（旧全量路径：超深回复提升为根保证可见）；
  // SQL 分页路径传 Infinity：子树完整取回，深回复留在原位不丢不提升，
  // 根集合与 SQL 分页口径严格一致
  const maxDepth = opts?.maxDepth ?? 3;
  const map = new Map<number, CommentNode<T>>();
  for (const c of comments) map.set(c.id, { ...c, replies: [], depth: 0 });
  const roots: CommentNode<T>[] = [];
  // 按时间正序挂载，保证父节点先于子节点定深
  const ordered = [...comments].sort((a, b) => timeOf(a.createdAt) - timeOf(b.createdAt));
  for (const c of ordered) {
    const node = map.get(c.id)!;
    const parent = c.parentId ? map.get(c.parentId) : undefined;
    if (parent && parent !== node && parent.depth < maxDepth) {
      node.depth = parent.depth + 1;
      parent.replies.push(node);
    } else {
      roots.push(node);
    }
  }
  const sortReplies = (nodes: CommentNode<T>[]) => {
    for (const n of nodes) {
      n.replies.sort((a, b) => timeOf(a.createdAt) - timeOf(b.createdAt));
      sortReplies(n.replies);
    }
  };
  sortReplies(roots);
  roots.sort((a, b) => timeOf(b.createdAt) - timeOf(a.createdAt));
  return roots;
}

export function paginateCommentRoots<T extends CommentRow>(
  tree: CommentNode<T>[], page: number, limit: number, totalComments: number,
) {
  const safePage = Math.max(1, Math.floor(page || 1));
  const safeLimit = Math.max(1, Math.min(50, Math.floor(limit || 5)));
  const start = (safePage - 1) * safeLimit;
  return {
    data: tree.slice(start, start + safeLimit),
    size: tree.length, // 根评论总数（分页口径）
    total: totalComments, // 全部评论数（含回复）
    page: safePage,
    limit: safeLimit,
    hasNext: start + safeLimit < tree.length,
  };
}

// 单标签：先对全量排序再分页（旧实现只排当前页，跨页顺序错乱）
export function sortAndPaginateTagFeeds<T extends { createdAt?: unknown }>(
  feeds: T[], sort: string | undefined, page: number, limit: number,
) {
  const dir = sort === 'old' || sort === 'oldest' || sort === 'asc' ? 1 : -1;
  const sorted = [...feeds].sort((a, b) => dir * (timeOf(a.createdAt) - timeOf(b.createdAt)));
  const safePage = Math.max(1, Math.floor(page || 1));
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit || 10)));
  const start = (safePage - 1) * safeLimit;
  return {
    data: sorted.slice(start, start + safeLimit),
    size: sorted.length,
    page: safePage,
    limit: safeLimit,
    hasNext: start + safeLimit < sorted.length,
  };
}

// 标签计数口径：与单标签页可见口径一致，非管理员只数已发布且列出的文章
export function visibleTagCount(
  feeds: { feed?: { draft?: number | null; listed?: number | null } | null }[],
  admin: boolean,
): number {
  return (feeds || []).filter((f) => {
    if (!f.feed) return false;
    if (admin) return true;
    return f.feed.draft === 0 && f.feed.listed === 1;
  }).length;
}
