import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import {
  classifyMarkdownLink, extractMarkdownImageUrls, findFirstH1Offset,
  groupFriends, headingId, safeDecodeRouteParam, sortFeedsByTime,
} from "../client/src/utils/public-pages";
import {
  buildCommentTree, decodeSlashParam, paginateCommentRoots,
  sortAndPaginateTagFeeds, visibleTagCount,
} from "../server/src/utils/public-pages";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("特殊字符标签/搜索编码", () => {
  test("wouter decodeURI 后残留的保留字符补解", () => {
    expect(safeDecodeRouteParam("C%23")).toBe("C#");
    expect(safeDecodeRouteParam("a%2Fb")).toBe("a/b");
    expect(safeDecodeRouteParam("a%3Fb%26c")).toBe("a?b&c");
    expect(safeDecodeRouteParam("中文")).toBe("中文");
    expect(safeDecodeRouteParam("100%")).toBe("100%");
  });
  test("服务端路径参数未解码，须安全解码一层（中文搜索/标签）", () => {
    expect(decodeSlashParam("a%2Fb")).toBe("a/b");
    expect(decodeSlashParam("%E6%B5%8B%E8%AF%95")).toBe("测试");
    expect(decodeSlashParam("C%23")).toBe("C#");
    expect(decodeSlashParam("a%2520b")).toBe("a%20b"); // 字面量 %20 经 treaty 编码为 %2520
    expect(decodeSlashParam("测试")).toBe("测试"); // 已解码文本原样
    expect(decodeSlashParam("100%")).toBe("100%"); // 裸 % 解码失败原样返回
  });
  test("搜索双入口：路径式与查询式共用 handler", () => {
    const feed = read("server/src/services/feed.ts");
    expect(feed).toContain(".get('/search/:keyword'");
    expect(feed).toContain(".get('/search/'");
    expect(feed).toContain("searchHandler(admin, keyword || '', page, limit)");
  });
  test("HashTag 点击与搜索分页都 encodeURIComponent", () => {
    expect(read("client/src/components/hashtag.tsx")).toContain("encodeURIComponent(name)");
    expect(read("client/src/page/search.tsx")).toContain("encodeURIComponent(keyword)");
  });
});

describe("正文内链不当下载", () => {
  const opts = { siteHost: "blog.example.com", fileHost: "https://files.example.com" };
  test("站内页面链接是 internal", () => {
    expect(classifyMarkdownLink("/feed/1", opts)).toBe("internal");
    expect(classifyMarkdownLink("/about", opts)).toBe("internal");
    expect(classifyMarkdownLink("https://blog.example.com/hashtag/x", opts)).toBe("internal");
    expect(classifyMarkdownLink("./other", opts)).toBe("internal");
  });
  test("本站可下载文件才是 download", () => {
    expect(classifyMarkdownLink("/files/a.pdf", opts)).toBe("download");
    expect(classifyMarkdownLink("https://files.example.com/a.zip", opts)).toBe("download");
  });
  test("外部链接/锚点/邮箱不下载", () => {
    expect(classifyMarkdownLink("https://other.com/a.pdf", opts)).toBe("external");
    expect(classifyMarkdownLink("#sec", opts)).toBe("anchor");
    expect(classifyMarkdownLink("mailto:a@b.c", opts)).toBe("mailto");
  });
});

describe("首 H1 与标题 id", () => {
  test("findFirstH1Offset 按文章独立", () => {
    expect(findFirstH1Offset("# Title\n\n## A")).toBe(0);
    expect(findFirstH1Offset("intro\n\n# Title")).toBe(7);
    expect(findFirstH1Offset("## only h2")).toBe(-1);
    expect(findFirstH1Offset("<h1>Hi</h1>")).toBe(0);
    expect(read("client/src/components/markdown.tsx")).not.toContain("__rin_first_h1_rendered");
  });
  test("headingId 确定性去重", () => {
    const content = "## Intro\n\nx\n\n## Intro\n";
    const second = content.indexOf("## Intro", 5);
    expect(headingId(content, "Intro", 0)).toBe("intro");
    expect(headingId(content, "Intro", second)).toBe("intro-1");
    expect(headingId(content, "Intro", second)).toBe("intro-1");
  });
});

describe("灯箱图片提取", () => {
  test("Markdown 各种形式 + HTML img 都提取", () => {
    const md = '![a](/1.png) ![b](</2.png> "t") ![c](/3.png "title") <img src="/4.jpg">';
    expect(extractMarkdownImageUrls(md)).toEqual(["/1.png", "/2.png", "/3.png", "/4.jpg"]);
  });
});

