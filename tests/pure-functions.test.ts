import { describe, expect, test } from "bun:test";
import { parseTags, normalizeTagString, formatTags } from "../client/src/utils/tags";
import { encodeFeedCursor, parseFeedCursor } from "../server/src/utils/feed-cursor";
import { markdownToPlainText } from "../server/src/utils/markdown";
import { allowedRedirectOrigin } from "../server/src/services/user";

describe("parseTags", () => {
  test("逗号分隔", () => expect(parseTags("技术, 生活")).toEqual(["技术", "生活"]));
  test("旧 # 格式", () => expect(parseTags("#技术 #生活")).toEqual(["技术", "生活"]));
  test("中文逗号与去重", () => expect(parseTags("技术，技术、生活")).toEqual(["技术", "生活"]));
  test("空与多词标签", () => {
    expect(parseTags("")).toEqual([]);
    expect(parseTags("hello world, 技术")).toEqual(["hello world", "技术"]);
  });
  test("normalize/format 回填一致", () => {
    expect(normalizeTagString("#a #b")).toBe("a, b");
    expect(formatTags(["a", "b"])).toBe("a, b");
  });
});

describe("feed cursor", () => {
  test("v2 往返", () => {
    const c = encodeFeedCursor({ top: 1, createdAt: new Date(1700000000000), id: 42 });
    expect(c).toBe("1|1700000000000|42");
    expect(parseFeedCursor(c!)).toEqual({ top: 1, timestamp: 1700000000000, id: 42, legacy: false });
  });
  test("旧格式兼容 top=0", () =>
    expect(parseFeedCursor("1700000000000|42")).toEqual({ top: 0, timestamp: 1700000000000, id: 42, legacy: true }));
  test("非法游标", () => {
    expect(parseFeedCursor("abc")).toBeNull();
    expect(parseFeedCursor("1|2|0")).toBeNull();
    expect(parseFeedCursor("1|-5|2")).toBeNull();
    expect(encodeFeedCursor(null)).toBeNull();
  });
});

describe("markdownToPlainText alert 剥离", () => {
  test("[!WARNING] 不露出", () => {
    const out = markdownToPlainText("> [!WARNING]\n> 小心 **前方** 高能，这是一段足够长的测试文本用来触发完整处理流程。");
    expect(out).not.toContain("[!WARNING]");
    expect(out).toContain("小心");
  });
});

describe("allowedRedirectOrigin", () => {
  test("自有域名与 localhost 放行", () => {
    expect(allowedRedirectOrigin("https://blog.115694.xyz/callback")).toBe("https://blog.115694.xyz");
    expect(allowedRedirectOrigin("http://localhost:5173/")).toBe("http://localhost:5173");
  });
  test("第三方/非法回落默认", () => {
    expect(allowedRedirectOrigin("https://evil.example/")).toBe("https://blog.115694.xyz");
    expect(allowedRedirectOrigin("not a url")).toBe("https://blog.115694.xyz");
    expect(allowedRedirectOrigin(null)).toBe("https://blog.115694.xyz");
  });
});

import { computeSummaryCover } from "../server/src/utils/feed-precompute";
describe("computeSummaryCover 预计算", () => {
  test("提取封面并生成摘要", () => {
    const r = computeSummaryCover("![封面](https://example.com/c.png)\n\n正文内容在这里。", "");
    expect(r.cover).toBe("https://example.com/c.png");
    expect(r.summary).toContain("正文内容");
  });
  test("无图 cover 为空串哨兵，已有摘要保留", () => {
    const r = computeSummaryCover("只有文字没有图片。", "手写摘要");
    expect(r.cover).toBe("");
    expect(r.summary).toBe("手写摘要");
  });
});
