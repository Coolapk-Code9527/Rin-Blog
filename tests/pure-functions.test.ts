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

import { canListFeedType, canViewFeed, isCacheableFeedSnapshot, isPublicFeed } from "../server/src/utils/visibility";
describe("visibility 可见性", () => {
  test("公开判定", () => {
    expect(isPublicFeed({ draft: 0, listed: 1 })).toBe(true);
    expect(isPublicFeed({ draft: 0, listed: 0 })).toBe(false);
    expect(isPublicFeed({ draft: 1, listed: 1 })).toBe(false);
  });
  test("草稿仅作者/管理员，未列出可直链", () => {
    expect(canViewFeed({ draft: 1, listed: 0, uid: 7 }, null, false)).toBe(false);
    expect(canViewFeed({ draft: 1, listed: 0, uid: 7 }, 7, false)).toBe(true);
    expect(canViewFeed({ draft: 1, listed: 0, uid: 7 }, 8, true)).toBe(true);
    expect(canViewFeed({ draft: 0, listed: 0, uid: 7 }, null, false)).toBe(true);
  });
  test("草稿/未列出列表仅管理员", () => {
    expect(canListFeedType("draft", false)).toBe(false);
    expect(canListFeedType("unlisted", undefined)).toBe(false);
    expect(canListFeedType("draft", true)).toBe(true);
    expect(canListFeedType("normal", false)).toBe(true);
    expect(canListFeedType(undefined, false)).toBe(true);
  });
  test("公共缓存快照只信任公开文章", () => {
    expect(isCacheableFeedSnapshot({ etag: "x", draft: 0, listed: 1 })).toBe(true);
    expect(isCacheableFeedSnapshot({ etag: "x", draft: 1, listed: 1 })).toBe(false);
    expect(isCacheableFeedSnapshot({ etag: "x" })).toBe(false);
    expect(isCacheableFeedSnapshot(null)).toBe(false);
  });
});

import { edgeCacheable, edgeCacheKey, isMutationPath } from "../server/src/utils/edge-cache";
describe("edge cache 判定与 key", () => {
  const req = (url: string, init?: RequestInit) => new Request(url, init);
  test("匿名公开 GET 可缓存", () => {
    expect(edgeCacheable(req("https://blogserver.115694.xyz/feed?page=1"))).toBe(true);
    expect(edgeCacheable(req("https://blogserver.115694.xyz/feed/7"))).toBe(true);
    expect(edgeCacheable(req("https://blogserver.115694.xyz/config/client"))).toBe(true);
  });
  test("带鉴权/草稿/搜索/写操作不缓存", () => {
    expect(edgeCacheable(req("https://x/feed", { headers: { authorization: "Bearer t" } }))).toBe(false);
    expect(edgeCacheable(req("https://x/feed?type=draft"))).toBe(false);
    expect(edgeCacheable(req("https://x/feed/search?q=a"))).toBe(false);
    expect(edgeCacheable(req("https://x/feed", { method: "POST" }))).toBe(false);
    expect(edgeCacheable(req("https://x/health"))).toBe(false);
  });
  test("key 含版本与 Origin，版本变化即失效", () => {
    const r = req("https://x/feed?page=1", { headers: { origin: "https://blog.115694.xyz" } });
    const k1 = edgeCacheKey(r, 1).url;
    expect(k1).toContain("__edge_v=1");
    expect(k1).toContain("__edge_origin=https%3A%2F%2Fblog.115694.xyz");
    expect(edgeCacheKey(r, 2).url).not.toBe(k1);
  });
  test("写操作路径判定", () => {
    expect(isMutationPath("/feed/7", "DELETE")).toBe(true);
    expect(isMutationPath("/config/client", "POST")).toBe(true);
    expect(isMutationPath("/feed", "GET")).toBe(false);
    expect(isMutationPath("/files", "POST")).toBe(false);
    // AI 卡确认/撤销改公开数据（文章/设置），须 bump 边缘缓存版本
    expect(isMutationPath("/ai/actions/12/confirm", "POST")).toBe(true);
    expect(isMutationPath("/ai/actions/12/undo", "POST")).toBe(true);
    expect(isMutationPath("/ai/actions/12/reject", "POST")).toBe(false);
    expect(isMutationPath("/ai/chat", "POST")).toBe(false);
  });
});

import { isThumbnailHash, safeParseLimit } from "../server/src/utils/validation";
describe("thumbnail hash 与 limit 校验", () => {
  test("40 位小写 hex 才通过", () => {
    expect(isThumbnailHash("a".repeat(40))).toBe(true);
    expect(isThumbnailHash("0123456789abcdef0123456789abcdef01234567")).toBe(true);
    expect(isThumbnailHash("A".repeat(40))).toBe(false);
    expect(isThumbnailHash("a".repeat(39))).toBe(false);
    expect(isThumbnailHash("../etc/passwd")).toBe(false);
    expect(isThumbnailHash(undefined)).toBe(false);
    expect(isThumbnailHash(123)).toBe(false);
  });
  test("limit 解析拒绝非法值", () => {
    expect(safeParseLimit("20").success).toBe(true);
    expect(safeParseLimit("0").success).toBe(false);
    expect(safeParseLimit("-1").success).toBe(false);
    expect(safeParseLimit("1.5").success).toBe(false);
    expect(safeParseLimit("abc").success).toBe(false);
  });
});

