import { describe, expect, test } from "bun:test";
// jsdom 仅测试注入 DOMParser（生产走浏览器全局 DOMParser，零新增依赖）
import { JSDOM } from "jsdom";
import { ConfigUpdateManager } from "../client/src/utils/ConfigUpdateManager";
import { sanitizePreviewHtml } from "../client/src/utils/sanitizeHtml";

const parser = new new JSDOM("").window.DOMParser();
const clean = (html: string) => sanitizePreviewHtml(html, parser as any);

/** 输出重解析后不得出现任何非白名单面：危险标签、on*、style/class/id。 */
function assertClean(html: string) {
  const doc = parser.parseFromString(html, "text/html");
  const banned = new Set([
    "script", "style", "iframe", "form", "input", "button", "select",
    "textarea", "object", "embed", "svg", "math", "template", "noscript",
    "link", "meta", "base", "video", "audio", "frame", "frameset",
  ]);
  doc.querySelectorAll("*").forEach((el) => {
    expect(banned.has(el.tagName.toLowerCase())).toBe(false);
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      expect(name.startsWith("on")).toBe(false);
      expect(["style", "class", "id", "srcdoc", "formaction", "action"]).not.toContain(name);
      if (name === "href" || name === "src") {
        expect(attr.value.replace(/[\t\r\n ]/g, "").toLowerCase())
          .not.toMatch(/^(javascript:|vbscript:|data:text\/html|data:image\/svg)/);
      }
    }
  });
  return doc;
}

describe("ConfigUpdateManager 回调互清修复（P0-7）", () => {
  function makeManager(postImpl?: (type: string, updates: any) => Promise<void>) {
    const posts: Array<{ type: string; updates: any }> = [];
    const manager = new ConfigUpdateManager({
      debounceDelay: 0,
      updateClientStorage: () => {},
      postConfig: async (type, updates) => {
        posts.push({ type, updates });
        if (postImpl) await postImpl(type, updates);
      },
    });
    return { manager, posts };
  }

  test("缓存失效回调不被保存动作清除，多设置项回调互不清除", async () => {
    const { manager, posts } = makeManager();
    const invalidated: string[] = [];
    const done: string[] = [];
    // 设置页挂载时注册的持久缓存失效回调
    manager.addCallbacks(undefined, undefined, (type) => invalidated.push(type));
    // 连改两个设置项（旧 setCallbacks 会清掉缓存回调与先改项回调）
    manager.addOneShotCallbacks("client", "a.enabled", () => done.push("a"));
    manager.enqueueUpdate("client", "a.enabled", true);
    manager.addOneShotCallbacks("client", "b.enabled", () => done.push("b"));
    manager.enqueueUpdate("client", "b.enabled", false);
    await manager.flushAll();

    expect(posts).toEqual([{ type: "client", updates: { "a.enabled": true, "b.enabled": false } }]);
    expect(done.sort()).toEqual(["a", "b"]);
    expect(invalidated).toEqual(["client"]);

    // 第二次保存：缓存失效仍在（恢复），一次性回调不重复触发
    manager.enqueueUpdate("server", "x", 1, true);
    await manager.flushAll();
    expect(invalidated).toEqual(["client", "server"]);
    expect(done.sort()).toEqual(["a", "b"]);
  });

  test("失败时各 key 错误回调都触发、缓存不失效、一次性回调注销", async () => {
    const { manager } = makeManager(async () => { throw new Error("boom"); });
    const invalidated: string[] = [];
    const errors: string[] = [];
    manager.addCallbacks(undefined, undefined, (type) => invalidated.push(type));
    manager.addOneShotCallbacks("client", "a", undefined, (e) => errors.push(`a:${e}`));
    manager.enqueueUpdate("client", "a", 1);
    manager.addOneShotCallbacks("client", "b", undefined, (e) => errors.push(`b:${e}`));
    manager.enqueueUpdate("client", "b", 2);
    await manager.flushAll();
    expect(errors.sort()).toEqual(["a:boom", "b:boom"]);
    expect(invalidated).toEqual([]);
  });

  test("同 key 连改只认最后一次回调与最后的值", async () => {
    const { manager, posts } = makeManager();
    const done: string[] = [];
    manager.addOneShotCallbacks("client", "k", () => done.push("first"));
    manager.enqueueUpdate("client", "k", 1);
    manager.addOneShotCallbacks("client", "k", () => done.push("second"));
    manager.enqueueUpdate("client", "k", 2);
    await manager.flushAll();
    expect(done).toEqual(["second"]);
    expect(posts).toEqual([{ type: "client", updates: { k: 2 } }]);
  });

  test("旧 setCallbacks 不再清空他人回调；抛错回调不阻断缓存失效", async () => {
    const { manager } = makeManager();
    const events: string[] = [];
    manager.addCallbacks(undefined, undefined, () => events.push("invalidate"));
    manager.setCallbacks(() => { throw new Error("cb fail"); });
    manager.setCallbacks(() => events.push("success"));
    manager.enqueueUpdate("client", "k", 1, true);
    await manager.flushAll();
    expect(events).toEqual(["invalidate", "success"]);
  });

  test("在途请求期间入队不丢失且不并发发送（防乱序覆盖）", async () => {
    let release!: () => void;
    let concurrent = 0;
    let maxConcurrent = 0;
    const { manager, posts } = makeManager(async () => {
      concurrent++;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      await new Promise<void>((r) => { release = r; });
      concurrent--;
    });
    manager.enqueueUpdate("client", "a", 1, true);
    manager.enqueueUpdate("client", "b", 2, true);
    release();
    // 第二批在途时同样放行
    await new Promise((r) => setTimeout(r, 0));
    release();
    await manager.flushAll();
    expect(maxConcurrent).toBe(1);
    expect(posts.map((p) => p.updates)).toEqual([{ a: 1 }, { b: 2 }]);
  });

  test("持久回调清理函数幂等且只移除自己", async () => {
    const { manager } = makeManager();
    const events: string[] = [];
    const cleanup = manager.addCallbacks(() => events.push("gone"));
    manager.addCallbacks(() => events.push("kept"));
    cleanup();
    cleanup();
    manager.enqueueUpdate("client", "k", 1, true);
    await manager.flushAll();
    expect(events).toEqual(["kept"]);
  });
});

