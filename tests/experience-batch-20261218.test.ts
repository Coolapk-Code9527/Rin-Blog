// 体感依赖批（2026-12-18 全系统深度审查建议顺序 4）：
// AI 入口随开关隐藏、ai-settings 加载失败错误态重试、三弹窗焦点管理、
// 额度提示、写作失败保留旧结果、助手静默失败提示、测试连接测当前配置、
// 悬浮钮对齐、html lang 更新、日期 locale、文章卡嵌套交互、移动菜单
// 焦点、xlsx/FileManager 懒加载拆包（依赖只做安全小步，不升大版本）。
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { formatDate, formatDateTime, formatNumber } from "../client/src/utils/date";

const read = (rel: string) => readFileSync(join(import.meta.dir, "..", rel), "utf8");

describe("AI 入口随开关隐藏", () => {
  test("服务端轻量状态接口 admin-only，只暴露开关与额度", () => {
    const svc = read("server/src/services/ai.ts");
    const status = svc.slice(svc.indexOf('.get("/status"'), svc.indexOf('.get("/settings"'));
    expect(status).toContain('if (!admin) { set.status = 401; return "Unauthorized"; }');
    expect(status).toContain("assistantEnabled: settings.assistantEnabled");
    expect(status).toContain("writingEnabled: settings.writingEnabled");
    expect(status).toContain("imageEnabled: settings.imageEnabled");
    expect(status).toContain("dailyLimit: settings.dailyLimit");
    expect(status).not.toContain("apiKey");
  });

  test("共享 store：未知放行、已知关闭隐藏，设置保存后刷新", () => {
    const hook = read("client/src/hooks/useAiStatus.ts");
    expect(hook).toContain("if (!status) return true;");
    expect(hook).toContain("if (!status.enabled) return false;");
    expect(hook).toContain("export function refreshAiStatus()");
    expect(read("client/src/components/ai-settings.tsx")).toContain("refreshAiStatus(); // 入口显隐");
  });

  test("各入口都门控：悬浮钮/头像菜单/App 挂载/写作三处/文件管理", () => {
    expect(read("client/src/components/ai-assistant-button.tsx"))
      .toContain('aiEntryVisible(aiStatus, "assistant")');
    expect(read("client/src/components/header.tsx"))
      .toContain("aiEntryVisible(aiStatus, 'assistant')");
    expect(read("client/src/App.tsx"))
      .toContain("aiEntryVisible(aiStatus, 'assistant')");
    const writing = read("client/src/page/writing.tsx");
    expect(writing).toContain("aiEntryVisible(aiStatus, 'image')");
    expect(writing).toContain("aiEntryVisible(aiStatus, 'summary')");
    expect(writing).toContain("aiEntryVisible(aiStatus, 'writing')");
    expect(writing).toContain("onAiAction={showAiWriting ? startAiWriting : undefined}");
    expect(read("client/src/components/file_manager/FileManager.tsx"))
      .toContain("aiEntryVisible(aiStatus, 'image')");
  });
});

describe("ai-settings 加载失败错误态重试", () => {
  const src = read("client/src/components/ai-settings.tsx");
  test("load 失败进错误态带重试，不再永久加载中", () => {
    expect(src).toContain("const [loadError, setLoadError]");
    expect(src).toContain('t("ai.load_failed"');
    expect(src).toContain("onClick={() => { load(); loadPending(); }}");
    expect(src).not.toContain("showToast(e instanceof Error ? e.message : String(e));\n        }\n    }, [showToast]);");
  });
  test("待审队列失败显式提示+重试，不再静默", () => {
    expect(src).toContain("const [pendingError, setPendingError]");
    expect(src).toContain('t("ai.comment_pending_failed"');
  });
});

describe("三弹窗焦点管理", () => {
  test("底座：初始焦点 data-autofocus 优先、关闭恢复焦点、遮罩不进 Tab 序", () => {
    const cfg = read("client/src/utils/modal-config.ts");
    expect(cfg).toContain("previouslyFocused");
    expect(cfg).toContain("previouslyFocused.focus()");
    expect(cfg).toContain("'[data-autofocus]'");
    expect(cfg).toContain("data-focus-skip");
  });
  test("助手/写作/生图都套 useModalKeyboard+BodyLock，遮罩跳过焦点", () => {
    for (const f of ["ai-assistant", "ai-writing", "ai-image"]) {
      const src = read(`client/src/components/${f}.tsx`);
      expect(src).toContain("useModalKeyboard(");
      expect(src).toContain("useModalBodyLock(");
      expect(src).toContain("data-autofocus");
    }
    expect(read("client/src/components/ai-assistant.tsx")).toContain("data-focus-skip");
    expect(read("client/src/components/ai-writing.tsx")).toContain("data-focus-skip");
    // 生图此前无 Esc，现在由 hook 统一处理
    expect(read("client/src/components/ai-image.tsx")).toContain("useModalKeyboard(open, onClose)");
  });
});