describe("评论 >200 分页可见", () => {
  const mk = (n: number) => Array.from({ length: n }, (_, i) => ({
    id: i + 1, parentId: null, createdAt: new Date(2026, 0, 1, 0, i).toISOString(),
  }));
  test("250 条根评论建树不截断，末页可达最新", () => {
    const tree = buildCommentTree(mk(250) as any);
    expect(tree.length).toBe(250);
    expect(tree[0].id).toBe(250);
    const last = paginateCommentRoots(tree as any, 50, 5, 250);
    expect(last.data.map((c: any) => c.id)).toEqual([5, 4, 3, 2, 1]);
    expect(last.hasNext).toBe(false);
    expect(paginateCommentRoots(tree as any, 1, 5, 250).hasNext).toBe(true);
  });
  test("回复挂载与深度提升不丢评论", () => {
    const rows = [
      { id: 1, parentId: null, createdAt: "2026-01-01" },
      { id: 2, parentId: 1, createdAt: "2026-01-02" },
      { id: 3, parentId: 2, createdAt: "2026-01-03" },
      { id: 4, parentId: 3, createdAt: "2026-01-04" },
      { id: 5, parentId: 4, createdAt: "2026-01-05" },
      { id: 6, parentId: 999, createdAt: "2026-01-06" },
    ];
    const tree = buildCommentTree(rows as any);
    const ids: number[] = [];
    const walk = (ns: any[]) => ns.forEach((n) => { ids.push(n.id); walk(n.replies); });
    walk(tree);
    expect(ids.sort()).toEqual([1, 2, 3, 4, 5, 6]);
  });
  test("服务端不再 slice 200（结构批改 SQL 根分页）", () => {
    const src = read("server/src/services/comments.ts");
    expect(src).not.toContain("maxComments");
    expect(src).toContain("WITH RECURSIVE");
  });
});

describe("标签计数与单标签全量排序", () => {
  test("visibleTagCount 非管理员只数已发布列出", () => {
    const feeds = [
      { feed: { draft: 0, listed: 1 } }, { feed: { draft: 1, listed: 1 } },
      { feed: { draft: 0, listed: 0 } }, { feed: null },
    ];
    expect(visibleTagCount(feeds, false)).toBe(1);
    expect(visibleTagCount(feeds, true)).toBe(3);
  });
  test("先全量排序再分页：old 第一页是最旧的", () => {
    const feeds = Array.from({ length: 25 }, (_, i) => ({
      id: i + 1, createdAt: new Date(2026, 0, i + 1).toISOString(),
    })).reverse();
    const page1 = sortAndPaginateTagFeeds(feeds, "old", 1, 10);
    expect(page1.data.map((f) => f.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(page1.size).toBe(25);
    const page3 = sortAndPaginateTagFeeds(feeds, "new", 3, 10);
    expect(page3.data.map((f) => f.id)).toEqual([5, 4, 3, 2, 1]);
  });
});

describe("时间轴 NaN 与友链分组", () => {
  test("字符串日期正确排序，无效日期最后", () => {
    const feeds = [
      { id: 1, createdAt: "2026-01-02T00:00:00Z" },
      { id: 2, createdAt: "bad" },
      { id: 3, createdAt: "2026-01-03T00:00:00Z" },
    ];
    expect(sortFeedsByTime(feeds).map((f) => f.id)).toEqual([3, 1, 2]);
  });
  test("groupFriends 按状态分组", () => {
    const g = groupFriends([
      { accepted: 1, health: "" }, { accepted: 1, health: "521" },
      { accepted: 0, health: "" }, { accepted: -1, health: "" },
    ]);
    expect([g.available.length, g.unavailable.length, g.waiting.length, g.refused.length])
      .toEqual([1, 1, 1, 1]);
  });
});

describe("公开页源码不变量", () => {
  test("首页错误态+重试、页码进 URL、Lazy 卡键盘可达", () => {
    const src = read("client/src/page/feeds.tsx");
    expect(src).toContain("ErrorState");
    expect(src).toContain("onRetry={() => refetchFeeds()}");
    expect(src).toContain("`/?page=${target}`");
    expect(src).toContain("onFocus={() => setIsVisible(true)}");
    expect(src).not.toContain("(loading || !feedsData)");
  });
  test("网格标签单行截断计数", () => {
    const src = read("client/src/components/feed_card.tsx");
    expect(src).toContain("hashtags.slice(0, viewMode === 'list' ? 2 : 3)");
    expect(src).toContain("flex-nowrap overflow-x-clip");
  });
  test("评论不污染 TOC、Mermaid 切主题重跑", () => {
    expect(read("client/src/page/feed.tsx")).toContain("toc={false}");
    const md = read("client/src/components/markdown.tsx");
    expect(md).toContain("[content, isReady, colorMode]");
    expect(md).toContain('toc ? "toc-content "');
  });
  test("关于页精简部件、匿名友链入口", () => {
    const feed = read("client/src/page/feed.tsx");
    expect(feed).toContain("const isAbout = id === 'about'");
    expect(feed).toContain("{!isAbout && <AdjacentSection");
    expect(feed).toContain("{feed && !isAbout && <Comments");
    const friends = read("client/src/page/friends.tsx");
    expect(friends).toContain("groupFriends(friendList");
    expect(friends).toContain("openLogin(true)");
    expect(friends).not.toContain("{profile && (profile.permission");
  });
});