describe("sanitizePreviewHtml 白名单清洗（P0-8）", () => {
  test("脚本/事件属性/危险 URL/表单/iframe/样式劫持全部清除", () => {
    const out = clean(`
      <div class="fixed inset-0 z-[9999]" id="x" style="position:fixed;inset:0;background:red" onclick="alert(1)">
        <script>alert(1)</script>
        <img src="x" onerror="alert(1)">
        <a href="javascript:alert(1)">点我</a>
        <form action="https://evil.example"><input name="pw" type="password"><button>登录</button></form>
        <iframe src="https://evil.example"></iframe>
        <p onmouseover="alert(1)">正文</p>
      </div>`);
    assertClean(out);
    expect(out).toContain("正文");
    expect(out).not.toContain("登录");
    expect(out).not.toContain("evil.example");
  });

  test("mXSS foreign content 载荷重解析后仍干净", () => {
    const payloads = [
      `<math><mtext><table><mglyph><style><!--</style><img title="--><img src=1 onerror=alert(1)//">`,
      `<svg><animate onbegin=alert(1) attributeName=x dur=1s></animate></svg><p>ok</p>`,
      `<form><math><mtext></form><form><mglyph><style></math><img src onerror=alert(1)>`,
      `<noscript><p title="</noscript><img src=x onerror=alert(1)>">`,
      `<template><img src=x onerror=alert(1)></template><p>ok</p>`,
      `<math><annotation-xml encoding="text/html"><script>alert(1)</script></annotation-xml></math>`,
    ];
    for (const payload of payloads) {
      const out = clean(payload);
      // assertClean 已把输出重解析并逐元素断言无危险标签/on*/style/class/id
      assertClean(out);
    }
  });

  test("URL 协议白名单含混淆写法；外链强制 noopener", () => {
    const out = clean(`
      <a href="java\tscript:alert(1)">1</a>
      <a href="&#106;avascript:alert(1)">2</a>
      <a href=" data:text/html,<script>alert(1)</script>">3</a>
      <a href="vbscript:msgbox">4</a>
      <a href="https://example.com/x">5</a>
      <a href="#section">6</a>
      <a href="mailto:a@example.com">7</a>
      <a href="//example.com/proto">8</a>`);
    const doc = assertClean(out);
    const links = Array.from(doc.querySelectorAll("a"));
    for (const a of links.slice(0, 4)) expect(a.hasAttribute("href")).toBe(false);
    expect(links[4].getAttribute("href")).toBe("https://example.com/x");
    expect(links[4].getAttribute("rel")).toBe("noopener noreferrer");
    expect(links[4].getAttribute("target")).toBe("_blank");
    expect(links[5].getAttribute("href")).toBe("#section");
    expect(links[5].hasAttribute("target")).toBe(false);
    expect(links[6].getAttribute("href")).toBe("mailto:a@example.com");
    expect(links[7].getAttribute("href")).toBe("https://example.com/proto");
  });

  test("图片：docx data URI 放行，svg data 与危险 src 拒绝", () => {
    const png = "data:image/png;base64,iVBORw0KGgo=";
    const out = clean(`
      <img src="${png}" alt="docx图">
      <img src="data:image/svg+xml,<svg onload=alert(1)>" alt="svg">
      <img src="https://example.com/a.png" alt="外图" width="100" height="x" srcset="https://evil.example 2x">`);
    const doc = assertClean(out);
    const imgs = Array.from(doc.querySelectorAll("img"));
    expect(imgs.length).toBe(2);
    expect(imgs[0].getAttribute("src")).toBe(png);
    expect(imgs[1].getAttribute("width")).toBe("100");
    expect(imgs[1].hasAttribute("height")).toBe(false);
    expect(imgs[1].hasAttribute("srcset")).toBe(false);
    expect(imgs[1].getAttribute("referrerpolicy")).toBe("no-referrer");
  });

  test("docx 正常结构保留：标题/强调/表格/列表/链接", () => {
    const out = clean(`
      <h1>标题</h1><p>正文<strong>加粗</strong><em>斜体</em></p>
      <table><tr><th colspan="2" onmouseover="x">表头</th></tr><tr><td>a</td><td>b</td></tr></table>
      <ol start="3"><li>三</li></ol>
      <blockquote><p>引用</p></blockquote>`);
    const doc = assertClean(out);
    expect(doc.querySelector("h1")?.textContent).toBe("标题");
    expect(doc.querySelector("strong")?.textContent).toBe("加粗");
    expect(doc.querySelector("th")?.getAttribute("colspan")).toBe("2");
    expect(doc.querySelector("ol")?.getAttribute("start")).toBe("3");
    expect(doc.querySelector("blockquote")?.textContent).toContain("引用");
  });

  test("未知标签解包保留文本；深嵌套不崩", () => {
    const out = clean(`<my-widget><span>保留</span></my-widget>${"<div>".repeat(500)}深${"</div>".repeat(500)}`);
    assertClean(out);
    expect(out).toContain("保留");
  });
});
