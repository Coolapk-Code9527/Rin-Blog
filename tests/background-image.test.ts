import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// 背景图加载不出回归（2026-12-17）：
// 1. App 从服务器拉到新配置只写 sessionStorage 不派发 configUpdated，
//    BackgroundProvider 挂载时读旧缓存后永不更新，服务端改的
//    background.enabled/url 要等下一次整页刷新才生效。
// 2. 预加载失败/超时后背景层 opacity 永久 0，CSS 图到了也看不见。
// 3. background.image_url 同义键未兜底。

const read = (rel: string) => readFileSync(join(import.meta.dir, "..", rel), "utf8");

describe("背景图配置刷新与可见性", () => {
  test("App 拉取服务器配置后派发 configUpdated 通知订阅方", () => {
    const app = read("client/src/App.tsx");
    const writeIdx = app.indexOf("sessionStorage.setItem('config'");
    const dispatchIdx = app.indexOf("window.dispatchEvent(new Event('configUpdated'))", writeIdx);
    expect(writeIdx).toBeGreaterThan(-1);
    expect(dispatchIdx).toBeGreaterThan(writeIdx);
  });

  test("预加载失败也放行 CSS background（opacity 不永久为 0）", () => {
    const mgr = read("client/src/components/BackgroundManager.tsx");
    expect(mgr).toContain("state.isImageLoaded || state.error ? 1 : 0");
  });

  test("background.url 为空时兜底 background.image_url", () => {
    const ctx = read("client/src/context/BackgroundContext.tsx");
    expect(ctx).toContain("background.image_url");
  });

  test("背景层不用负 z-index（会被 body 不透明底色盖住整页纯白）", () => {
    const mgr = read("client/src/components/BackgroundManager.tsx");
    expect(mgr).toContain("zIndex: 0");
    expect(mgr).not.toContain("zIndex: -1");
    // 前提证据：body 确有不透明底色，负层必然被盖
    const css = read("client/src/index.css");
    expect(css).toContain("background-color: var(--bg-primary)");
  });

  test("同值配置重复触发不重置已加载背景", () => {
    const ctx = read("client/src/context/BackgroundContext.tsx");
    expect(ctx).toContain("lastConfigRef");
    expect(ctx).toContain("last.enabled === enabled && last.url === url");
  });
});
