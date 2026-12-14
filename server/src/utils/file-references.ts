// 文章正文文件引用提取（纯逻辑，无 IO，可单测）。
//
// 正文 URL 是事实源，feed_files 是派生索引：这里漏记一条，文件就可能被
// 409 保护放行误删；误记一条，文件就永远删不掉。提取范围（2026-12-14
// 幽灵数据审查 P0 补齐）：
//   Markdown 图片/链接（含 <url> 尖括号与 "title" 标题语法）、参考链接定义、
//   HTML <img>/<source>/<video>/<audio> 的 src、<video poster>、srcset。
// 不提取 <a href>：普通外链太多，normalizePath 剥域名后同路径误记风险高，
// 待 P2 域名白名单落地再议。代码块内的示例与正文同等对待（与旧行为一致）。

const MARKDOWN_IMAGE_REF = /!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)>]+))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g;
const MARKDOWN_LINK_REF = /(?<!!)\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)>]+))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g;
// 参考链接定义 [id]: url（排除脚注 [^id]:）
const MARKDOWN_REF_DEF = /^[ \t]{0,3}\[(?!\^)[^\]]+\]:[ \t]*<?([^\s>]+)>?/gm;
const HTML_MEDIA_TAG = /<(img|source|video|audio)\b[^>]*>/gi;
// 属性名前的 (?<![-\w]) 防止 data-src 被当 src；srcset 排在 src 前防截断
const HTML_MEDIA_ATTR = /(?<![-\w])(srcset|src|poster)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;

function pushSrcset(references: string[], srcset: string) {
  // data: URI 内含逗号，朴素切分会切出 base64 碎片误记；含 data: 时整段跳过
  if (/data:/i.test(srcset)) return;
  for (const candidate of srcset.split(",")) {
    const url = candidate.trim().split(/\s+/)[0];
    if (url) references.push(url);
  }
}

export function extractFileReferences(content: string): string[] {
  const references: string[] = [];
  if (!content || typeof content !== "string") return references;
  try {
    for (const match of content.matchAll(MARKDOWN_IMAGE_REF)) references.push(match[1] ?? match[2]);
    for (const match of content.matchAll(MARKDOWN_LINK_REF)) references.push(match[1] ?? match[2]);
    for (const match of content.matchAll(MARKDOWN_REF_DEF)) references.push(match[1]);
    for (const tag of content.matchAll(HTML_MEDIA_TAG)) {
      for (const attr of tag[0].matchAll(HTML_MEDIA_ATTR)) {
        const value = attr[2] ?? attr[3] ?? attr[4] ?? "";
        if (!value) continue;
        if (attr[1].toLowerCase() === "srcset") pushSrcset(references, value);
        else references.push(value);
      }
    }
  } catch {
    // 历史异常内容：返回已提取部分，不让同步整体失败
  }
  return references;
}

// 非文件引用 scheme：normalizePath 会把它们变成 /data:... 之类的伪路径，
// 必须在标准化前剔除，否则零引用判定与 R2 查询都会被污染。
const NON_FILE_SCHEME = /^(data|blob|mailto|tel|sms|javascript|about|chrome):/i;

/**
 * 标准化 + 过滤 + 去重（保序）。normalize 由调用方注入（生产用 s3.normalizePath），
 * 本函数保持纯逻辑可测。返回空数组即文章零引用，调用方必须清旧关联。
 */
export function filterFileReferences(
  refs: string[],
  normalize: (path: string) => string,
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const ref of refs) {
    if (!ref || typeof ref !== "string") continue;
    const trimmed = ref.trim();
    if (!trimmed || trimmed.startsWith("#") || NON_FILE_SCHEME.test(trimmed)) continue;
    const path = normalize(trimmed);
    if (!path || path === "/") continue;
    if (path.startsWith("http://") || path.startsWith("https://")) continue;
    // 缩略图对象不建关联（与旧行为一致）
    if (path.split("/").pop()?.startsWith("thumb_")) continue;
    if (seen.has(path)) continue;
    seen.add(path);
    result.push(path);
  }
  return result;
}
