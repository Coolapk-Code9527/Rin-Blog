import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ConfigWrapper, defaultClientConfig } from "../client/src/state/config";
import { getAuthorConfig } from "../client/src/utils/sidebarConfig";
import { findTopmostModal } from "../client/src/utils/modal-config";

// P1 全局组：侧边栏 Hooks/ErrorBoundary、确认弹窗 Enter、焦点陷阱、
// 隐藏登录移动端、音乐统一、社交平台、侧边栏/抽屉可达、滚动恢复、
// 回调失败与 token 清理、Toast、Ctrl+K、配置空值

const read = (rel: string) => readFileSync(join(import.meta.dir, "..", rel), "utf8");

describe("配置清空尊重用户（空值不被默认值顶回）", () => {
  test("明确存在的空字符串/false/0 原样返回", () => {
    const c = new ConfigWrapper(
      { "author.bio": "", "login.enabled": false, "music.volume": 0 },
      defaultClientConfig,
    );
    expect(c.get("author.bio")).toBe("");
    expect(c.get("login.enabled")).toBe(false);
    expect(c.get("music.volume")).toBe(0);
  });
  test("键缺失或 null 才用默认值", () => {
    const c = new ConfigWrapper({ "author.bio": null }, defaultClientConfig);
    expect(c.get("author.bio")).toBe(defaultClientConfig.get("author.bio"));
    expect(c.get("author.name")).toBe(defaultClientConfig.get("author.name"));
  });
  test("getAuthorConfig 清空姓名/简介不顶回默认文案", () => {
    const c = new ConfigWrapper({ "author.name": "", "author.bio": "" }, defaultClientConfig);
    const author = getAuthorConfig(c);
    expect(author.name).toBe("");
    expect(author.bio).toBe("");
  });
});

describe("6 个社交平台填了能显示", () => {
  test("getAuthorConfig 读全 12 个平台", () => {
    const platforms = [
      "github", "email", "wechat", "twitter", "telegram", "qq",
      "bilibili", "youtube", "weibo", "instagram", "linkedin", "discord",
    ];
    const raw: Record<string, string> = {};
    for (const p of platforms) raw[`author.social.${p}`] = `user-${p}`;
    const author = getAuthorConfig(new ConfigWrapper(raw, defaultClientConfig));
    for (const p of platforms) {
      expect((author.social as Record<string, string>)[p]).toBe(`user-${p}`);
    }
  });
  test("侧边栏资料卡不再把图标截断到 6 个", () => {
    const src = read("client/src/components/sidebar/ProfileCard.tsx");
    expect(src).not.toContain("maxIcons: 6");
  });
});

describe("焦点陷阱抓最上层弹窗", () => {
  const fakeEl = (visible: boolean) =>
    ({ getClientRects: () => (visible ? [{}] : []) }) as unknown as HTMLElement;
  test("多个弹窗时取最后一个可见的", () => {
    const a = fakeEl(true), b = fakeEl(true), hidden = fakeEl(false);
    const root = { querySelectorAll: () => [a, b, hidden] } as unknown as ParentNode;
    expect(findTopmostModal(root)).toBe(b);
  });
  test("无可见弹窗返回 null", () => {
    const root = { querySelectorAll: () => [fakeEl(false)] } as unknown as ParentNode;
    expect(findTopmostModal(root)).toBeNull();
  });
});

// 以下为接线回归守卫：纯函数测不到 JSX/Hook 顺序与事件接线，
// 用源码断言锁住本次修复的关键点，防止重构悄悄退回。
describe("侧边栏 Hooks 顺序与根 ErrorBoundary", () => {
  test("SidebarContainer useEffect 在 enabled 早退之前", () => {
    const src = read("client/src/components/sidebar/SidebarContainer.tsx");
    expect(src.indexOf("React.useEffect")).toBeLessThan(src.indexOf("if (!sidebarConfig.enabled)"));
    expect(src).toContain("<ErrorBoundary");
  });
  test("AnnouncementCard useMemo 在 enabled 早退之前", () => {
    const src = read("client/src/components/sidebar/AnnouncementCard.tsx");
    expect(src.indexOf("React.useMemo")).toBeLessThan(src.indexOf("if (!announcementConfig.enabled"));
  });
  test("main.tsx 根节点有 ErrorBoundary 兜底", () => {
    const src = read("client/src/main.tsx");
    expect(src).toContain("<ErrorBoundary");
    expect(src.indexOf("<ErrorBoundary")).toBeLessThan(src.indexOf("<App />"));
  });
});