describe("额度提示", () => {
  test("统一组件挂助手/写作/生图，接近与达上限有区分", () => {
    const quota = read("client/src/components/ai-quota.tsx");
    expect(quota).toContain("quota_exhausted");
    expect(quota).toContain("ratio >= 0.8");
    for (const f of ["ai-assistant", "ai-writing", "ai-image"]) {
      expect(read(`client/src/components/${f}.tsx`)).toContain("<AiQuotaHint");
    }
  });
});

describe("写作失败保留旧结果", () => {
  const src = read("client/src/components/ai-writing.tsx");
  test("同一请求重新生成不清旧结果，新请求才清", () => {
    expect(src).toContain("const isRegenerate = lastRequestRef.current === req;");
    expect(src).toContain('if (!isRegenerate) { setResult(""); setSuggestions([]);');
    expect(src).toContain("writing_kept_previous");
    // 旧结果在 error/busy 时仍可接受（不再 !error 门控）
    expect(src).not.toContain("!busy && !error && !isSuggest && result");
    expect(src).toContain("{!busy && !isSuggest && result && (");
  });
  test("生图失败保留旧预览并提示", () => {
    expect(read("client/src/components/ai-image.tsx")).toContain("image_kept_previous");
  });
});

describe("助手静默失败提示", () => {
  const src = read("client/src/components/ai-assistant.tsx");
  test("历史加载失败显式报错+重试，不再假装暂无历史", () => {
    expect(src).toContain("const [historyError, setHistoryError]");
    expect(src).toContain("assistant_history_failed");
    expect(src).not.toContain("/* 历史加载失败不挡对话 */");
  });
  test("待确认操作加载失败带重试；发送失败恢复输入", () => {
    expect(src).toContain("action_pending_failed");
    expect(src).toContain("setInput((prev) => prev || message);");
  });
});

describe("测试连接测当前配置", () => {
  test("服务端接受表单覆盖、不落库、未保存 key 只用于本次", () => {
    const svc = read("server/src/services/ai.ts");
    const testRoute = svc.slice(svc.indexOf('.post("/test"'), svc.indexOf('"/summary/preview"'));
    expect(testRoute).toContain("settings.provider = body.provider");
    expect(testRoute).toContain("settings.model = body.model.trim()");
    expect(testRoute).toContain("apiKeyOverride: body?.apiKey");
    expect(testRoute).toContain("ignoreEnabled: true");
    expect(testRoute).not.toContain("saveApiKey");
    expect(testRoute).not.toContain("config.save");
    const util = read("server/src/utils/ai.ts");
    expect(util).toContain("opts?.apiKeyOverride?.trim() || await loadApiKey()");
  });
  test("前端传当前表单并提示不自动保存", () => {
    const src = read("client/src/components/ai-settings.tsx");
    expect(src).toContain("provider: form.provider, model: form.model,");
    expect(src).toContain("test_current_hint");
    expect(src).not.toContain('aiFetch("/ai/test", { method: "POST", body: "{}" })');
  });
});

describe("悬浮钮对齐", () => {
  test("三钮同一堆叠容器，各自不再 fixed 算 bottom/right", () => {
    const app = read("client/src/App.tsx");
    expect(app).toContain("flex flex-col items-end gap-3");
    expect(app).toContain("bottom-[calc(1.25rem+env(safe-area-inset-bottom))]");
    expect(app).not.toContain("fixed right-5 bottom-5");
    expect(read("client/src/components/GlobalMusicPlayer.tsx")).not.toContain("fixed right-4");
    expect(read("client/src/components/ai-assistant-button.tsx")).not.toContain("fixed right-4");
    expect(read("client/src/components/ai-assistant-button.tsx")).not.toContain("8.5rem");
  });
});

describe("html lang 更新", () => {
  test("运行时随 languageChanged 同步，首屏按已保存语言", () => {
    const main = read("client/src/main.tsx");
    expect(main).toContain("document.documentElement.lang = lang;");
    expect(main).toContain("'languageChanged'");
    const html = read("client/index.html");
    expect(html).toContain("localStorage.getItem('i18nextLng')");
    expect(html).toContain("document.documentElement.lang = 'zh-CN'");
  });
});

