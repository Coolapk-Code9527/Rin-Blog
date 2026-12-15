import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { planFeedHydration } from "../client/src/utils/writingEditor";
import {
  assertUploadData,
  isPlausibleUploadUrl,
  summarizeUploadResults,
} from "../client/src/utils/uploadResult";
import {
  toggleFileSelection,
  singleFileSelection,
  trimSelectionForSingle,
  countOffPageSelection,
} from "../client/src/utils/fileSelection";
import {
  PREVIEW_LIMITS,
  isPreviewTooLarge,
  truncatePreviewText,
  capSheetData,
} from "../client/src/utils/filePreviewLimits";
import { parseWordPressImportPreview } from "../client/src/utils/settingsImport";

const read = (rel: string) => readFileSync(join(import.meta.dir, "..", rel), "utf8");

describe("写作：后台刷新不覆盖编辑（P1）", () => {
  const server = {
    title: "服务器标题",
    tags: "a, b",
    alias: "alias",
    summary: "服务器摘要",
    content: "服务器正文",
    listed: true,
    draft: false,
    createdAt: "2026-01-01T00:00:00Z",
  };

  test("已水合后后台 refetch 返回空计划，任何字段都不回写", () => {
    const plan = planFeedHydration({
      hydrated: true,
      touched: new Set(),
      cached: {},
      server,
    });
    expect(plan).toEqual({});
  });

  test("首次水合跳过用户已触碰字段（含清空标题/改草稿开关）", () => {
    const plan = planFeedHydration({
      hydrated: false,
      touched: new Set(["title", "draft", "content"]),
      cached: { title: "", content: "" },
      server,
    });
    expect(plan.title).toBeUndefined();
    expect(plan.draft).toBeUndefined();
    expect(plan.content).toBeUndefined();
    expect(plan.summary).toBe("服务器摘要");
    expect(plan.listed).toBe(true);
  });

  test("本地缓存已有编辑时不被服务器值覆盖，空字段才填", () => {
    const plan = planFeedHydration({
      hydrated: false,
      touched: new Set(),
      cached: { title: "本地标题", content: "本地正文", summary: "" },
      server,
    });
    expect(plan.title).toBeUndefined();
    expect(plan.content).toBeUndefined();
    expect(plan.summary).toBe("服务器摘要");
    expect(plan.alias).toBe("alias");
  });
});

describe("上传假成功校验（P1）", () => {
  test("缺 id/url 的响应抛错，不当成功", () => {
    expect(() => assertUploadData(null)).toThrow();
    expect(() => assertUploadData({})).toThrow();
    expect(() => assertUploadData({ id: -1, url: "https://x/a.png" })).toThrow();
    expect(() => assertUploadData({ id: 3, url: "" })).toThrow();
    expect(() => assertUploadData({ id: 3, url: "上传失败：配额不足" })).toThrow();
    expect(assertUploadData({ id: 3, url: "https://x/a.png" })).toEqual({
      id: 3,
      url: "https://x/a.png",
    });
    expect(assertUploadData({ id: 4, path: "/images/a.png" }).url).toBe("/images/a.png");
  });

  test("批量汇总：失败项如实报告，不全报成功", () => {
    const summary = summarizeUploadResults([
      { id: 1, url: "https://x/1.png", name: "1.png" },
      { id: -1, url: "", name: "2.png", success: false, error: "boom", fileName: "2.png" },
      { id: 0, url: "", name: "3.png" },
    ]);
    expect(summary.allSucceeded).toBe(false);
    expect(summary.allFailed).toBe(false);
    expect(summary.succeeded.length).toBe(1);
    expect(summary.failed.map((f) => f.name)).toEqual(["2.png", "3.png"]);
    expect(summarizeUploadResults([{ id: 1, url: "/a.png" }]).allSucceeded).toBe(true);
    expect(isPlausibleUploadUrl("https://x/a.png")).toBe(true);
    expect(isPlausibleUploadUrl("error message")).toBe(false);
  });
});

describe("文件选择集（P1：单选即关/跨页保留）", () => {
  const a = { id: 1 };
  const b = { id: 2 };
  const c = { id: 3 };

  test("多选切换、单选收敛", () => {
    expect(toggleFileSelection([a], b)).toEqual([a, b]);
    expect(toggleFileSelection([a, b], a)).toEqual([b]);
    expect(singleFileSelection(b)).toEqual([b]);
    expect(trimSelectionForSingle([a, b, c])).toEqual([a]);
  });

  test("跨页选中计数供批量栏提示", () => {
    expect(countOffPageSelection([a, b, c], [b])).toBe(2);
    expect(countOffPageSelection([a], [a, b])).toBe(0);
  });
});