describe("确认弹窗 Enter 不绕过取消", () => {
  test("Enter 只在非交互元素上触发确认", () => {
    const src = read("client/src/utils/modal-config.ts");
    expect(src).toContain("!isInteractiveTarget(event.target)");
    expect(src).toContain("modalKeyboardStack");
  });
});

describe("隐藏登录移动端同口径", () => {
  test("抽屉登录按钮受 login.enabled 控制，页脚连击保留", () => {
    const header = read("client/src/components/header.tsx");
    expect(header).toContain("!config.get<boolean>('login.enabled') ? null");
    const footer = read("client/src/components/footer.tsx");
    expect(footer).toContain("onDoubleClick");
    expect(footer).toContain("if(!loginEnabled)");
  });
});

describe("音乐统一一套、空格不劫持", () => {
  test("侧边栏播放器无自带 audio/自动播放/空格监听，走全局上下文", () => {
    const src = read("client/src/components/sidebar/MusicPlayer.tsx");
    expect(src).not.toMatch(/<audio\s/);
    expect(src).not.toContain("Space");
    expect(src).not.toContain("autoplay");
    expect(src).toContain("useMusic()");
  });
  test("全局只有一个 audio 元素（MusicContext）", () => {
    const ctx = read("client/src/context/MusicContext.tsx");
    expect(ctx.match(/<audio\s/g)?.length).toBe(1);
    expect(ctx).toContain("seek");
    expect(ctx).toContain("setVolume");
  });
});

describe("侧边栏底部与抽屉短屏可达", () => {
  test("sticky 侧边栏限高可滚", () => {
    const src = read("client/src/components/layout/ArticleListLayout.tsx");
    expect(src).toContain("max-h-[calc(100dvh-6.5rem)]");
    expect(src).toContain("overflow-y-auto");
  });
  test("抽屉容器短屏可滚、导航无 min-height 硬限", () => {
    const css = read("client/src/index.css");
    const container = css.slice(css.indexOf(".mobile-sidebar-container"));
    expect(container).toContain("overflow-y: auto");
    const nav = css.slice(css.indexOf(".mobile-sidebar-nav {"), css.indexOf(".mobile-sidebar-touch-optimized"));
    expect(nav).not.toContain("min-height: 200px");
  });
});

describe("路由滚动恢复", () => {
  test("App 有 ScrollRestoration：push 回顶、popstate 恢复", () => {
    const src = read("client/src/App.tsx");
    expect(src).toContain("function ScrollRestoration()");
    expect(src).toContain("popstate");
    expect(src).toContain("scrollRestoration = 'manual'");
    expect(src).toContain("<ScrollRestoration />");
  });
});

describe("回调溢出/静默失败/legacy token 清理", () => {
  test("失败停页提示、URL 抹除 code/token、无 w-screen 溢出", () => {
    const src = read("client/src/page/callback.tsx");
    expect(src).not.toContain('className="w-screen');
    expect(src).toContain("setFailed(true)");
    expect(src).toContain("replaceState");
    // 成功与失败路径都 scrub
    expect(src.match(/scrubUrl\(\)/g)?.length).toBeGreaterThanOrEqual(2);
  });
});

describe("Toast 不遮顶栏不抢焦点", () => {
  test("位置在顶栏下方、层级 TOAST、无自动聚焦/全局 Esc", () => {
    const src = read("client/src/components/toast/Toast.tsx");
    expect(src).toContain("top-[calc(4.5rem+env(safe-area-inset-top))]");
    expect(src).toContain("MODAL_Z_INDEX.TOAST");
    expect(src).not.toContain(".focus()");
    expect(src).not.toContain("document.addEventListener('keydown'");
  });
});

describe("Ctrl+K 不劫持输入", () => {
  test("输入框/可编辑/弹窗内不触发", () => {
    const src = read("client/src/components/header.tsx");
    expect(src).toContain("isContentEditable");
    expect(src).toContain("monaco-editor");
    expect(src).toContain("e.key.toLowerCase() !== 'k'");
  });
});
