// AI 生图（第3期）：提示词校验、响应提取、魔数、封面优先级、设置归一化。
import { describe, expect, test } from "bun:test";
import {
    extractAiImage, normalizeAiSettings, sniffImageMime, validateImagePrompt,
} from "../server/src/utils/ai";
import { resolveCover } from "../server/src/utils/feed-precompute";

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

describe("validateImagePrompt", () => {
    test("空与超长拒绝", () => {
        expect(validateImagePrompt("  ").ok).toBe(false);
        expect(validateImagePrompt("x".repeat(2049)).ok).toBe(false);
        expect(validateImagePrompt(" a lake ").ok).toBe(true);
    });
});

describe("extractAiImage / sniffImageMime", () => {
    test("base64 与 result.image 结构", async () => {
        const b64 = btoa(String.fromCharCode(...jpeg));
        expect(await extractAiImage({ image: b64 })).toEqual(jpeg);
        expect(await extractAiImage({ result: { image: `data:image/jpeg;base64,${b64}` } })).toEqual(jpeg);
        expect(await extractAiImage({})).toBeNull();
    });
    test("魔数只认 jpeg/png/webp", () => {
        expect(sniffImageMime(jpeg)).toBe("image/jpeg");
        expect(sniffImageMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0]))).toBe("image/png");
        expect(sniffImageMime(new TextEncoder().encode("<html>"))).toBeNull();
    });
});

describe("resolveCover 封面优先级", () => {
    test("显式 AI 封面优先，改正文不覆盖", () => {
        expect(resolveCover({ cover: "https://x/ai.jpg", coverSource: "ai", precomputedCover: "https://x/first.jpg" }))
            .toEqual({ cover: "https://x/ai.jpg", coverSource: "ai" });
        expect(resolveCover({ existingCover: "https://x/ai.jpg", existingSource: "ai", precomputedCover: "https://x/first.jpg" }))
            .toEqual({ cover: "https://x/ai.jpg", coverSource: "ai" });
    });
    test("清除显式封面回到首图，无显式用首图", () => {
        expect(resolveCover({ cover: "", existingCover: "https://x/ai.jpg", existingSource: "ai", precomputedCover: "https://x/first.jpg" }))
            .toEqual({ cover: "https://x/first.jpg", coverSource: "excerpt" });
        expect(resolveCover({ precomputedCover: "" })).toEqual({ cover: "", coverSource: "excerpt" });
    });
});

describe("生图设置归一化", () => {
    test("默认开 + Flux 模型", () => {
        const s = normalizeAiSettings({});
        expect(s.imageEnabled).toBe(true);
        expect(s.imageModel).toBe("@cf/black-forest-labs/flux-1-schnell");
    });
});
