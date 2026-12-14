// 文件预览上限（P1：大文件冻结）。文本/代码/HTML 全量渲染、表格全行、
// zip 全量解压都会卡死主线程；统一在此定上限，组件只负责提示与降级。

export const PREVIEW_LIMITS = {
  /** 文本类文件大小上限：超过不拉取，直接提示下载查看 */
  textBytes: 2 * 1024 * 1024,
  /** 文本渲染字符上限（文件大小未知时的兜底截断） */
  textChars: 200_000,
  /** 表格文件大小上限 */
  sheetBytes: 10 * 1024 * 1024,
  sheetRows: 500,
  sheetCols: 50,
  /** docx / epub / zip 解析大小上限 */
  documentBytes: 20 * 1024 * 1024,
  zipEntries: 500,
} as const;

export function isPreviewTooLarge(size: number | undefined, limit: number): boolean {
  return typeof size === 'number' && Number.isFinite(size) && size > limit;
}

export function truncatePreviewText(
  text: string,
  maxChars: number = PREVIEW_LIMITS.textChars,
): { text: string; truncated: boolean; totalChars: number } {
  if (text.length <= maxChars) {
    return { text, truncated: false, totalChars: text.length };
  }
  return { text: text.slice(0, maxChars), truncated: true, totalChars: text.length };
}

export function capSheetData<T>(rows: readonly (readonly T[])[]): {
  rows: T[][];
  truncated: boolean;
  totalRows: number;
} {
  const capped = rows
    .slice(0, PREVIEW_LIMITS.sheetRows)
    .map((row) => row.slice(0, PREVIEW_LIMITS.sheetCols));
  const truncated =
    rows.length > PREVIEW_LIMITS.sheetRows ||
    rows.some((row) => row.length > PREVIEW_LIMITS.sheetCols);
  return { rows: capped, truncated, totalRows: rows.length };
}
