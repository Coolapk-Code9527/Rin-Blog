// 写作页编辑器纯逻辑：上传占位符、上传队列、保存脏检查。
// 从 writing.tsx 抽出以便单测；不依赖 Monaco / React / DOM。

let tokenCounter = 0;

/** 每次上传一个唯一 token，同名文件互不干扰。 */
export function makeUploadToken(): string {
  tokenCounter += 1;
  const rand =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${rand}-${tokenCounter}`;
}

function sanitizeAlt(name: string): string {
  // alt 文本里的 ] [ 换行会破坏占位符结构，替换掉
  return name.replace(/[\[\]\r\n]/g, " ").trim() || "file";
}

/**
 * 上传中占位符。关键：不含 base64/data URL——文档内容会被
 * onChange 实时写进 localStorage 缓存，整图 base64 进文档会撑爆
 * 配额并可能被自动保存/发布带出去。占位符只是短文本标记。
 */
export function uploadPlaceholder(fileName: string, token: string, uploadingLabel: string): string {
  return `![${sanitizeAlt(fileName)} (${uploadingLabel})](#uploading-${token})\n`;
}

export interface PlaceholderSpan {
  index: number;
  length: number;
}

/**
 * 在当前文档里定位某 token 的占位符。按 token 找而非文件名/整行：
 * 同名文件不串位，用户改了 alt 文本、或在同行加了其它文字也不受影响。
 * 找不到（用户已删掉占位符）返回 null，调用方应尊重删除、不再插入。
 */
export function findUploadPlaceholder(content: string, token: string): PlaceholderSpan | null {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`!\\[[^\\]]*\\]\\([^)]*#uploading-${escaped}\\)\\n?`);
  const m = re.exec(content);
  if (!m) return null;
  return { index: m.index, length: m[0].length };
}

/** 成功：把占位符换成最终标记；占位符已被删则原样返回 replaced=false。 */
export function replaceUploadPlaceholder(
  content: string,
  token: string,
  replacement: string,
): { content: string; replaced: boolean } {
  const span = findUploadPlaceholder(content, token);
  if (!span) return { content, replaced: false };
  return {
    content: content.slice(0, span.index) + replacement + content.slice(span.index + span.length),
    replaced: true,
  };
}

/** 失败：移除占位符，不留任何标记。 */
export function removeUploadPlaceholder(content: string, token: string): string {
  return replaceUploadPlaceholder(content, token, "").content;
}

export interface UploadResult<T> {
  item: T;
  ok: boolean;
  error?: unknown;
}

/**
 * 顺序处理上传队列：单个失败只记录并继续后续文件，绝不中断整批，
 * 也绝不因 worker 抛错/拒绝而让整个 Promise 卡死。
 */
export async function processUploadQueue<T>(
  items: readonly T[],
  worker: (item: T, index: number) => Promise<void>,
  onProgress?: (done: number, total: number) => void,
): Promise<UploadResult<T>[]> {
  const results: UploadResult<T>[] = [];
  for (let i = 0; i < items.length; i++) {
    try {
      await worker(items[i], i);
      results.push({ item: items[i], ok: true });
    } catch (error) {
      results.push({ item: items[i], ok: false, error });
    }
    onProgress?.(i + 1, items.length);
  }
  return results;
}

/**
 * 保存基线跟踪。根因背景：useCache 的 setter 每次编辑都同步写
 * localStorage，所以拿 cache.get("content") 当“已保存基线”永远与
 * 当前内容相等，自动保存/历史/离开提醒全部失效。基线必须独立
 * 于缓存单独维护：初始内容（或从服务器加载的内容）为基线，
 * 自动/手动保存成功后推进基线。
 */
export class SaveTracker {
  private saved: string;

  constructor(initial: string) {
    this.saved = initial;
  }

  /** 从服务器加载原文等场景：重置基线，该内容不算未保存编辑。 */
  resetBaseline(content: string): void {
    this.saved = content;
  }

  isDirty(current: string): boolean {
    return current !== this.saved;
  }

  /** 保存成功后调用；保存失败不要调用，脏状态保留以便重试/提醒。 */
  markSaved(current: string): void {
    this.saved = current;
  }

  get savedContent(): string {
    return this.saved;
  }
}

/** beforeunload 是否应弹离开提醒。 */
export function shouldWarnBeforeUnload(opts: {
  dirty: boolean;
  isPublishing: boolean;
  pathname: string;
}): boolean {
  return opts.dirty && !opts.isPublishing && !opts.pathname.includes("/feed/");
}

/** 编辑已有文章时服务器字段（水合用）。 */
export interface ServerFeedFields {
  title?: string;
  tags?: string;
  alias?: string;
  summary?: string;
  content?: string;
  listed?: boolean;
  draft?: boolean;
  createdAt?: string | number | Date;
}

export type FeedField = keyof ServerFeedFields;

/**
 * 服务器数据水合计划（P1：后台刷新覆盖编辑）。
 * 背景：useFeed 在窗口聚焦等时机后台 refetch，feedData 引用变化会重跑
 * 水合 effect；旧逻辑无条件回写 listed/draft/createdAt，且用户清空的
 * 标题/正文等字段因缓存为空被服务器值回填，编辑被静默覆盖。
 * 规则：同一篇文章只水合一次（hydrated 后返回空计划，后台刷新一律
 * 不动本地编辑）；首次水合时，用户已触碰过的字段（touched）不覆盖，
 * 文本字段仅在本地缓存为空时填入服务器值。
 */
export function planFeedHydration(opts: {
  hydrated: boolean;
  touched: ReadonlySet<FeedField>;
  cached: Partial<Record<'title' | 'tags' | 'alias' | 'summary' | 'content', string>>;
  server: ServerFeedFields;
}): Partial<ServerFeedFields> {
  if (opts.hydrated) return {};
  const plan: Partial<ServerFeedFields> = {};
  const textFields = ['title', 'tags', 'alias', 'summary', 'content'] as const;
  for (const field of textFields) {
    if (opts.touched.has(field)) continue;
    if ((opts.cached[field] ?? '') !== '') continue;
    const value = opts.server[field];
    if (value !== undefined && (field === 'summary' || value !== '')) {
      plan[field] = value;
    }
  }
  for (const field of ['listed', 'draft', 'createdAt'] as const) {
    if (opts.touched.has(field)) continue;
    const value = opts.server[field];
    if (value !== undefined) {
      (plan as Record<string, unknown>)[field] = value;
    }
  }
  return plan;
}