import {
  normalizeS3Folder, normalizeS3Folders, clampR2SyncLimit, clampR2SyncCursor,
  thumbKeyFor, keepKeyFor, replacePathPrefix, planFolderKeyMoves,
} from "../server/src/utils/file-ops";
describe("file-ops P0 止血纯函数", () => {
  test("S3_FOLDER 尾斜杠规范化", () => {
    expect(normalizeS3Folder("images/")).toBe("images");
    expect(normalizeS3Folder("/images//")).toBe("images");
    expect(normalizeS3Folder("")).toBe("");
    expect(normalizeS3Folder(undefined)).toBe("");
    expect(normalizeS3Folders(["images/", "/cache", "images", null])).toEqual(["images", "cache"]);
  });
  test("r2sync limit/cursor 夹取", () => {
    expect(clampR2SyncLimit(undefined)).toBe(20);
    expect(clampR2SyncLimit(2)).toBe(2);
    expect(clampR2SyncLimit(999)).toBe(50);
    expect(clampR2SyncLimit(0)).toBe(20);
    expect(clampR2SyncLimit("abc")).toBe(20);
    expect(clampR2SyncCursor(-5)).toBe(0);
    expect(clampR2SyncCursor(40)).toBe(40);
  });
  test("缩略图/.keep key 推导", () => {
    expect(thumbKeyFor("/", "abc")).toBe("thumb_abc");
    expect(thumbKeyFor("/images", "abc")).toBe("images/thumb_abc");
    expect(keepKeyFor("/images")).toBe("images/.keep");
    expect(keepKeyFor("/a/b/")).toBe("a/b/.keep");
  });
  test("路径前缀替换带边界", () => {
    expect(replacePathPrefix("/images", "/images", "/pics")).toBe("/pics");
    expect(replacePathPrefix("/images/x/hash", "/images", "/pics")).toBe("/pics/x/hash");
    expect(replacePathPrefix("/images2/hash", "/images", "/pics")).toBe("/images2/hash");
  });
  test("文件夹改名迁移计划含子文件/缩略图/各级 .keep", () => {
    const moves = planFolderKeyMoves("/images", "/pics", [
      { id: 1, path: "/images/aaa", parentPath: "/images", isFolder: 0, thumbnailHash: "t1" },
      { id: 2, path: "/images/sub", parentPath: "/images", isFolder: 1, thumbnailHash: null },
      { id: 3, path: "/images/sub/bbb", parentPath: "/images/sub", isFolder: 0, thumbnailHash: null },
    ]);
    expect(moves).toContainEqual({ from: "images/.keep", to: "pics/.keep", kind: "keep", optional: true });
    expect(moves).toContainEqual({ from: "images/aaa", to: "pics/aaa", kind: "file", optional: false });
    expect(moves).toContainEqual({ from: "images/thumb_t1", to: "pics/thumb_t1", kind: "thumbnail", optional: true });
    expect(moves).toContainEqual({ from: "images/sub/.keep", to: "pics/sub/.keep", kind: "keep", optional: true });
    expect(moves).toContainEqual({ from: "images/sub/bbb", to: "pics/sub/bbb", kind: "file", optional: false });
    expect(moves).toHaveLength(5);
  });
});

import { edgeFreshness } from "../server/src/utils/edge-cache";
describe("edge cache SWR 与 key 归一化", () => {
  const req = (url: string, init?: RequestInit) => new Request(url, init);
  test("新鲜/过期可用/失效三档", () => {
    const now = 1_000_000_000;
    expect(edgeFreshness(now - 30_000, now)).toBe("fresh");
    expect(edgeFreshness(now - 120_000, now)).toBe("stale");
    expect(edgeFreshness(now - 700_000, now)).toBe("expired");
  });
  test("参数顺序/lightweight/默认 type 不碎片化", () => {
    const a = edgeCacheKey(req("https://x/feed/?page=1&limit=10&type=normal&lightweight=true&sort=latest", { headers: { origin: "https://blog.115694.xyz" } }), 1).url;
    const b = edgeCacheKey(req("https://x/feed/?sort=latest&limit=10&page=1", { headers: { origin: "https://blog.115694.xyz" } }), 1).url;
    expect(a).toBe(b);
  });
  test("非自有 Origin 归桶，自有域名分开", () => {
    const evil = edgeCacheKey(req("https://x/feed/", { headers: { origin: "https://evil.example" } }), 1).url;
    const none = edgeCacheKey(req("https://x/feed/"), 1).url;
    const blog = edgeCacheKey(req("https://x/feed/", { headers: { origin: "https://blog.115694.xyz" } }), 1).url;
    expect(evil).toBe(none);
    expect(blog).not.toBe(none);
  });
});
