import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (rel: string) => readFileSync(join(import.meta.dir, "..", rel), "utf8");

// P2 管理/写作：彩虹卡片脱节 token、死代码、触控目标（源码断言防回归）
describe("P2 写作彩虹卡片 token 化", () => {
  const writing = read("client/src/page/writing.tsx");

  test("右侧工具/发布卡与模板卡不再用彩虹硬编码色", () => {
    for (const rainbow of [
      "bg-blue-50", "bg-green-50", "bg-purple-50", "bg-orange-50", "bg-pink-50",
      "bg-yellow-50", "bg-indigo-50", "bg-red-50", "bg-blue-700", "hover:bg-blue-800",
      "text-purple-600", "text-orange-500", "border-orange-300",
    ]) {
      expect(writing).not.toContain(rainbow);
    }
  });

  test("卡片走语义 token，标签色为语义填充循环", () => {
    expect(writing).toContain("bg-surface-secondary/70");
    expect(writing).toContain("hover:bg-brand/10");
    expect(writing).toContain("'bg-brand text-white border-brand'");
    expect(writing).toContain("'bg-success text-white border-success'");
    expect(writing).toContain("bg-brand hover:bg-brand-hover active:bg-brand-active");
  });
});

describe("P2 管理/写作死代码清理", () => {
  test("写作：未渲染的 ContentTemplates 与无功能「更多」按钮已删", () => {
    const writing = read("client/src/page/writing.tsx");
    expect(writing).not.toContain("ContentTemplates");
    expect(writing).not.toContain("更多功能待开发");
  });

  test("文件：旧同步函数/无用状态已删，现行 r2sync 保留", () => {
    const fm = read("client/src/components/file_manager/FileManager.tsx");
    expect(fm).not.toContain("handleSyncFiles");
    expect(fm).not.toContain("showSyncMenu");
    expect(fm).not.toContain("r2Usage");
    expect(fm).toContain("/files/r2sync");
  });

  test("无引用导出已删（CapacityInfo 非 Inline 版、useResponsiveText）", () => {
    expect(read("client/src/components/CapacityInfo.tsx")).not.toContain("export function CapacityInfo()");
    expect(read("client/src/components/ArticleManagementTabs.tsx")).not.toContain("useResponsiveText");
  });
});

describe("P2 管理/写作触控目标（--touch-min=44px）", () => {
  test("写作：预览/专注/标签/可见性整行达到触控尺寸，工具栏粗指针放大", () => {
    const writing = read("client/src/page/writing.tsx");
    expect(writing).not.toContain("min-h-[32px] touch-manipulation");
    expect(writing).toContain("mobile-preview-button min-h-touch min-w-touch");
    expect(writing).toContain("[@media(pointer:coarse)]:min-w-touch");
    expect(writing).toContain("flex items-center justify-between min-h-touch cursor-pointer");
  });

  test("文件/设置/弹窗：操作区与小图标按钮达到触控尺寸", () => {
    const fm = read("client/src/components/file_manager/FileManager.tsx");
    expect(fm).toContain("w-full min-w-0 h-touch flex items-center justify-center");
    expect(fm).not.toContain("h-10");
    const settings = read("client/src/page/settings.tsx");
    expect(settings).toContain("!min-h-touch");
    expect(read("client/src/utils/thumb.css")).toContain(".SwitchRoot::after");
    for (const dialog of ["draft_dialog", "history_dialog"]) {
      const src = read(`client/src/components/${dialog}.tsx`);
      expect(src).toContain("min-w-touch min-h-touch flex items-center justify-center");
      expect(src).not.toContain("bg-blue-50");
    }
    expect(read("client/src/components/ArticleManagementTabs.tsx")).not.toContain("min-h-[36px]");
  });
});
