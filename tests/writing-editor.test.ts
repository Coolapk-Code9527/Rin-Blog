import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  makeUploadToken,
  uploadPlaceholder,
  findUploadPlaceholder,
  replaceUploadPlaceholder,
  removeUploadPlaceholder,
  processUploadQueue,
  SaveTracker,
  shouldWarnBeforeUnload,
} from "../client/src/utils/writingEditor";

describe("粘贴/拖拽上传占位符（P0-4/5/6）", () => {
  test("占位符不含 base64/data URL，失败移除后不留标记", () => {
    const token = makeUploadToken();
    const ph = uploadPlaceholder("截图.png", token, "上传中...");
    expect(ph).not.toContain("data:");
    expect(ph).not.toContain("base64");
    const doc = `前文\n${ph}后文`;
    expect(removeUploadPlaceholder(doc, token)).toBe("前文\n后文");
  });

  test("成功替换只动占位符，同行用户编辑保留", () => {
    const token = makeUploadToken();
    const ph = uploadPlaceholder("a.png", token, "上传中...");
    // 用户在上传期间在同行前后加了文字、改了 alt
    const doc = `前缀 ${ph.replace("a.png", "我改的名字")}后缀`;
    const { content, replaced } = replaceUploadPlaceholder(doc, token, "![a.png](https://x/a.png)\n");
    expect(replaced).toBe(true);
    expect(content).toBe("前缀 ![a.png](https://x/a.png)\n后缀");
  });

  test("同名多文件 token 唯一，互不覆盖、顺序不乱", () => {
    const t1 = makeUploadToken();
    const t2 = makeUploadToken();
    expect(t1).not.toBe(t2);
    let doc =
      uploadPlaceholder("same.png", t1, "上传中...") +
      uploadPlaceholder("same.png", t2, "上传中...");
    // 后完成的文件先替换，也不能串到第一个
    doc = replaceUploadPlaceholder(doc, t2, "![same.png](https://x/2.png)\n").content;
    doc = replaceUploadPlaceholder(doc, t1, "![same.png](https://x/1.png)\n").content;
    expect(doc).toBe("![same.png](https://x/1.png)\n![same.png](https://x/2.png)\n");
  });

  test("占位符被用户删除后不复活插入", () => {
    const token = makeUploadToken();
    expect(findUploadPlaceholder("用户已删掉", token)).toBeNull();
    const { content, replaced } = replaceUploadPlaceholder("正文", token, "![a](u)\n");
    expect(replaced).toBe(false);
    expect(content).toBe("正文");
  });

  test("文件名含 ] 不破坏占位符结构", () => {
    const token = makeUploadToken();
    const ph = uploadPlaceholder("a]b[.png", token, "上传中...");
    expect(findUploadPlaceholder(ph, token)).not.toBeNull();
    expect(removeUploadPlaceholder(ph, token)).toBe("");
  });
});

describe("上传队列（P0-6 Promise 卡死/整批中断）", () => {
  test("单个失败继续其余，队列必定结束并汇报进度", async () => {
    const done: string[] = [];
    const progress: number[] = [];
    const results = await processUploadQueue(
      ["1", "2", "3"],
      async (item) => {
        if (item === "2") throw new Error("upload failed");
        done.push(item);
      },
      (d) => progress.push(d),
    );
    expect(done).toEqual(["1", "3"]);
    expect(results.map((r) => r.ok)).toEqual([true, false, true]);
    expect(progress).toEqual([1, 2, 3]);
  });

  test("全部失败也正常返回不卡死", async () => {
    const results = await processUploadQueue(["a"], async () => {
      throw new Error("x");
    });
    expect(results[0].ok).toBe(false);
  });
});

describe("自动保存/历史/离开提醒基线（P0-9）", () => {
  test("编辑→脏，保存成功→干净，再编辑→脏", () => {
    const tracker = new SaveTracker("初始");
    expect(tracker.isDirty("初始")).toBe(false);
    expect(tracker.isDirty("改了")).toBe(true);
    tracker.markSaved("改了");
    expect(tracker.isDirty("改了")).toBe(false);
    expect(tracker.isDirty("又改")).toBe(true);
    // 撤销回已保存内容自动变干净
    expect(tracker.isDirty("改了")).toBe(false);
  });

  test("加载服务器原文重置基线，不误报未保存", () => {
    const tracker = new SaveTracker("");
    tracker.resetBaseline("服务器原文");
    expect(tracker.isDirty("服务器原文")).toBe(false);
    expect(tracker.isDirty("服务器原文+编辑")).toBe(true);
  });

  test("离开提醒：脏才提醒，发布中/文章页不提醒", () => {
    expect(shouldWarnBeforeUnload({ dirty: true, isPublishing: false, pathname: "/writing" })).toBe(true);
    expect(shouldWarnBeforeUnload({ dirty: false, isPublishing: false, pathname: "/writing" })).toBe(false);
    expect(shouldWarnBeforeUnload({ dirty: true, isPublishing: true, pathname: "/writing" })).toBe(false);
    expect(shouldWarnBeforeUnload({ dirty: true, isPublishing: false, pathname: "/feed/1" })).toBe(false);
  });
});

describe("发布/更新请求体", () => {
  test("id 只进更新路由，不进后端严格校验的 body", () => {
    const src = readFileSync(
      join(import.meta.dir, "..", "client/src/hooks/useQueries.ts"),
      "utf8",
    );
    expect(src).toContain("const { id, ...body } = data;");
    expect(src).toContain("client.feed({ id: id.toString() }).post(body");
    expect(src).toContain("client.feed.index.post(body");
    expect(src).not.toContain("client.feed({ id: data.id.toString() }).post(data");
  });
});

describe("写作页布局（正文放大/底部空白/生图弹窗）", () => {
  const writing = readFileSync(join(import.meta.dir, "..", "client/src/page/writing.tsx"), "utf8");
  const aiImage = readFileSync(join(import.meta.dir, "..", "client/src/components/ai-image.tsx"), "utf8");

  test("编辑器容器占满视口高度，不再扣 200/260/280px 留大空白", () => {
    expect(writing).toContain("h-[calc(100dvh-144px)] lg:h-[calc(100dvh-96px)]");
    expect(writing).not.toContain("100dvh-260px");
    expect(writing).not.toContain("100vh - 200px");
    expect(writing).not.toContain("100vh - 280px");
  });

  test("封面与摘要同行紧凑排布，给正文让高度", () => {
    expect(writing).toContain("flex flex-col sm:flex-row gap-1.5 mt-1.5");
    expect(writing).toContain("rows={1}");
  });

  test("生图弹窗 Portal 到 body + z-modal + 预览限高，不被毛玻璃容器劫持裁切", () => {
    expect(aiImage).toContain("createPortal(");
    expect(aiImage).toContain("document.body");
    expect(aiImage).toContain("z-modal");
    expect(aiImage).toContain("max-h-[92dvh] flex flex-col");
    expect(aiImage).toContain("max-h-[38dvh] object-contain");
    expect(aiImage).not.toContain("aspect-square");
  });
});
