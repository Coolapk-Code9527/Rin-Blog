import rehypeSanitize, { defaultSchema } from "rehype-sanitize";

type Schema = NonNullable<Parameters<typeof rehypeSanitize>[0]>;

// Markdown 消毒白名单分两档（2026-12-18 防灾批）：
// - 文章档（作者本人内容）：默认 GitHub schema + 本站媒体标签 + 全局 className，
//   iframe 仅 https 且渲染层再做域名白名单+sandbox；embed/object/svg 不放行。
// - 评论档（匿名/访客不可信内容）：在默认 schema 上再收紧——去掉全部
//   className（含默认 schema 里 a/code/li 等的限定 className），且不放行
//   iframe/video/audio/source/picture。否则评论写
//   <a class="fixed inset-0 opacity-0" href="..."> 即可生成全屏透明链接
//   劫持整页点击（Tailwind 类名碰撞式 UI 劫持）。排版由评论容器 prose 负责；
//   代价是评论内代码块无 language- 类（按纯文本高亮）、alert/footnote 样式类
//   被剥（内容仍可读），可接受。
export const articleSanitizeSchema: Schema = {
  ...defaultSchema,
  tagNames: [
    ...(defaultSchema.tagNames || []),
    "video",
    "audio",
    "source",
    "iframe",
  ],
  attributes: {
    ...defaultSchema.attributes,
    "*": [
      ...((defaultSchema.attributes && defaultSchema.attributes["*"]) || []),
      "className",
    ],
    video: [
      "src",
      "controls",
      "poster",
      "preload",
      "width",
      "height",
      "loop",
      "muted",
      "playsInline",
    ],
    audio: ["src", "controls", "preload", "loop"],
    source: ["src", "type"],
    iframe: [
      "src",
      "width",
      "height",
      "title",
      "allow",
      "allowFullScreen",
      "loading",
      "referrerPolicy",
    ],
    input: [["type", "checkbox"], "checked", "disabled"],
  },
  protocols: {
    ...defaultSchema.protocols,
    src: ["http", "https", "data"],
    poster: ["http", "https", "data"],
  },
};

const COMMENT_BLOCKED_TAGS = new Set([
  "iframe",
  "video",
  "audio",
  "source",
  "picture",
]);

function stripClassName(attrs: NonNullable<Schema["attributes"]>[string]) {
  return (attrs || []).filter(
    (attr) => (Array.isArray(attr) ? attr[0] : attr) !== "className",
  );
}

export const commentSanitizeSchema: Schema = {
  ...defaultSchema,
  tagNames: (defaultSchema.tagNames || []).filter(
    (tag) => !COMMENT_BLOCKED_TAGS.has(tag),
  ),
  attributes: Object.fromEntries(
    Object.entries(defaultSchema.attributes || {})
      .filter(([tag]) => !COMMENT_BLOCKED_TAGS.has(tag))
      .map(([tag, attrs]) => [tag, stripClassName(attrs)]),
  ),
  // protocols 沿用默认 schema：src 仅 http/https（评论图片不放行 data:），
  // href 仅 http/https/mailto 等默认协议
};
