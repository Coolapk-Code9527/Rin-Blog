// visits 汇总层（结构批 2026-12-18）：原始 visits 行继续落库（可审计、
// 可重建汇总），但所有读路径（页脚/详情/列表/popular/AI 统计）只读汇总表，
// 成本从随历史线性增长（visits 10 万行时单次重算 10 万 rows_read，
// D1 免费档 500 万/天）降为点查/小表扫：
//   feed_visit_stats    每篇文章一行 pv/uv（popular 排序、列表、详情）
//   feed_visit_visitors (feed_id, ip) 去重集，判文章 UV 是否新增
//   site_visit_stats    单行全站 total/today pv/uv + first_visit_at（页脚）
//   site_visit_visitors ip 去重集，判全站 UV 是否新增
//   site_today_visitors (day, ip) 去重集，判今日 UV；day 为 UTC+8 日期，
//                       跨日时在写入路径清理旧日行（PK 前缀范围删）
// 写入代价：每次访问由 1 次 insert 变为 1 insert + 至多 5 次点写
// （去重 insert-or-ignore + 两处原子自增），换读路径 O(1)；博客量级下
// D1 写额度（10 万/天）远比读额度宽松。UV 自增只由去重表真正插入成功
// 的那次请求执行（RETURNING 判定），并发同 IP 不会重复计 UV。
// 汇总表由迁移 0015 + ensureSchema 建表并从 visits 回填；部署顺序必须
// 先迁移后部署代码（与既有加列迁移同口径），读路径在汇总缺失时回退
// visits 聚合保可用（见 stats/feed 的 fallback），不静默报 0。
import { sql } from "drizzle-orm";

export const VISIT_TZ_OFFSET_HOURS = 8; // 今日口径：UTC+8（主人默认时区）

/** UTC+8 日期串 YYYY-MM-DD（纯函数，可单测；不依赖 isolate 本地时区） */
export function utc8DayString(nowMs: number): string {
    const d = new Date(nowMs + VISIT_TZ_OFFSET_HOURS * 3600 * 1000);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
}

/** UTC+8 今日零点的 unix 秒（回退聚合与回填口径一致） */
export function utc8TodayStartSec(nowMs: number): number {
    const shifted = nowMs + VISIT_TZ_OFFSET_HOURS * 3600 * 1000;
    const dayStartShifted = Math.floor(shifted / 86400000) * 86400000;
    return Math.floor((dayStartShifted - VISIT_TZ_OFFSET_HOURS * 3600 * 1000) / 1000);
}

export interface FeedVisitStats { pv: number; uv: number }
export interface SiteVisitStats {
    totalViews: number;
    totalVisitors: number;
    todayViews: number;
    todayVisitors: number;
    firstVisitAt: number | null; // unix 秒
}

const num = (v: unknown) => Number(v ?? 0) || 0;

/**
 * 记录一次访问：原始 visits 行 + 汇总自增，返回该文章最新 pv/uv。
 * 汇总更新失败（表未迁移等）时抛错由调用方回退聚合，原始行已落库不丢。
 */
