// 上传结果真实性校验（P1：上传假成功）。
// 背景：uploadFiles 把单文件失败吞进结果数组从不抛错，调用方又忽略
// 返回值无条件报成功；uploadFile 对缺 id/url 的响应也当成功返回。
// 这里集中判定“真成功”的标准与批量汇总，供文件管理/写作共用并单测。

export interface UploadOutcome {
  id?: number;
  url?: string;
  name?: string;
  success?: boolean;
  error?: string;
  fileName?: string;
}

/** URL 是否像真实文件地址（http(s) 或站内路径），排除错误文案冒充。 */
export function isPlausibleUploadUrl(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  return /^https?:\/\//i.test(trimmed) || trimmed.startsWith('/');
}

/**
 * 校验服务端上传响应数据：必须带正数 id 与可用 url/path，
 * 否则抛错——宁可报失败，也不把空结果当成功插入/提示。
 */
export function assertUploadData(data: unknown): { id: number; url: string } {
  if (!data || typeof data !== 'object') {
    throw new Error('No file data returned');
  }
  const record = data as Record<string, unknown>;
  const id = typeof record.id === 'number' ? record.id : Number(record.id);
  const url = isPlausibleUploadUrl(record.url)
    ? record.url
    : isPlausibleUploadUrl(record.path)
      ? record.path
      : '';
  if (!Number.isFinite(id) || id <= 0 || !url) {
    throw new Error('Upload response missing id/url');
  }
  return { id, url };
}

export interface UploadSummary {
  succeeded: UploadOutcome[];
  failed: { name: string; error: string }[];
  allSucceeded: boolean;
  allFailed: boolean;
}

/** 批量结果汇总：success===false 或缺 id/url 都算失败，绝不假成功。 */
export function summarizeUploadResults(results: readonly UploadOutcome[]): UploadSummary {
  const succeeded: UploadOutcome[] = [];
  const failed: { name: string; error: string }[] = [];
  for (const result of results) {
    const ok =
      result.success !== false &&
      typeof result.id === 'number' &&
      result.id > 0 &&
      isPlausibleUploadUrl(result.url);
    if (ok) {
      succeeded.push(result);
    } else {
      failed.push({
        name: result.fileName || result.name || 'file',
        error: result.error || 'Upload failed',
      });
    }
  }
  return {
    succeeded,
    failed,
    allSucceeded: results.length > 0 && failed.length === 0,
    allFailed: results.length > 0 && succeeded.length === 0,
  };
}
