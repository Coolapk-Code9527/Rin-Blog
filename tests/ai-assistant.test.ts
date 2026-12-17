// AI 助手 A期只读 + B期待确认写：tool_calls 解析、工具注册表边界
// （只读工具 + propose_* 写工具，无直接写工具）、参数钳制、设置开关、
// admin-only 与访客零入口防回归。卡片执行/撤销集成测试见 ai-actions.test。
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { normalizeAiSettings, parseToolCalls } from "../server/src/utils/ai";
import {
    AI_TOOL_NAMES, READ_ONLY_TOOL_NAMES, PROPOSE_TOOL_NAMES, clampLimit,
    executeAiTool, isProposeTool, isReadOnlyTool,
    toolDefinitions, truncateToolResult, validId, TOOL_RESULT_LIMIT,
} from "../server/src/utils/ai-tools";

describe("parseToolCalls", () => {
    test("OpenAI choices 结构，arguments JSON 字符串", () => {
        const calls = parseToolCalls({
            choices: [{ message: { tool_calls: [
                { id: "c1", type: "function", function: { name: "search_articles", arguments: '{"keyword":"测试","limit":5}' } },
            ] } }],
        });
        expect(calls).toEqual([{ id: "c1", name: "search_articles", args: { keyword: "测试", limit: 5 } }]);
    });
    test("Workers AI 顶层 tool_calls，arguments 为对象", () => {
        const calls = parseToolCalls({ tool_calls: [{ name: "get_stats", arguments: {} }] });
        expect(calls[0].name).toBe("get_stats");
        expect(calls[0].id).toBe("call_0");
    });
    test("非法 JSON 参数按空对象，无名调用丢弃，无调用返回空", () => {
        expect(parseToolCalls({ tool_calls: [{ function: { name: "list_tags", arguments: "{bad" } }] })[0].args).toEqual({});
        expect(parseToolCalls({ tool_calls: [{ function: { arguments: "{}" } }] })).toEqual([]);
        expect(parseToolCalls({ response: "你好" })).toEqual([]);
        expect(parseToolCalls(null)).toEqual([]);
    });
});

describe("工具注册表边界（只读 + propose 写）", () => {
    test("只读检索工具不变，写工具全部 propose_*，无直接写/删除/发布/SQL/密钥工具", () => {
        expect([...READ_ONLY_TOOL_NAMES].sort()).toEqual([
            "get_article", "get_file_refs", "get_settings_schema", "get_site_config",
            "get_stats", "list_comments", "list_drafts", "list_files", "list_friends",
            "list_tags", "search_articles",
        ]);
        expect([...PROPOSE_TOOL_NAMES].sort()).toEqual([
            "propose_create_draft", "propose_create_friend",
            "propose_delete_comment", "propose_delete_draft",
            "propose_delete_friend", "propose_delete_tag",
            "propose_discard_comment_draft", "propose_publish_article",
            "propose_publish_comment_draft", "propose_rename_tag",
            "propose_reorder_friends", "propose_reply_comment",
            "propose_set_tags", "propose_sync_file_refs",
            "propose_unpublish_article", "propose_update_article",
            "propose_update_draft", "propose_update_friend",
            "propose_update_settings",
        ]);
        expect(AI_TOOL_NAMES.length).toBe(READ_ONLY_TOOL_NAMES.length + PROPOSE_TOOL_NAMES.length);
        for (const name of PROPOSE_TOOL_NAMES) {
            expect(isProposeTool(name)).toBe(true);
            expect(isReadOnlyTool(name)).toBe(false);
        }
        for (const forbidden of ["delete_article", "publish_article", "update_article",
            "create_draft", "delete_draft", "delete_tag", "set_tags", "reply_comment",
            "rename_file", "move_file", "run_sql", "get_settings", "update_settings"])
            expect(AI_TOOL_NAMES).not.toContain(forbidden);
    });
    test("toolDefinitions 为 function calling 格式", () => {
        const defs = toolDefinitions() as any[];
        expect(defs.length).toBe(AI_TOOL_NAMES.length);
        expect(defs.every((d) => d.type === "function" && d.function.name && d.function.parameters)).toBe(true);
    });
    test("未知工具不执行，返回 error 回填", async () => {
        const r = await executeAiTool("delete_article", { id: 1 });
        expect(r.ok).toBe(false);
        expect(r.result).toContain("未知工具");
    });
});