export async function recordVisit(
    db: any, feedId: number, ip: string, nowMs: number = Date.now(),
): Promise<FeedVisitStats> {
    const nowSec = Math.floor(nowMs / 1000);
    const day = utc8DayString(nowMs);
    await db.run(sql`INSERT INTO visits (feed_id, ip, created_at) VALUES (${feedId}, ${ip}, ${nowSec})`);

    // 去重判定：RETURNING 有行 = 本次是新访客，才给对应 UV +1
    const newFeedVisitor = await db.all(sql`
        INSERT INTO feed_visit_visitors (feed_id, ip) VALUES (${feedId}, ${ip})
        ON CONFLICT(feed_id, ip) DO NOTHING RETURNING ip`);
    const newSiteVisitor = await db.all(sql`
        INSERT INTO site_visit_visitors (ip) VALUES (${ip})
        ON CONFLICT(ip) DO NOTHING RETURNING ip`);
    const newTodayVisitor = await db.all(sql`
        INSERT INTO site_today_visitors (day, ip) VALUES (${day}, ${ip})
        ON CONFLICT(day, ip) DO NOTHING RETURNING ip`);

    const feedRows = await db.all(sql`
        INSERT INTO feed_visit_stats (feed_id, pv, uv, updated_at)
        VALUES (${feedId}, 1, ${newFeedVisitor.length ? 1 : 0}, ${nowSec})
        ON CONFLICT(feed_id) DO UPDATE SET
            pv = pv + 1,
            uv = uv + ${newFeedVisitor.length ? 1 : 0},
            updated_at = ${nowSec}
        RETURNING pv, uv`);

    // 全站单行：跨日（today_date != 今日）时 today 计数从本次重新起算，
    // 并顺手清掉旧日去重行（PK (day, ip) 前缀范围删，行数=昨日 UV 量级）
    const siteRows = await db.all(sql`
        INSERT INTO site_visit_stats
            (id, total_pv, total_uv, first_visit_at, today_date, today_pv, today_uv)
        VALUES (1, 1, ${newSiteVisitor.length ? 1 : 0}, ${nowSec}, ${day}, 1,
                ${newTodayVisitor.length ? 1 : 0})
        ON CONFLICT(id) DO UPDATE SET
            total_pv = total_pv + 1,
            total_uv = total_uv + ${newSiteVisitor.length ? 1 : 0},
            first_visit_at = COALESCE(first_visit_at, ${nowSec}),
            today_pv = CASE WHEN today_date = ${day} THEN today_pv + 1 ELSE 1 END,
            today_uv = CASE WHEN today_date = ${day}
                            THEN today_uv + ${newTodayVisitor.length ? 1 : 0}
                            ELSE ${newTodayVisitor.length ? 1 : 0} END,
            today_date = ${day}
        RETURNING today_date`);
    void siteRows;
    await db.run(sql`DELETE FROM site_today_visitors WHERE day < ${day}`);

    return { pv: num(feedRows[0]?.pv), uv: num(feedRows[0]?.uv) };
}

/** 批量读文章 pv/uv：汇总表点查（IN 列表），无行=0。失败抛错由调用方回退。 */
export async function getFeedVisitStats(
    db: any, feedIds: number[],
): Promise<Map<number, FeedVisitStats>> {
    const map = new Map<number, FeedVisitStats>();
    const ids = [...new Set(feedIds.filter((id) => Number.isFinite(id)))];
    for (const id of ids) map.set(id, { pv: 0, uv: 0 });
    // 分批防 IN 参数过多（列表单页 ≤100，仍保守分批）
    for (let i = 0; i < ids.length; i += 50) {
        const batch = ids.slice(i, i + 50);
        const rows = await db.all(sql`
            SELECT feed_id, pv, uv FROM feed_visit_stats
            WHERE feed_id IN (${sql.join(batch.map((id) => sql`${id}`), sql`, `)})`);
        for (const r of rows) map.set(num(r.feed_id), { pv: num(r.pv), uv: num(r.uv) });
    }
    return map;
}

/** 读全站汇总单行；无行（从未有访问/未回填）返回 null 由调用方决定回退。 */
export async function getSiteVisitStats(
    db: any, nowMs: number = Date.now(),
): Promise<SiteVisitStats | null> {
    const rows = await db.all(sql`
        SELECT total_pv, total_uv, first_visit_at, today_date, today_pv, today_uv
        FROM site_visit_stats WHERE id = 1`);
    if (!rows.length) return null;
    const r = rows[0];
    // 跨日后首个读请求：today 已是昨日数据，报 0 而不是昨日数（写路径自增时会重置）
    const isToday = r.today_date === utc8DayString(nowMs);
    return {
        totalViews: num(r.total_pv),
        totalVisitors: num(r.total_uv),
        todayViews: isToday ? num(r.today_pv) : 0,
        todayVisitors: isToday ? num(r.today_uv) : 0,
        firstVisitAt: r.first_visit_at == null ? null : num(r.first_visit_at),
    };
}
