import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isHttpUrl as clientIsHttpUrl, safeHttpUrl } from "../client/src/utils/safe-url";
import { isHttpUrl as serverIsHttpUrl, validateUrl } from "../server/src/utils/validation";
import { AUTH_CHANGED_EVENT } from "../client/src/utils/auth";

// P0 第 1-3 项：友链 URL 协议校验 / OAuth 回调登录态刷新 / 移动端目录入口

const ALLOWED = [
  "https://example.com",
  "http://example.com/path?q=1#frag",
  "HTTPS://EXAMPLE.COM/Avatar.PNG",
  "https://sub.example.co.uk:8443/a/b",
  "  https://example.com/trimmed  ",
];

const REJECTED: unknown[] = [
  "javascript:alert(1)",
  "JaVaScRiPt:alert(document.cookie)",
  "java\tscript:alert(1)",
  "java\nscript:alert(1)",
  " javascript:alert(1)",
  "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
  "vbscript:msgbox(1)",
  "file:///etc/passwd",
  "blob:https://example.com/550e8400-e29b-41d4-a716-446655440000",
  "ftp://example.com/file",
  "//evil.example/phish",
  "/relative/path",
  "example.com/no-scheme",
  "https://",
  "https://user:pass@example.com/",
  "https://exa mple.com/",
  "",
  "   ",
  null,
  undefined,
  123,
  {},
];

describe("友链 URL 协议白名单（前端/服务端同口径）", () => {
  test("http/https 放行", () => {
    for (const url of ALLOWED) {
      expect(clientIsHttpUrl(url)).toBe(true);
      expect(serverIsHttpUrl(url)).toBe(true);
    }
  });
  test("javascript:/data: 等危险与非法协议拒绝", () => {
    for (const url of REJECTED) {
      expect(clientIsHttpUrl(url)).toBe(false);
      expect(serverIsHttpUrl(url)).toBe(false);
    }
  });
  test("safeHttpUrl 存量渲染去毒：合法给 trim 后原值，非法给 undefined", () => {
    expect(safeHttpUrl("  https://example.com/a  ")).toBe("https://example.com/a");
    expect(safeHttpUrl("javascript:alert(1)")).toBeUndefined();
    expect(safeHttpUrl(undefined)).toBeUndefined();
  });
  test("服务端 validateUrl 同步收紧到 http/https", () => {
    expect(validateUrl("https://example.com", true).valid).toBe(true);
    expect(validateUrl("javascript:alert(1)", true).valid).toBe(false);
    expect(validateUrl(undefined, false).valid).toBe(true);
    expect(validateUrl(undefined, true).valid).toBe(false);
  });
});

// 以下为接线回归守卫：纯函数测不到 JSX 互斥与事件派发，
// 用源码断言锁住本次修复的关键接线，防止日后重构悄悄退回。
const read = (rel: string) => readFileSync(join(import.meta.dir, "..", rel), "utf8");

describe("OAuth 回调登录态刷新接线", () => {
  test("callback 换 token 后派发事件并失效查询", () => {
    const src = read("client/src/page/callback.tsx");
    expect(src).toContain("notifyAuthChanged()");
    expect(src).toContain("invalidateQueries()");
    // 写 cookie 必须在派发之前，App 监听时才能读到新 token
    expect(src.indexOf("setCookie('token'")).toBeLessThan(src.indexOf("notifyAuthChanged()"));
  });
  test("App 监听事件重拉 profile", () => {
    const src = read("client/src/App.tsx");
    expect(src).toContain("addEventListener(AUTH_CHANGED_EVENT");
    expect(AUTH_CHANGED_EVENT).toBe("rin:auth-changed");
  });
});

describe("移动端文章目录入口可见性接线", () => {
  test("TOCHeader 自身 lg:hidden（桌面走侧栏目录）", () => {
    expect(read("client/src/components/toc-header.tsx")).toContain('className="lg:hidden"');
  });
  test("header 的 children 不再位于 hidden lg:flex 导航容器内（互斥永不可见）", () => {
    const src = read("client/src/components/header.tsx");
    expect(src).not.toMatch(/hidden lg:flex[^>]*>\s*<NavBar[^>]*\/>\s*\{children\}/);
    // children 仍被渲染（移到右侧操作区），不是直接删掉入口
    expect(src).toContain("{children}");
  });
  test("友链页存量渲染走 safeHttpUrl 且外链带 rel", () => {
    const src = read("client/src/page/friends.tsx");
    expect(src).toContain("safeHttpUrl(friend.url)");
    expect(src).toContain("safeHttpUrl(friend.avatar)");
    expect(src).toContain('rel={safeUrl ? "noopener noreferrer"');
    expect(src).not.toContain("href={friend.url}");
  });
});
