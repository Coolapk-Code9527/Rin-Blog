// AI 评论回复（第4期）：四档判定、回复清洗、设置归一化、待审不可见防回归。
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
    cleanCommentReply, countLinks, decideCommentReply, normalizeAiSettings,
} from "../server/src/utils/ai";

describe("decideCommentReply 四档", () => {
    const ok = { content: "写得很好，学到了很多东西" };
    test("0 关闭不生成，1 草稿待审", () => {
        expect(decideCommentReply(0, ok)).toBe("skip");
        expect(decideCommentReply(1, ok)).toBe("pending");
        expect(decideCommentReply(1, { content: "看 https://spam.example 赚钱" })).toBe("pending");
    });
    test("2 白名单：无链接+长度适中+非首次+关键词", () => {
        expect(decideCommentReply(2, ok, { priorCount: 1 })).toBe("publish");
        expect(decideCommentReply(2, ok, { priorCount: 0 })).toBe("pending");
        expect(decideCommentReply(2, { content: "好" }, { priorCount: 5 })).toBe("pending");
        expect(decideCommentReply(2, { content: "看 https://x.example 这个" }, { priorCount: 5 })).toBe("pending");
        expect(decideCommentReply(2, ok, { priorCount: 1, keywords: "教程,指南" })).toBe("pending");
        expect(decideCommentReply(2, { content: "这个教程写得很好" }, { priorCount: 1, keywords: "教程,指南" })).toBe("publish");
    });
    test("3 全自动仍拦链接刷屏", () => {
        expect(decideCommentReply(3, ok)).toBe("publish");
        expect(decideCommentReply(3, { content: "https://a.x https://b.x https://c.x" })).toBe("pending");
    });
});

describe("cleanCommentReply / countLinks", () => {
    test("去链接保留文字、限长", () => {
        expect(cleanCommentReply("谢谢支持 [点这里](https://spam.example) 哦 https://x.y/z")).toBe("谢谢支持 点这里 哦");
        expect(cleanCommentReply("回".repeat(400)).length).toBe(300);
        expect(countLinks("a https://x b www.y")).toBe(2);
    });
});

describe("设置归一化", () => {
    test("commentMode 默认 1 并钳制 0-3", () => {
        expect(normalizeAiSettings({}).commentMode).toBe(1);
        expect(normalizeAiSettings({ "ai.comment_mode": 9 }).commentMode).toBe(3);
        expect(normalizeAiSettings({ "ai.comment_mode": -1 }).commentMode).toBe(0);
    });
});

describe("防回归：待审不可见与二次确认", () => {
    const commentsSvc = readFileSync(new URL("../server/src/services/comments.ts", import.meta.url), "utf8");
    const aiSvc = readFileSync(new URL("../server/src/services/ai.ts", import.meta.url), "utf8");
    test("访客评论列表只见 published，管理员可见待审", () => {
        expect(commentsSvc).toContain('eq(comments.status, "published")');
        expect(commentsSvc).toContain("maybeAutoCommentReply");
    });
    test("全自动升档服务端强制二次确认，草稿独立 AI 身份", () => {
        expect(aiSvc).toContain("confirmFullAuto");
        expect(aiSvc).toContain('nickname: "AI 助手"');
        expect(aiSvc).toContain('source: "ai"');
        expect(aiSvc).toContain("/comment/pending");
    });
});
