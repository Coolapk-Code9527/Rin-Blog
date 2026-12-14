// 文件选择集纯逻辑（P1：选择器单选即关 / 选中集跨页保留无提示）。

export interface SelectableFile {
  id: number;
}

/** 多选切换：已选则移除，未选则追加（按 id 去重）。 */
export function toggleFileSelection<T extends SelectableFile>(
  selected: readonly T[],
  file: T,
): T[] {
  return selected.some((f) => f.id === file.id)
    ? selected.filter((f) => f.id !== file.id)
    : [...selected, file];
}

/** 单选：只保留当前点击项（不触发确认/关闭，等用户点确认）。 */
export function singleFileSelection<T extends SelectableFile>(file: T): T[] {
  return [file];
}

/** 切到单选模式时把已有选中集收敛到第一项，避免语义不一致。 */
export function trimSelectionForSingle<T extends SelectableFile>(
  selected: readonly T[],
): T[] {
  return selected.slice(0, 1);
}

/** 选中集中不在当前页的个数（跨页保留时给用户明确提示）。 */
export function countOffPageSelection<T extends SelectableFile>(
  selected: readonly T[],
  currentPageFiles: readonly SelectableFile[],
): number {
  const pageIds = new Set(currentPageFiles.map((f) => f.id));
  return selected.filter((f) => !pageIds.has(f.id)).length;
}
