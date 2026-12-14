/**
 * HTML/docx 预览严格白名单清洗。
 *
 * 不做黑名单式原地删改（旧实现只删危险标签/属性，svg/math/template/form
 * 控件、class/style 劫持、命名空间混淆的 mXSS 均可绕过），而是把解析结果
 * 重建成一棵只含白名单标签/属性/URL 协议的新树再序列化：
 * - 未知标签一律解包（保留文本子节点）；危险标签连内容一起丢弃，
 *   含 svg/math 等 foreign content —— 输出里不存在命名空间节点，
 *   序列化后在普通 HTML 上下文重解析不会发生 mutation-XSS 变形。
 * - class/id/style 全部丢弃：防 Tailwind 类名碰撞与 position:fixed
 *   全屏覆盖式 UI 劫持；排版由预览容器的 prose 样式负责。
 * - URL 只放行 http/https/mailto/tel 与相对路径；图片额外放行
 *   data:image/(png|jpeg|gif|webp|bmp)（mammoth 把 docx 内嵌图转成
 *   data URI），data:image/svg+xml 与 javascript:/vbscript:/data:text/html
 *   等一律拒绝，含控制字符混淆的写法。
 * - 链接强制 rel="noopener noreferrer"，外链 target="_blank"。
 */

// 连内容一起丢弃的标签（其余未列入白名单的标签只解包保留文本）
const DROP_WITH_CONTENT = new Set([
  'script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed',
  'applet', 'form', 'input', 'button', 'select', 'textarea', 'option',
  'optgroup', 'label', 'fieldset', 'legend', 'datalist', 'output',
  'link', 'meta', 'base', 'title', 'head', 'noscript', 'template',
  'svg', 'math', 'audio', 'video', 'source', 'track', 'canvas', 'map',
  'area', 'dialog', 'menu', 'portal', 'slot',
]);

// 白名单标签 -> 允许的属性（全局属性另计）
const ALLOWED_TAGS: Record<string, string[]> = {
  p: [], div: [], span: [], section: [], article: [], header: [], footer: [],
  main: [], nav: [], aside: [], figure: [], figcaption: [],
  h1: [], h2: [], h3: [], h4: [], h5: [], h6: [],
  ul: [], ol: ['start', 'type'], li: ['value'],
  dl: [], dt: [], dd: [],
  table: [], caption: [], thead: [], tbody: [], tfoot: [], tr: [],
  td: ['colspan', 'rowspan'], th: ['colspan', 'rowspan', 'scope'],
  colgroup: ['span'], col: ['span'],
  strong: [], b: [], em: [], i: [], u: [], s: [], del: [], ins: [],
  sub: [], sup: [], small: [], mark: [], abbr: [], cite: [], q: [],
  code: [], pre: [], kbd: [], samp: [], var: [],
  blockquote: [], hr: [], br: [], wbr: [],
  a: ['href'],
  img: ['src', 'alt', 'width', 'height'],
  time: ['datetime'],
  details: ['open'], summary: [],
  ruby: [], rt: [], rp: [],
};

// 全局只放行 title/lang/dir；class/id/style 一律不放行（见文件头）
const GLOBAL_ATTRS = new Set(['title', 'lang', 'dir']);
const NUMERIC_ATTRS = new Set(['start', 'value', 'colspan', 'rowspan', 'span', 'width', 'height']);
const MAX_DEPTH = 100;
const MAX_NODES = 50000;

/** 归一化 URL 后判定协议是否放行；返回可用的 URL 或 null。 */
function safeUrl(raw: string, kind: 'href' | 'src'): string | null {
  // 浏览器解析 URL 时会去掉 tab/CR/LF 并忽略首尾 C0 控制符与空格，
  // 判定前先做同样归一化，堵 "java\tscript:"、"  javascript:" 之类混淆。
  const url = raw.replace(/[\t\r\n]/g, '').replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, '');
  if (!url) return null;
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(url)?.[1]?.toLowerCase();
  if (!scheme) {
    // 相对路径 / 锚点 / 协议相对（//host 按 https 外链处理，仅 href）
    if (url.startsWith('//')) return kind === 'href' ? `https:${url}` : null;
    return url;
  }
  if (scheme === 'http' || scheme === 'https') return url;
  if (kind === 'href' && (scheme === 'mailto' || scheme === 'tel')) return url;
  if (kind === 'src' && scheme === 'data') {
    // docx 内嵌图（mammoth 输出 data:image/png;base64,...）；svg 可脚本化，不放行
    return /^data:image\/(png|jpeg|gif|webp|bmp);base64,[a-zA-Z0-9+/=\s]+$/i.test(url) ? url : null;
  }
  return null;
}