describe("日期 locale", () => {
  test("纯函数按 locale 格式化、无效日期返回空串", () => {
    const d = new Date(2026, 11, 18, 9, 5);
    expect(formatDate(d, "zh-CN")).toContain("2026");
    expect(formatDate(d, "en-US")).toContain("2026");
    expect(formatDate("not-a-date", "zh-CN")).toBe("");
    expect(formatDate(null, "zh-CN")).toBe("");
    expect(formatDateTime(d, "ja")).toContain("2026");
    expect(formatNumber(1234567, "en-US")).toBe("1,234,567");
  });
  test("界面不再有无参 toLocaleDateString/toLocaleString", () => {
    for (const f of [
      "client/src/page/feed.tsx",
      "client/src/components/feed_card.tsx",
      "client/src/components/file_manager/FileManager.tsx",
      "client/src/components/draft_dialog.tsx",
      "client/src/components/history_dialog.tsx",
      "client/src/components/ai-settings.tsx",
    ]) {
      const src = read(f);
      expect(src).not.toContain("toLocaleDateString()");
      expect(src).not.toContain(").toLocaleString()");
    }
    // 写作页日期插入跟随界面语言，不写死 zh-CN
    expect(read("client/src/page/writing.tsx")).not.toContain("toLocaleDateString('zh-CN')");
  });
});

describe("文章卡嵌套交互", () => {
  test("整卡 article+拉伸链接，标签真链接浮于覆盖层之上", () => {
    const card = read("client/src/components/feed_card.tsx");
    expect(card).toContain("<article");
    expect(card).toContain('className="absolute inset-0 z-[1]');
    expect(card).toContain("relative z-raised mt-auto");
    expect(card).not.toContain("</Link>\n    )");
    const tag = read("client/src/components/hashtag.tsx");
    expect(tag).toContain("<Link");
    expect(tag).toContain("href={`/hashtag/${encodeURIComponent(name)}`}");
    expect(tag).not.toContain('role="link"');
    expect(tag).not.toContain("<button");
  });
});

describe("移动菜单焦点", () => {
  const header = read("client/src/components/header.tsx");
  test("套焦点陷阱、aria-controls 指向面板、面板有 dialog 标签", () => {
    expect(header).toContain("useModalKeyboard(isOpen, onClose);");
    expect(header).toContain('aria-controls="mobile-menu-panel"');
    expect(header).toContain('id="mobile-menu-panel"');
    expect(header).toContain('aria-haspopup="dialog"');
  });
});

describe("xlsx/FileManager 懒加载拆包", () => {
  test("FilePreview 四重库动态导入，无静态导入", () => {
    const preview = read("client/src/components/file_manager/FilePreview.tsx");
    expect(preview).toContain("import('xlsx')");
    expect(preview).toContain("import('mammoth')");
    expect(preview).toContain("import('epubjs')");
    expect(preview).toContain("import('jszip')");
    expect(preview).not.toContain("from 'xlsx'");
    expect(preview).not.toContain("from 'mammoth'");
    expect(preview).not.toContain("from 'epubjs'");
  });
  test("FileManager 本身懒加载预览组件、JSZip 按需导入", () => {
    const fm = read("client/src/components/file_manager/FileManager.tsx");
    expect(fm).toContain("(React as any).lazy(() =>");
    expect(fm).toContain("import('./FilePreview')");
    expect(fm).toContain("await import('jszip')");
    expect(fm).not.toContain("import JSZip from 'jszip'");
    expect(fm).not.toContain("import { FilePreview } from './FilePreview'");
  });
  test("依赖未做大版本冒险：xlsx/vite 主版本不变", () => {
    const pkg = JSON.parse(read("client/package.json"));
    expect(pkg.dependencies.xlsx).toBe("^0.18.5");
    expect(pkg.devDependencies.vite).toBe("^5.2.0");
  });
});

describe("四语言新键齐全", () => {
  test("ai 新键四语一致", () => {
    const keys = ["quota_hint", "quota_exhausted", "load_failed", "test_ok_current",
      "test_current_hint", "writing_kept_previous", "image_kept_previous",
      "assistant_history_failed", "action_pending_failed", "comment_pending_failed"];
    for (const lng of ["en", "zh-CN", "zh-TW", "ja"]) {
      const d = JSON.parse(read(`client/public/locales/${lng}/translation.json`));
      for (const k of keys) expect(d.ai[k]).toBeTruthy();
    }
  });
});
