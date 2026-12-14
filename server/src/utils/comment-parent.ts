// 评论 parent_id 插入校验（纯逻辑，lookup 由调用方注入，可单测）。
//
// 2026-12-14 幽灵数据审查 P0：此前插入不校验父评论，跨文章挂载、父不存在、
// 挂到存量环上都会产生不可见/错位幽灵评论。规则：
//   1. 直接父评论必须存在且与目标文章同 feed_id；
//   2. 沿父链向上走，出现环（存量互为父子等）则拒绝挂载；
//   3. 祖先缺失或在其他文章：视为链的根边界放行——列表构建本就把这类
//      节点提升为根评论显示，回复挂在可见节点下不产生新幽灵；
//      存量链本身由迁移置空/对账处理，不在插入路径连带惩罚正常回复。

export interface CommentParentRow {
  id: number;
  feedId: number;
  parentId: number | null;
}

export type ParentValidation =
  | { ok: true }
  | { ok: false; reason: "parent_not_found" | "parent_cross_feed" | "parent_cycle" | "parent_chain_too_deep" };

// 正常回复深度远小于此；上限只为环/异常链兜底，避免逐级查询无界
export const MAX_PARENT_CHAIN_DEPTH = 100;

export async function validateCommentParent(
  parentId: number,
  feedId: number,
  lookup: (id: number) => Promise<CommentParentRow | null | undefined>,
  maxDepth: number = MAX_PARENT_CHAIN_DEPTH,
): Promise<ParentValidation> {
  const parent = await lookup(parentId);
  if (!parent) return { ok: false, reason: "parent_not_found" };
  if (parent.feedId !== feedId) return { ok: false, reason: "parent_cross_feed" };

  const visited = new Set<number>([parent.id]);
  let cursor: CommentParentRow = parent;
  for (let depth = 0; cursor.parentId != null; depth++) {
    if (depth >= maxDepth) return { ok: false, reason: "parent_chain_too_deep" };
    if (visited.has(cursor.parentId)) return { ok: false, reason: "parent_cycle" };
    const ancestor = await lookup(cursor.parentId);
    // 祖先缺失/跨文章：根边界，停止上溯（见文件头规则 3）
    if (!ancestor || ancestor.feedId !== feedId) break;
    visited.add(ancestor.id);
    cursor = ancestor;
  }
  return { ok: true };
}

export const PARENT_VALIDATION_MESSAGES: Record<
  Exclude<ParentValidation, { ok: true }>["reason"],
  string
> = {
  parent_not_found: "Parent comment not found",
  parent_cross_feed: "Parent comment belongs to another feed",
  parent_cycle: "Parent comment chain contains a cycle",
  parent_chain_too_deep: "Parent comment chain is too deep",
};
