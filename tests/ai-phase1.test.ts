import { describe, expect, test } from "bun:test";
import {
    AI_DEFAULTS, checkBudget, cleanSummary, describeEmptyAiResponse,
    estimateNeurons, extractAiText, normalizeAiSettings, validateBaseUrl,
} from "../server/src/utils/ai";
import * as fs from "fs";
import * as path from "path";

describe("AI 设置归一化", () => {
    test("默认 $0 预算、Workers AI、未启用", () => {
        const s = normalizeAiSettings({});
        expect(s.enabled).toBe(false);
        expect(s.provider).toBe("workers-ai");
        expect(s.budgetUsd).toBe(0);
        expect(s.dailyNeurons).toBe(10000);
    });
    test("非法 provider 回落、数值钳制", () => {
        const s = normalizeAiSettings({ "ai.provider": "evil", "ai.daily_limit": 999999, "ai.budget_usd": -5 });
        expect(s.provider).toBe("workers-ai");
        expect(s.dailyLimit).toBe(10000);
        expect(s.budgetUsd).toBe(0);
    });
});

describe("base_url SSRF 防护", () => {
    test("合法 https 放行并去尾斜杠", () => {
        expect(validateBaseUrl("https://open.bigmodel.cn/api/paas/v4/")).toEqual({ ok: true, url: "https://open.bigmodel.cn/api/paas/v4" });
    });
    test("http/内网/元数据/本地拒绝", () => {
        for (const u of [
            "http://api.example.com/v1", "https://127.0.0.1/v1", "https://10.0.0.1/v1",
            "https://192.168.1.1/v1", "https://172.16.0.1/v1", "https://169.254.169.254/latest",
            "https://localhost/v1", "https://metadata.google.internal/v1", "not a url",
        ]) expect(validateBaseUrl(u).ok).toBe(false);
    });
});

describe("预算/限流判定", () => {
    const on = { ...AI_DEFAULTS, enabled: true };
    test("未启用拒绝", () => {
        expect(checkBudget(AI_DEFAULTS, { calls: 0, neurons: 0, lastMinuteCalls: 0 }).ok).toBe(false);
    });
    test("日次数/Neurons/分钟限流", () => {
        expect(checkBudget(on, { calls: 200, neurons: 0, lastMinuteCalls: 0 }).ok).toBe(false);
        expect(checkBudget(on, { calls: 0, neurons: 10000, lastMinuteCalls: 0 }).ok).toBe(false);
        expect(checkBudget(on, { calls: 0, neurons: 0, lastMinuteCalls: 10 }).ok).toBe(false);
        expect(checkBudget(on, { calls: 1, neurons: 50, lastMinuteCalls: 1 }).ok).toBe(true);
    });
    test("外部 provider $0 预算：免费额度声明才放行", () => {
        const ext = { ...on, provider: "openai-compatible" as const };
        expect(checkBudget(ext, { calls: 0, neurons: 99999, lastMinuteCalls: 0 }).ok).toBe(true);
        expect(checkBudget({ ...ext, externalFreeTier: false }, { calls: 0, neurons: 0, lastMinuteCalls: 0 }).ok).toBe(false);
    });
});

describe("摘要清洗与估算", () => {
    test("去前缀/引号/代码围栏", () => {
        expect(cleanSummary("摘要：「这是一段摘要。」")).toBe("这是一段摘要。");
        expect(cleanSummary("```\nhello   world\n```")).toBe("hello world");
    });
    test("Neurons 估算单调", () => {
        expect(estimateNeurons(6000, 200)).toBeGreaterThan(estimateNeurons(100, 50));
    });
});

describe("AI 响应文本提取（推理模型空正文回归）", () => {
    test("Workers AI / REST / OpenAI 兼容结构", () => {
        expect(extractAiText({ response: "摘要" })).toBe("摘要");
        expect(extractAiText({ result: { response: "摘要" } })).toBe("摘要");
        expect(extractAiText({ choices: [{ message: { content: "摘要" } }] })).toBe("摘要");
        expect(extractAiText({ choices: [{ message: { content: [{ type: "text", text: "摘" }, { type: "text", text: "要" }] } }] })).toBe("摘要");
        expect(extractAiText({ output_text: "摘要" })).toBe("摘要");
    });
    test("只有思考没有正文返回空，think 块剥掉", () => {
        expect(extractAiText({ choices: [{ finish_reason: "length", message: { content: "", reasoning_content: "思考…" } }] })).toBe("");
        expect(extractAiText({ response: "<think>思考</think>摘要" })).toBe("摘要");
        expect(extractAiText(null)).toBe("");
    });
    test("空返回诊断带 finish_reason 与思考长度", () => {
        const msg = describeEmptyAiResponse({ choices: [{ finish_reason: "length", message: { content: "", reasoning_content: "12345" } }] });
        expect(msg).toContain("finish_reason=length");
        expect(msg).toContain("reasoning_chars=5");
    });
    test("调用关思考并放大 max_tokens", () => {
        const src = fs.readFileSync(path.join(import.meta.dir, "..", "server/src/utils/ai.ts"), "utf8");
        expect(src).toContain("enable_thinking: false");
        expect(src).toContain("maxTokens = 2048");
    });
});

describe("AI 接线防回归", () => {
    const read = (p: string) => fs.readFileSync(path.join(import.meta.dir, "..", p), "utf8");
    test("人工摘要保护与队列消费存在", () => {
        const ai = read("server/src/services/ai.ts");
        expect(ai).toContain('summarySource === "manual"');
        expect(ai).toContain("handleAiQueue");
        expect(read("server/src/_worker.ts")).toContain("async queue");
        expect(read("server/src/services/feed.ts")).toContain("maybeAutoSummary");
    });
    test("key 只写不读：设置接口不回显明文", () => {
        const ai = read("server/src/services/ai.ts");
        expect(ai).toContain("apiKeyLast4");
        expect(ai).not.toContain("decryptApiKey");
        expect(read("server/src/utils/ai.ts")).toContain("AES-GCM");
    });
    test("迁移 0010 与 ensureSchema 补列", () => {
        expect(fs.existsSync(path.join(import.meta.dir, "..", "server/sql/0010.sql"))).toBe(true);
        const fix = read("scripts/fix-top-field.ts");
        expect(fix).toContain("summary_source");
        expect(fix).toContain("ai_usage");
    });
});
