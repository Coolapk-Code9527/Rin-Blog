// D1 rows_read 治理（2026-12-16）：visits 全表扫烧满免费档 500 万/天。
// 防回归：0012 索引与 ensureSchema 同批、统计合并为一次扫描、
// /stats/website 进边缘缓存、镜像 Origin 分桶。
import { describe, expect, test } from "bun:test";
import * as fs from "fs";
import * as path from "path";
import { D1_INDEX_SQL } from "../scripts/fix-top-field";
import { edgeCacheable, edgeCacheKey } from "../server/src/utils/edge-cache";

const root = path.join(__dirname, "..");
const sql0012 = fs.readFileSync(path.join(root, "server/sql/0012.sql"), "utf8");
const statsSrc = fs.readFileSync(path.join(root, "server/src/services/stats.ts"), "utf8");

const EXPECTED_INDEXES = [
  "idx_visits_feed_ip",
  "idx_visits_created_ip",
  "idx_feeds_alias",
  "idx_hashtags_name",
  "idx_users_openid",
  "idx_comments_feed_status_created",
  "idx_comments_source_status_id",
  "idx_feed_files_file",
  "idx_ai_usage_created_neurons",
];

describe("0012 索引迁移", () => {
  test("sql 文件含全部期望索引且幂等", () => {
    for (const idx of EXPECTED_INDEXES) {
      expect(sql0012).toContain(`CREATE INDEX IF NOT EXISTS`);
      expect(sql0012).toContain(idx);
    }
    // 覆盖索引列序：feed_id 前缀供 PV/UV，created_at 前缀供今日/MIN
    expect(sql0012).toContain("`visits`(`feed_id`, `ip`)");
    expect(sql0012).toContain("`visits`(`created_at`, `ip`)");
    // 冗余旧索引删除
    expect(sql0012).toContain("DROP INDEX IF EXISTS `idx_visits_feed`");
    expect(sql0012).toContain("DROP INDEX IF EXISTS `idx_ai_usage_created`");
  });

  test("ensureSchema D1_INDEX_SQL 与 0012 同批", () => {
    const all = Object.values(D1_INDEX_SQL).flat().join("\n");
    for (const idx of EXPECTED_INDEXES) expect(all).toContain(idx);
    expect(all).toContain("DROP INDEX IF EXISTS idx_visits_feed");
  });
});

describe("统计查询合并", () => {
  test("结构批：页脚读汇总单行，visits 聚合仅作回退且只扫一次", () => {
    expect(statsSrc).toContain("getSiteVisitStats");
    expect(statsSrc.match(/\.from\(visits\)/g)?.length).toBe(1);
    expect(statsSrc).toContain("COUNT(DISTINCT CASE WHEN");
    expect(statsSrc).toContain("utc8TodayStartSec");
  });
});

describe("stats 边缘缓存", () => {
  const req = (url: string, init?: RequestInit) => new Request(url, init);
  test("/stats/website 匿名可缓存，带鉴权不可", () => {
    expect(edgeCacheable(req("https://blogserver.115694.xyz/stats/website"))).toBe(true);
    expect(edgeCacheable(req("https://blogserver.115694.xyz/stats/website", {
      headers: { authorization: "Bearer x" },
    }))).toBe(false);
  });
  test("镜像 Origin 分桶不串 CORS 头", () => {
    const vercel = edgeCacheKey(req("https://x/stats/website", {
      headers: { origin: "https://vercel.blog.115694.xyz" },
    }), 1).url;
    const fastly = edgeCacheKey(req("https://x/stats/website", {
      headers: { origin: "https://fastly.blog.115694.xyz" },
    }), 1).url;
    const evil = edgeCacheKey(req("https://x/stats/website", {
      headers: { origin: "https://evil.example" },
    }), 1).url;
    expect(vercel).not.toBe(fastly);
    expect(evil).not.toContain("evil");
  });
});