export interface HtmlParserLike {
  parseFromString(html: string, mimeType: string): Document;
}

/**
 * 清洗不可信 HTML（上传的 .html 文件、docx 转换结果）供预览渲染。
 * parser 参数仅供测试注入（浏览器默认用全局 DOMParser）。
 */
export function sanitizePreviewHtml(html: string, parser?: HtmlParserLike): string {
  const doc = (parser ?? new DOMParser()).parseFromString(html, 'text/html');
  const container = doc.createElement('div');
  let nodeCount = 0;

  const walk = (node: Node, parent: Node, depth: number): void => {
    if (depth > MAX_DEPTH || nodeCount++ > MAX_NODES) return;
    if (node.nodeType === 3 /* text */) {
      parent.appendChild(doc.createTextNode(node.textContent ?? ''));
      return;
    }
    if (node.nodeType !== 1 /* element */) return; // 注释等一律丢弃

    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    // foreign content（svg/math 内部元素 tagName 大小写与命名空间不同）
    // 与危险标签连内容丢弃，杜绝 mXSS 的命名空间变形面。
    if (el.namespaceURI && !el.namespaceURI.endsWith('/xhtml')) return;
    if (DROP_WITH_CONTENT.has(tag)) return;

    const allowedAttrs = ALLOWED_TAGS[tag];
    if (!allowedAttrs) {
      // 未知标签解包：只保留清洗后的子节点
      el.childNodes.forEach((child) => walk(child, parent, depth + 1));
      return;
    }

    const clean = doc.createElement(tag);
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (!GLOBAL_ATTRS.has(name) && !allowedAttrs.includes(name)) continue;
      if (name === 'dir' && !/^(ltr|rtl|auto)$/i.test(attr.value)) continue;
      if (NUMERIC_ATTRS.has(name) && !/^\d{1,5}$/.test(attr.value.trim())) continue;
      if (tag === 'ol' && name === 'type' && !/^(1|a|A|i|I)$/.test(attr.value)) continue;
      if (tag === 'th' && name === 'scope' && !/^(row|col|rowgroup|colgroup)$/i.test(attr.value)) continue;
      if (name === 'href' || name === 'src') {
        const url = safeUrl(attr.value, name);
        if (!url) continue;
        clean.setAttribute(name, url);
        continue;
      }
      if (name === 'open') {
        clean.setAttribute('open', '');
        continue;
      }
      // 属性值剥尖括号：序列化时引号内 < 虽合法，但不给 noscript/template
      // 等异上下文重解析留任何 mXSS 变形面（预览场景无此保真需求）
      clean.setAttribute(name, attr.value.replace(/[<>]/g, ''));
    }
    if (tag === 'a' && clean.hasAttribute('href')) {
      clean.setAttribute('rel', 'noopener noreferrer');
      if (!clean.getAttribute('href')!.startsWith('#')) {
        clean.setAttribute('target', '_blank');
      }
    }
    if (tag === 'img') {
      // 无合法 src 的图片只剩 alt 文本价值，直接丢弃元素防破图占位劫持
      if (!clean.hasAttribute('src')) return;
      clean.setAttribute('loading', 'lazy');
      clean.setAttribute('referrerpolicy', 'no-referrer');
    }
    el.childNodes.forEach((child) => walk(child, clean, depth + 1));
    parent.appendChild(clean);
  };

  doc.body.childNodes.forEach((child) => walk(child, container, 0));
  return container.innerHTML;
}
