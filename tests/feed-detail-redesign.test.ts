import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
const feed = readFileSync("client/src/page/feed.tsx", "utf8");
describe("文章详情页重新设计", () => {
  test("首图 Hero + 无图降级渐变", () => {
    expect(feed).toContain("首图 Hero");
    expect(feed).toContain("from-black/80");
    expect(feed).toContain("from-brand via-info");
  });
  test("分享纯图标合并作者容器，长文字不截断", () => {
    expect(feed).toContain("作者+元信息+分享合并一容器");
    expect(feed).not.toContain("line-clamp-3 break-words");
    expect(feed).not.toContain("<span>Twitter</span>");
  });
  test("首图区无标签/作者，作者卡左右填满", () => {
    expect(feed).toContain("首图区只留标题+日期/浏览");
    expect(feed).not.toContain("hero-tag-");
    expect(feed).toContain("左身份右统计/分享填满平衡");
    expect(feed).toContain("md:grid-cols-[minmax(0,1fr)_auto]");
  });
  test("评论扁平宽松无卡中卡", () => {
    expect(feed).toContain("扁平宽松");
    expect(feed).toContain("divide-y divide-line-subtle/60");
  });
});