describe("预览大文件上限（P1）", () => {
  test("超限判定与文本截断", () => {
    expect(isPreviewTooLarge(PREVIEW_LIMITS.textBytes + 1, PREVIEW_LIMITS.textBytes)).toBe(true);
    expect(isPreviewTooLarge(undefined, PREVIEW_LIMITS.textBytes)).toBe(false);
    const small = truncatePreviewText("abc");
    expect(small).toEqual({ text: "abc", truncated: false, totalChars: 3 });
    const big = truncatePreviewText("x".repeat(PREVIEW_LIMITS.textChars + 10));
    expect(big.truncated).toBe(true);
    expect(big.text.length).toBe(PREVIEW_LIMITS.textChars);
    expect(big.totalChars).toBe(PREVIEW_LIMITS.textChars + 10);
  });

  test("表格行列封顶", () => {
    const rows = Array.from({ length: PREVIEW_LIMITS.sheetRows + 5 }, () =>
      Array.from({ length: PREVIEW_LIMITS.sheetCols + 3 }, () => 1),
    );
    const capped = capSheetData(rows);
    expect(capped.truncated).toBe(true);
    expect(capped.rows.length).toBe(PREVIEW_LIMITS.sheetRows);
    expect(capped.rows[0].length).toBe(PREVIEW_LIMITS.sheetCols);
    expect(capped.totalRows).toBe(PREVIEW_LIMITS.sheetRows + 5);
  });
});

describe("设置导入预览（P1）", () => {
  test("WXR 解析篇数与样例标题，CDATA/实体解码", () => {
    const xml = `<?xml version="1.0"?><rss version="2.0"><channel><title>我的博客</title>
      <item><title><![CDATA[第一篇 & 标题]]></title></item>
      <item><title>第二篇 &amp; 续</title></item></channel></rss>`;
    const preview = parseWordPressImportPreview(xml);
    expect(preview.looksLikeWxr).toBe(true);
    expect(preview.channelTitle).toBe("我的博客");
    expect(preview.itemCount).toBe(2);
    expect(preview.sampleTitles).toEqual(["第一篇 & 标题", "第二篇 & 续"]);
  });

  test("非 WXR 文件识别为不可导入", () => {
    const preview = parseWordPressImportPreview("<html><body>hi</body></html>");
    expect(preview.looksLikeWxr).toBe(false);
    expect(preview.itemCount).toBe(0);
  });
});

describe("管理页交互源码断言（P1）", () => {
  const writing = read("client/src/page/writing.tsx");
  const fileManager = read("client/src/components/file_manager/FileManager.tsx");
  const filePreview = read("client/src/components/file_manager/FilePreview.tsx");
  const settings = read("client/src/page/settings.tsx");
  const filesPage = read("client/src/page/files.tsx");
  const selector = read("client/src/components/file_manager/FileSelectorDialog.tsx");

  test("写作：摘要入口、Monaco 降级、对比窄屏堆叠、固定发布栏", () => {
    expect(writing).toContain('id="writing-summary"');
    expect(writing).toContain("editorLoadFailed");
    expect(writing).toContain("fallbackTextareaRef");
    expect(writing).toContain("flex flex-col lg:flex-row");
    expect(writing).toContain("sticky bottom-2 z-40 mt-3 lg:hidden");
    // 工具栏收敛：常用常显 + 溢出菜单，44 按钮不再平铺
    expect(writing).toContain("primaryActions");
    expect(writing).toContain("overflowGroups");
    expect(writing).not.toContain('className="flex items-center space-x-0.5 flex-wrap gap-y-1"');
  });

  test("文件：管理页浏览语义、单选不即关、批量栏 sticky、错误可关闭重试", () => {
    expect(filesPage).toContain("showSelector={false}");
    expect(selector).toContain("multiple = true");
    // 单选点击不再直接回调 onSelect 关闭
    expect(fileManager).not.toContain("setSelectedFiles([file]);\n        onSelect?.(file);");
    expect(fileManager).toContain("sticky bottom-3 z-20");
    expect(fileManager).not.toContain("absolute bottom-3");
    expect(fileManager).toContain("countOffPageSelection(selectedFiles, files)");
    expect(fileManager).toContain("summarizeUploadResults(uploadResults)");
    // 错误弹窗关闭/重试都不整页刷新
    expect(fileManager).not.toContain("refreshFiles(true)");
    expect(fileManager).toContain("retryAfterError");
  });

  test("预览：索引不随 files 引用重置、异步 stale 守卫、zip 懒解压", () => {
    expect(filePreview).not.toContain("}, [current, files]);");
    expect(filePreview).toContain("prevCurrentRef");
    expect(filePreview).toContain("let cancelled = false;");
    expect(filePreview).toContain("f.entry.async('blob')");
    expect(filePreview).toContain("PREVIEW_LIMITS");
  });

  test("设置：Hook 无条件、当前值显示、导入先预览确认", () => {
    expect(settings).not.toContain("extendedConfig?.config || useContext");
    expect(settings).not.toContain("type === 'client' ? useContext");
    expect(settings).toContain("currentValue");
    expect(settings).toContain("parseWordPressImportPreview");
    expect(settings).toContain("pendingImport");
    expect(settings).toContain("confirmImport");
  });
});
