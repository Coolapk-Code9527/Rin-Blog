import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("P2 xs 断点", () => {
  test("tailwind 定义 xs 断点，xs: 类不再被静默丢弃", () => {
    expect(read("client/tailwind.config.ts")).toContain("xs: '480px'");
  });
});

describe("P2 卡片密度/截断", () => {
  const card = read("client/src/components/feed_card.tsx");
  test("网格卡不再写死高度，标题两行截断", () => {
    expect(card).not.toContain("h-[380px]");
    expect(card).toContain("grid-view-card flex flex-col h-full");
    expect(card).toContain("line-clamp-2");
    expect(card).not.toContain("line-clamp-1");
  });
  test("摘要截断不倒挂（移动端不再比桌面多一行）", () => {
    expect(card).not.toContain("line-clamp-4 sm:line-clamp-3");
    expect(card).toContain("line-clamp-2 sm:line-clamp-3");
    expect(card).toContain("plainSummary");
    expect(card).not.toContain("flex-wrap justify-between");
  });
  test("骨架屏尺寸与卡片一致", () => {
    const feeds = read("client/src/page/feeds.tsx");
    expect(feeds).not.toContain("h-[380px]");
    expect(feeds).toContain("h-40 xs:h-44 sm:h-48 md:h-52");
    expect(card).toContain("h-40 xs:h-44 sm:h-48 md:h-52");
  });
  test("prefetch 去重、跨年日期带年份", () => {
    expect(card).toContain('link[rel="prefetch"]');
    expect(card).toContain("getFullYear() === new Date().getFullYear()");
  });
});

describe("P2 分享区/作者卡数据", () => {
  const feed = read("client/src/page/feed.tsx");
  test("不再走第三方二维码服务外泄 URL", () => {
    expect(feed).not.toContain("qrserver");
  });
  test("Twitter 不被系统分享劫持，系统分享独立按钮且吞取消", () => {
    expect(feed).toContain("twitter.com/intent/tweet");
    expect(feed).toContain("canSystemShare");
    expect(feed).toContain(".catch(() =>");
  });
  test("复制链接有反馈与降级", () => {
    expect(feed).toContain("share.copied");
    expect(feed).toContain("execCommand('copy')");
  });
  test("作者徽标/加入年份取作者本人数据", () => {
    expect(feed).toContain("feed.user.permission === 1");
    expect(feed).toContain("feed.user.createdAt");
    expect(feed).not.toContain("joinedIn')} {new Date(feed.createdAt)");
    expect(read("server/src/services/feed.ts")).toContain(
      "columns: { id: true, username: true, avatar: true, permission: true, createdAt: true }",
    );
  });
  test("四语言 share 新键齐全", () => {
    for (const lng of ["en", "zh-CN", "zh-TW", "ja"]) {
      const d = JSON.parse(read(`client/public/locales/${lng}/translation.json`));
      expect(d.share.system).toBeTruthy();
      expect(d.share.copied).toBeTruthy();
      expect(d.share.copyFailed).toBeTruthy();
    }
  });
});

describe("P2 评论细节", () => {
  const feed = read("client/src/page/feed.tsx");
  test("permission=0 不渲染文字 0", () => {
    expect(feed).toContain("comment.user.permission === 1");
    expect(feed).not.toContain("{comment.user.permission &&");
  });
  test("无动态拼接 Tailwind 类名", () => {
    expect(feed).not.toContain("mb-${");
    expect(feed).not.toContain("space-y-${");
  });
  test("匿名邮箱不解析不展示，昵称 id 唯一且限长与服务端一致", () => {
    expect(feed).not.toContain("displayEmail");
    expect(feed).toContain("comment-nickname-${id}-${parentId ?? 'root'}");
    expect(feed).toContain("maxLength={50}");
  });
  test("操作按钮键盘焦点可见，发表后关闭回复框", () => {
    expect(feed).toContain("focus-within:opacity-100");
    expect(feed).toContain("onCancel?.();\n          onRefresh();");
  });
});
