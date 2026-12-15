import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { imageUrlToFilePath, extractContentImageUrls } from "../server/src/services/feed";

describe("图片宽高占位：URL->files.path", () => {
  test("本站文件 URL 取 pathname", () => {
    expect(imageUrlToFilePath("https://blogbucket.115694.xyz/images/abc123")).toBe("/images/abc123");
    expect(imageUrlToFilePath("/images/abc123?v=1")).toBe("/images/abc123");
  });
  test("编码路径解码与 files.path 对齐", () => {
    expect(imageUrlToFilePath("https://x.example/%E9%85%8D%E7%BD%AE/a")).toBe("/配置/a");
  });
  test("空与相对垃圾返回 null", () => {
    expect(imageUrlToFilePath("")).toBeNull();
    expect(imageUrlToFilePath("not a url")).toBeNull();
  });
});

describe("图片宽高占位：正文图提取", () => {
  test("Markdown + HTML img + title 形式，去重", () => {
    const md = '![a](https://h/images/1) ![b](/images/2 "标题") <img src="/images/3"> ![a](https://h/images/1)';
    expect(extractContentImageUrls(md)).toEqual(["https://h/images/1", "/images/2", "/images/3"]);
  });
  test("无图为空", () => expect(extractContentImageUrls("纯文本")).toEqual([]));
});

describe("小批防回归（源码断言）", () => {
  const friendsPage = readFileSync("client/src/page/friends.tsx", "utf8");
  const friendsService = readFileSync("server/src/services/friends.ts", "utf8");
  const footerStats = readFileSync("client/src/components/footer/WebsiteStatsSection.tsx", "utf8");
  const ensure = readFileSync("scripts/fix-top-field.ts", "utf8");

  test("友链前台按手动排序，不再随机打乱", () => {
    expect(friendsPage).not.toContain("shuffleArray");
    expect(friendsService).toContain("asc(friends.sort)");
    expect(friendsService).toContain("'/order'");
    expect(friendsPage).toContain("client.friend.order.put");
  });
  test("迁移走 ensureSchema 条件补列", () => {
    expect(ensure).toContain("ALTER TABLE friends ADD COLUMN sort");
    expect(ensure).toContain("ALTER TABLE files ADD COLUMN width");
    expect(ensure).toContain("ALTER TABLE files ADD COLUMN height");
  });
  test("页脚统计恢复五枚彩色标签，保留数据逻辑", () => {
    expect(footerStats).toContain("useWebsiteStats()");
    expect(footerStats).toContain("if (isLoading || error || !stats) return null;");
    expect(footerStats).toContain("function StatTag");
    for (const color of ["bg-blue-500", "bg-indigo-500", "bg-teal-500", "bg-red-500", "bg-pink-500"]) {
      expect(footerStats).toContain(color);
    }
  });
});
