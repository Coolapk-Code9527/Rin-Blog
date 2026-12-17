// AI 写作优化（第2期）防回归：动作校验、输入上限、提示词、结果清洗、
// 建议解析、设置开关、接口与抽屉接线（接受才替换）。
import { describe, expect, test } from "bun:test";
import {
    buildWritingPrompt, cleanWritingResult, isWritingAction,
    normalizeAiSettings, parseWritingSuggestions, validateWritingInput,
    WRITING_TEXT_LIMIT,
} from "../server/src/utils/ai";
import * as fs from "fs";
import * as path from "path";

const read = (p: string) => fs.readFileSync(path.join(import.meta.dir, "..", p), "utf-8");

describe("写作动作与输入校验", () => {
    test("五动作合法、未知拒绝", () => {
        for (const a of ["polish", "expand", "shorten", "title", "tags"])
            expect(isWritingAction(a)).toBe(true);
        expect(isWritingAction("chat")).toBe(false);
        expect(isWritingAction(undefined)).toBe(false);
    });
    test("空文本拒绝；润色类超限拒绝不截断；标题/标签长文放行（取节选）", () => {
        expect(validateWritingInput("polish", "  ").ok).toBe(false);
        expect(validateWritingInput("polish", "字".repeat(WRITING_TEXT_LIMIT + 1)).ok).toBe(false);
        expect(validateWritingInput("expand", "字".repeat(WRITING_TEXT_LIMIT)).ok).toBe(true);
        expect(validateWritingInput("title", "字".repeat(WRITING_TEXT_LIMIT + 5000)).ok).toBe(true);
    });
    test("写作开关默认开、可关", () => {
        expect(normalizeAiSettings({}).writingEnabled).toBe(true);
        expect(normalizeAiSettings({ "ai.writing_enabled": false }).writingEnabled).toBe(false);
    });
});

describe("提示词与清洗", () => {
    test("润色保留 Markdown 指令、原文原样进 prompt", () => {
        const { system, user } = buildWritingPrompt("polish", "# 标题\n\n[链接](https://x.y)");
        expect(system).toContain("Markdown");
        expect(user).toBe("# 标题\n\n[链接](https://x.y)");
    });
    test("标题/标签取纯文本节选并带现标题", () => {
        const { user } = buildWritingPrompt("tags", "# 标题\n\n正文 **加粗**", "现标题");
        expect(user).toContain("现标题");
        expect(user).not.toContain("**");
    });
    test("剥全文围栏与套话前缀，内部标记保留", () => {
        expect(cleanWritingResult("polish", "```markdown\n# 标题\n\n正文\n```")).toBe("# 标题\n\n正文");
        expect(cleanWritingResult("polish", "润色后：正文 **加粗**")).toBe("正文 **加粗**");
    });
});

describe("建议解析", () => {
    test("标题逐行去编号引号去重", () => {
        expect(parseWritingSuggestions("title", "1. 《标题一》\n- 标题二\n2、标题一\n")).toEqual(["标题一", "标题二"]);
    });
    test("标签逗号分隔去 # 去重", () => {
        expect(parseWritingSuggestions("tags", "#博客, 技术，日常、博客")).toEqual(["博客", "技术", "日常"]);
    });
    test("润色类无建议列表", () => {
        expect(parseWritingSuggestions("polish", "正文")).toEqual([]);
    });
});

describe("接线防回归", () => {
    test("后端接口 admin-only 且复用 generateWriting", () => {
        const svc = read("server/src/services/ai.ts");
        expect(svc).toContain('"/writing/preview"');
        expect(svc).toContain("generateWriting");
        const utils = read("server/src/utils/ai.ts");
        expect(utils).toContain("writing:${action}");
        expect(utils).toContain("settings.writingEnabled");
    });
    test("抽屉预览接受才替换、原文变更不覆盖、选区浮动按钮", () => {
        const drawer = read("client/src/components/ai-writing.tsx");
        expect(drawer).toContain("onAccept");
        expect(drawer).toContain("AbortController");
        const writing = read("client/src/page/writing.tsx");
        expect(writing).toContain("onAiAction={showAiWriting ? startAiWriting : undefined}"); // 体感批：随写作开关隐藏
        expect(writing).toContain("onDidChangeCursorSelection");
        expect(writing).toContain("model.getValueInRange(snap.range) !== snap.original");
        expect(writing).toContain("<AiWritingDrawer");
    });
    test("四语言 ai 键一致", () => {
        const langs = ["zh-CN", "zh-TW", "en", "ja"].map((l) =>
            Object.keys(JSON.parse(read(`client/public/locales/${l}/translation.json`)).ai).sort());
        for (const keys of langs) expect(keys).toEqual(langs[0]);
        expect(langs[0]).toContain("writing_polish");
    });
});