describe("参数钳制", () => {
    test("clampLimit 钳 1..20，非法回默认", () => {
        expect(clampLimit(100)).toBe(20);
        expect(clampLimit(0)).toBe(1);
        expect(clampLimit("x")).toBe(10);
        expect(clampLimit(undefined, 20)).toBe(20);
    });
    test("validId 只认正整数（防编造 id）", () => {
        expect(validId(3)).toBe(3);
        expect(validId(0)).toBeNull();
        expect(validId(-1)).toBeNull();
        expect(validId(1.5)).toBeNull();
        expect(validId("abc")).toBeNull();
    });
    test("工具结果截断防上下文爆炸", () => {
        expect(truncateToolResult("x".repeat(TOOL_RESULT_LIMIT + 100)).length)
            .toBeLessThan(TOOL_RESULT_LIMIT + 50);
        expect(truncateToolResult("短")).toBe("短");
    });
});

describe("设置与接线防回归", () => {
    test("assistantEnabled 默认开，可关", () => {
        expect(normalizeAiSettings({}).assistantEnabled).toBe(true);
        expect(normalizeAiSettings({ "ai.assistant_enabled": false }).assistantEnabled).toBe(false);
    });
    test("/ai/chat admin-only + 工具上限 5 + 审计 feature + actions 数组", () => {
        const svc = readFileSync("server/src/services/ai.ts", "utf8");
        expect(svc).toContain('.post("/chat"');
        expect(svc).toContain("assistantEnabled");
        expect(svc).toContain("toolTrace.length >= 5");
        expect(svc).toContain("chat:tool:${call.name}");
        expect(svc).toContain("chat:action:${exec.action.kind}");
        expect(svc).toContain("actions, usageToday");
        expect(svc).toContain("待确认卡");
        expect(svc).toContain("不得声称操作已完成");
        expect(svc).toContain('.delete("/chat/conversations/:id"');
    });
    test("B期 actions 接口 admin-only + confirmDanger", () => {
        const svc = readFileSync("server/src/services/ai.ts", "utf8");
        for (const route of ['.get("/actions"', '.post("/actions/:id/confirm"',
            '.post("/actions/:id/reject"', '.post("/actions/:id/undo"'])
            expect(svc).toContain(route);
        expect(svc).toContain("confirmDanger");
        expect(svc).toContain("chat:action:${r.kind}");
    });
    test("访客零入口：App 仅管理员挂载，悬浮按钮仅管理员，导航栏无助手入口", () => {
        const app = readFileSync("client/src/App.tsx", "utf8");
        expect(app).toContain("profile?.permission &&");
        expect(app).toContain("AiAssistant");
        expect(app).toContain("AiAssistantButton");
        const btn = readFileSync("client/src/components/ai-assistant-button.tsx", "utf8");
        expect(btn).toContain("profile?.permission");
        expect(btn).toContain("openAiAssistant");
        expect(btn).not.toContain("8.5rem"); // 体感批：堆叠定位收归 App 容器，不再各自算 bottom
        expect(app).toContain("flex flex-col items-end gap-3");
        const header = readFileSync("client/src/components/header.tsx", "utf8");
        // NavBar 段内不得再有助手入口（头像菜单备用项在 NavBar 之外）
        const navBar = header.slice(header.indexOf("function NavBar"), header.indexOf("function LanguageSwitch"));
        expect(navBar).not.toContain("openAiAssistant");
        expect(header).toContain("openAiAssistant"); // 头像菜单备用入口保留
    });
    test("会话表迁移 0013 + 待确认卡迁移 0014 + ensureSchema/verify 双写", () => {
        expect(readFileSync("server/sql/0013.sql", "utf8")).toContain("ai_conversations");
        expect(readFileSync("scripts/fix-top-field.ts", "utf8")).toContain("ai_messages");
        expect(readFileSync("server/sql/0014.sql", "utf8")).toContain("ai_pending_actions");
        expect(readFileSync("scripts/fix-top-field.ts", "utf8")).toContain("ai_pending_actions");
        expect(readFileSync("scripts/verify-schema.ts", "utf8")).toContain("ai_pending_actions");
        expect(readFileSync("server/src/db/schema.ts", "utf8")).toContain("aiPendingActions");
    });
});
