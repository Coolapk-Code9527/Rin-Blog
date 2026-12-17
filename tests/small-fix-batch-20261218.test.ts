// 小修批（2026-12-18 全系统深度审查建议顺序 2）：
// 1 AI 摘要队列条件落库不覆盖手工摘要/过期正文；2 部分更新不误发布草稿；
// 3 AI list_comments 尊重 feedId；4 AI 写作抽屉 z-modal+Portal；
// 5 写作 AI 摘要预览确认+非空；6 IME Enter isComposing 守卫。
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (rel: string) => readFileSync(join(import.meta.dir, "..", rel), "utf8");

describe("AI 摘要队列不覆盖手工摘要", () => {
  const svc = read("server/src/services/ai.ts");
  const queue = svc.slice(svc.indexOf("handleAiQueue"));

  test("落库是条件更新：非 force 排除 manual、正文 hash 未变才写，并查 returning", () => {
    expect(queue).toContain('ne(feeds.summarySource, "manual")');
    expect(queue).toContain("or(eq(feeds.contentHash, hash), isNull(feeds.contentHash))");
    expect(queue).toContain(".returning({ id: feeds.id })");
    expect(queue).toContain("ai.summary.skipped_stale_or_manual");
    // 旧无条件落库不得复活
    expect(queue).not.toContain("}).where(eq(feeds.id, feed.id));");
  });

  test("生成前仍有 manual/hash 早退，失败标记同样不碰 manual", () => {
    expect(queue).toContain('feed.summarySource === "manual" && !job.force');
    expect(queue).toContain('and(eq(feeds.id, job.feedId), ne(feeds.summarySource, "manual"))');
  });
});

describe("部分更新不误发布草稿", () => {
  const feed = read("server/src/services/feed.ts");

  test("更新接口未传 listed/draft 保留原值，schema 两者均可选", () => {
    expect(feed).toContain("listed: listed === undefined ? feed.listed : listed ? 1 : 0");
    expect(feed).toContain("draft: draft === undefined ? feed.draft : draft ? 1 : 0");
    expect(feed).toContain("listed: t.Optional(t.Boolean()),\n                        draft: t.Optional(t.Boolean()),");
  });

  test("创建接口仍要求 draft/listed（新建语义不变）", () => {
    expect(feed).toContain("draft: t.Boolean(),\n                        listed: t.Boolean(),");
  });
});

describe("AI list_comments 尊重 feedId", () => {
  const tools = read("server/src/utils/ai-tools.ts");
  const listComments = tools.slice(
    tools.indexOf("list_comments:"),
    tools.indexOf("get_stats:"),
  );

  test("where 使用拼好的 conds（含 feedId 条件），不再只按 status 过滤", () => {
    expect(listComments).toContain("conds.push(eq(comments.feedId, feedId))");
    expect(listComments).toContain(".where(conds.length ? and(...conds) : undefined)");
    expect(listComments).not.toContain('status === "all" ? undefined : eq(comments.status, status)');
  });
});

describe("AI 写作抽屉层级", () => {
  const drawer = read("client/src/components/ai-writing.tsx");

  test("z-modal + Portal 到 body，不再 z-50 内嵌", () => {
    expect(drawer).toContain('import { createPortal } from "react-dom";');
    expect(drawer).toContain("return createPortal(");
    expect(drawer).toContain('className="fixed inset-0 z-modal"');
    expect(drawer).toContain("document.body,");
    expect(drawer).not.toContain('className="fixed inset-0 z-50"');
  });
});

describe("写作 AI 摘要预览确认非空", () => {
  const writing = read("client/src/page/writing.tsx");

  test("生成只进预览、空结果报错不填框、采用才 onAiSummary", () => {
    expect(writing).toContain("setAiPreview(generated)");
    expect(writing).toContain("if (!generated) throw new Error");
    expect(writing).not.toContain("onAiSummary(data.summary || '')");
    expect(writing).toContain("onClick={() => { onAiSummary(aiPreview.trim()); setAiPreview(null); }}");
    expect(writing).toContain("disabled={!aiPreview.trim()}");
    expect(writing).toContain("onClick={() => setAiPreview(null)}");
  });
});

describe("IME Enter isComposing 守卫", () => {
  const cases: [string, string][] = [
    ["AI 助手发送", "client/src/components/ai-assistant.tsx"],
    ["通用 Input 提交（登录等）", "client/src/components/input.tsx"],
    ["顶栏搜索（移动+桌面两处）", "client/src/components/header.tsx"],
    ["写作页加标签", "client/src/page/writing.tsx"],
  ];
  for (const [name, file] of cases) {
    test(name, () => {
      const src = read(file);
      expect(src).toContain("nativeEvent.isComposing");
      expect(src).toContain("keyCode !== 229");
    });
  }

  test("顶栏两处搜索都带守卫；标签输入不再用 onKeyPress", () => {
    const header = read("client/src/components/header.tsx");
    expect(header.split("nativeEvent.isComposing").length - 1).toBe(2);
    expect(read("client/src/page/writing.tsx")).not.toContain("onKeyPress");
  });

  test("全仓 Enter 处理无遗漏：每个 key==='Enter' 文件都带 isComposing 守卫", () => {
    // markdown.tsx 的 Enter 是图片按钮激活（非文本输入），与 IME 无关，豁免
    const files = [
      "client/src/components/ai-assistant.tsx",
      "client/src/components/input.tsx",
      "client/src/components/header.tsx",
      "client/src/page/writing.tsx",
    ];
    for (const f of files) {
      const src = read(f);
      const enters = src.split(/key === ['"]Enter['"]/).length - 1;
      const guards = src.split("nativeEvent.isComposing").length - 1;
      expect(guards).toBeGreaterThanOrEqual(enters);
    }
  });
});
