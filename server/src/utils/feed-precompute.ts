import { eq, inArray } from "drizzle-orm";
import { feeds } from "../db/schema";
import { extractImage } from "./image";
import { markdownToPlainText } from "./markdown";

// 预计算 summary/cover：写入时算好存列，列表/搜索/标签/RSS 不再拉全文现算。
// cover 用 '' 表示「已计算、无封面图」，与 NULL（存量未回填）区分，避免每请求重复回填。
export function computeSummaryCover(content: string, existingSummary?: string | null) {
    const summary = existingSummary && existingSummary.length > 0
        ? existingSummary
        : (markdownToPlainText(content || '', 300) || '点击查看详情');
    const cover = extractImage(content || '') ?? '';
    return { summary, cover };
}

export interface PrecomputedRow {
    id: number;
    summary?: string | null;
    cover?: string | null;
    [key: string]: any;
}

// 惰性回填：仅对 summary 为空或 cover 为 NULL 的存量行拉一次全文计算并写回，
// 之后列表查询永不 select content。单页行数有界（limit 已钳制）。
export async function backfillSummaryCover<T extends PrecomputedRow>(db: any, rows: T[]): Promise<T[]> {
    const missing = rows.filter((r) => !r.summary || r.cover === null || r.cover === undefined);
    if (missing.length === 0) return rows;
    try {
        const contents = await db
            .select({ id: feeds.id, content: feeds.content })
            .from(feeds)
            .where(inArray(feeds.id, missing.map((r) => r.id)));
        const byId = new Map<number, string>(contents.map((c: any) => [c.id, c.content]));
        await Promise.all(missing.map(async (row) => {
            const content = byId.get(row.id);
            if (content === undefined) return;
            const { summary, cover } = computeSummaryCover(content, row.summary);
            row.summary = summary;
            row.cover = cover;
            await db.update(feeds).set({ summary, cover }).where(eq(feeds.id, row.id));
        }));
    } catch (e) {
        // 回填失败不影响列表返回（summary/cover 退化为已有值），下次请求再试
        console.error('backfillSummaryCover failed:', e);
    }
    return rows;
}

// 封面优先级（第3期）：本次显式传 cover（AI 生成/手动选图）> 库中 ai/manual
// 封面（改正文不被首图覆盖）> 正文首图预计算。cover 传 '' 表示清除显式封面、
// 回到正文首图；undefined 表示本次未动封面。
export function resolveCover(input: {
    cover?: string; coverSource?: string;
    existingCover?: string | null; existingSource?: string | null;
    precomputedCover: string;
}): { cover: string; coverSource: string } {
    if (input.cover !== undefined) {
        if (input.cover.trim()) return { cover: input.cover.trim(), coverSource: input.coverSource === "ai" ? "ai" : "manual" };
        return { cover: input.precomputedCover, coverSource: "excerpt" };
    }
    if ((input.existingSource === "ai" || input.existingSource === "manual") && input.existingCover)
        return { cover: input.existingCover, coverSource: input.existingSource };
    return { cover: input.precomputedCover, coverSource: "excerpt" };
}
