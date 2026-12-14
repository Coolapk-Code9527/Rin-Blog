// 公开页 P1 修复的纯函数集合（可单测，无 DOM 依赖）

// wouter 只做 decodeURI：%23(#) %2F(/) %3F(?) %26(&) 等保留字符仍是编码态，
// 直接拿去查标签/搜索会查不到。只补解这些保留字符序列；%20/%25 等
// decodeURI 已处理，不再二次解，避免把字面量 "%20" 误解成空格。
const RESERVED_ESCAPES: Record<string, string> = {
  '%23': '#', '%2f': '/', '%3f': '?', '%26': '&', '%3d': '=',
  '%2b': '+', '%40': '@', '%24': '$', '%2c': ',', '%3b': ';', '%3a': ':',
};
export function safeDecodeRouteParam(value: string): string {
  if (!value) return value;
  return value.replace(/%(?:23|2f|3f|26|3d|2b|40|24|2c|3b|3a)/gi,
    (m) => RESERVED_ESCAPES[m.toLowerCase()] ?? m);
}

const DOWNLOAD_EXTS = new Set([
  'pdf', 'zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'rar', '7z',
  'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'csv', 'epub', 'apk', 'dmg', 'exe', 'msi',
]);

export type MarkdownLinkKind = 'download' | 'internal' | 'external' | 'anchor' | 'mailto' | 'tel' | 'other';

// 正文链接分类：只有本站/文件域名下的可下载文件才走 download；
// 站内页面链接（/feed/1、/about、相对路径等）是普通导航，不能当下载。
export function classifyMarkdownLink(
  href: string,
  opts: { siteHost?: string; fileHost?: string } = {},
): MarkdownLinkKind {
  if (!href) return 'other';
  if (href.startsWith('#')) return 'anchor';
  if (/^mailto:/i.test(href)) return 'mailto';
  if (/^tel:/i.test(href)) return 'tel';
  let url: URL;
  try {
    url = new URL(href, `https://${opts.siteHost || 'localhost'}`);
  } catch {
    return 'other';
  }
  if (!/^https?:$/.test(url.protocol)) return 'other';
  const isRelative = href.startsWith('/') || href.startsWith('./') || href.startsWith('../');
  const fileHost = (() => {
    if (!opts.fileHost) return '';
    try { return new URL(opts.fileHost, 'https://localhost').host; } catch { return opts.fileHost; }
  })();
  const isOwn = isRelative || (!!opts.siteHost && url.host === opts.siteHost) || (!!fileHost && url.host === fileHost);
  const ext = url.pathname.split('.').pop()?.toLowerCase() || '';
  if (isOwn && DOWNLOAD_EXTS.has(ext)) return 'download';
  if (isOwn) return 'internal';
  return 'external';
}

// 提取正文全部图片 URL：Markdown 图片（含 <url>、"title" 形式）+ HTML <img src>
export function extractMarkdownImageUrls(content: string): string[] {
  const urls: string[] = [];
  const push = (u?: string) => {
    const url = (u || '').trim();
    if (url && !urls.includes(url)) urls.push(url);
  };
  const md = /!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+["'][^"']*["'])?\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = md.exec(content)) !== null) push(m[1] || m[2]);
  const html = /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
  while ((m = html.exec(content)) !== null) push(m[1] || m[2]);
  return urls;
}

export function normalizeImageUrl(url: string): string {
  try { return decodeURIComponent(url); } catch { return url; }
}

// 正文第一个 H1 的源码偏移（Markdown # 或 HTML <h1>），无则 -1。
// 用偏移判定而非全局 flag，跨文章/跨实例互不污染。
export function findFirstH1Offset(content: string): number {
  const md = /(^|\n)[ ]{0,3}#[ \t]/.exec(content);
  const mdOffset = md ? md.index + md[1].length : -1;
  const html = /<h1[\s>]/i.exec(content);
  const htmlOffset = html ? html.index : -1;
  if (mdOffset === -1) return htmlOffset;
  if (htmlOffset === -1) return mdOffset;
  return Math.min(mdOffset, htmlOffset);
}

export function slugifyHeading(text: string): string {
  const slug = (text || '').trim().toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || 'heading';
}

// 确定性标题 id：同名标题按其在源码中出现的序数加后缀，
// 重渲染结果不变（旧实现渲染期改 Map，重渲染 id 会漂移、TOC 跳错）。
export function headingId(content: string, text: string, offset: number): string {
  const slug = slugifyHeading(text);
  const before = content.slice(0, Math.max(0, offset));
  let count = 0;
  const re = /(^|\n)[ ]{0,3}#{1,6}[ \t]+([^\n#]+)|<h[1-6][^>]*>([^<]+)<\/h[1-6]>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(before)) !== null) {
    const t = (m[2] || m[3] || '').replace(/[*_`[\]()]/g, '');
    if (slugifyHeading(t) === slug) count++;
  }
  return count > 0 ? `${slug}-${count}` : slug;
}

export interface FriendLike { accepted: number; health?: string | null }
// 友链分组：管理员拿到全部状态，必须按 accepted/health 分组，
// 不能全塞进"可用"（待审/已拒/失效混在正常友链里）。
export function groupFriends<T extends FriendLike>(list: T[]) {
  const available: T[] = [], unavailable: T[] = [], waiting: T[] = [], refused: T[] = [];
  for (const f of list || []) {
    if (f.accepted === 0) waiting.push(f);
    else if (f.accepted === -1) refused.push(f);
    else if (f.health && f.health.length > 0) unavailable.push(f);
    else available.push(f);
  }
  return { available, unavailable, waiting, refused };
}

export function feedTime(feed: { createdAt?: unknown }): number {
  const t = new Date(feed?.createdAt as any).getTime();
  return Number.isFinite(t) ? t : NaN;
}
// 时间轴排序：createdAt 是字符串，相减得 NaN 排序失效；无效日期排最后。
export function sortFeedsByTime<T extends { createdAt?: unknown }>(feeds: T[], dir: 'desc' | 'asc' = 'desc'): T[] {
  return [...feeds].sort((a, b) => {
    const ta = feedTime(a), tb = feedTime(b);
    if (Number.isNaN(ta) && Number.isNaN(tb)) return 0;
    if (Number.isNaN(ta)) return 1;
    if (Number.isNaN(tb)) return -1;
    return dir === 'desc' ? tb - ta : ta - tb;
  });
}
export function isValidFeedDate(feed: { createdAt?: unknown }): boolean {
  return Number.isFinite(feedTime(feed));
}
