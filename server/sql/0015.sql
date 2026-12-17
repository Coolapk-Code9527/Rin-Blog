-- 结构批（2026-12-18）：visits 汇总层 + 标签/评论分页索引。
-- 读路径（页脚/详情/列表/popular）改读汇总表，成本 O(1)，不再随 visits
-- 历史线性扫表烧 D1 免费档 rows_read（500 万/天）；原始 visits 行保留，
-- 汇总可由本文件回填语句重建。回填全部幂等（INSERT OR IGNORE），
-- 已有汇总行不被覆盖。今日口径 UTC+8。
-- ensureSchema（scripts/fix-top-field.ts）同步建表、按需回填，并负责
-- alias 部分唯一索引 idx_feeds_alias_unique：存量重复别名时建索引必失败，
-- 须先查重打印清单、跳过并等人工改掉重复后重跑，故本文件不直接建它
-- （同 0008 条件迁移先例）。部署顺序：先迁移（bun scripts/migrate.ts）
-- 后部署代码。
CREATE TABLE IF NOT EXISTS `feed_visit_stats` (
  `feed_id` integer PRIMARY KEY REFERENCES `feeds`(`id`) ON DELETE CASCADE,
  `pv` integer DEFAULT 0 NOT NULL,
  `uv` integer DEFAULT 0 NOT NULL,
  `updated_at` integer DEFAULT (unixepoch()) NOT NULL
);
CREATE TABLE IF NOT EXISTS `feed_visit_visitors` (
  `feed_id` integer NOT NULL REFERENCES `feeds`(`id`) ON DELETE CASCADE,
  `ip` text NOT NULL,
  PRIMARY KEY (`feed_id`, `ip`)
);
CREATE TABLE IF NOT EXISTS `site_visit_stats` (
  `id` integer PRIMARY KEY CHECK (`id` = 1),
  `total_pv` integer DEFAULT 0 NOT NULL,
  `total_uv` integer DEFAULT 0 NOT NULL,
  `first_visit_at` integer,
  `today_date` text DEFAULT '' NOT NULL,
  `today_pv` integer DEFAULT 0 NOT NULL,
  `today_uv` integer DEFAULT 0 NOT NULL
);
CREATE TABLE IF NOT EXISTS `site_visit_visitors` (
  `ip` text PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS `site_today_visitors` (
  `day` text NOT NULL,
  `ip` text NOT NULL,
  PRIMARY KEY (`day`, `ip`)
);
-- 回填（一次性扫 visits，量级约 visits 行数；ensureSchema 已回填时此处
-- 全部 DO NOTHING/OR IGNORE，只剩扫描成本，版本推进后不再重跑）
INSERT OR IGNORE INTO `feed_visit_visitors` (`feed_id`, `ip`)
  SELECT DISTINCT `feed_id`, `ip` FROM `visits`
  WHERE `feed_id` IN (SELECT `id` FROM `feeds`);
INSERT OR IGNORE INTO `feed_visit_stats` (`feed_id`, `pv`, `uv`, `updated_at`)
  SELECT `feed_id`, COUNT(*), COUNT(DISTINCT `ip`),
         COALESCE(MAX(`created_at`), unixepoch())
  FROM `visits` WHERE `feed_id` IN (SELECT `id` FROM `feeds`)
  GROUP BY `feed_id`;
INSERT OR IGNORE INTO `site_visit_visitors` (`ip`)
  SELECT DISTINCT `ip` FROM `visits`;
INSERT OR IGNORE INTO `site_today_visitors` (`day`, `ip`)
  SELECT date('now', '+8 hours'), `ip` FROM `visits`
  WHERE `created_at` >= CAST(strftime('%s', date('now', '+8 hours') || ' 00:00:00', '-8 hours') AS INTEGER);
INSERT OR IGNORE INTO `site_visit_stats`
  (`id`, `total_pv`, `total_uv`, `first_visit_at`, `today_date`, `today_pv`, `today_uv`)
  SELECT 1, COUNT(*), COUNT(DISTINCT `ip`), MIN(`created_at`),
         date('now', '+8 hours'),
         COALESCE(SUM(CASE WHEN `created_at` >= CAST(strftime('%s', date('now', '+8 hours') || ' 00:00:00', '-8 hours') AS INTEGER) THEN 1 ELSE 0 END), 0),
         COUNT(DISTINCT CASE WHEN `created_at` >= CAST(strftime('%s', date('now', '+8 hours') || ' 00:00:00', '-8 hours') AS INTEGER) THEN `ip` END)
  FROM `visits`;
-- 空串别名归一为 NULL（无别名），与应用层写入一致；唯一索引由 ensureSchema 建
UPDATE `feeds` SET `alias` = NULL WHERE `alias` = '';
-- 标签/评论 SQL 分页索引（ensureSchema D1_INDEX_SQL 同批）
CREATE INDEX IF NOT EXISTS `idx_feed_hashtags_hashtag_feed` ON `feed_hashtags`(`hashtag_id`, `feed_id`);
CREATE INDEX IF NOT EXISTS `idx_feed_hashtags_feed_hashtag` ON `feed_hashtags`(`feed_id`, `hashtag_id`);
DROP INDEX IF EXISTS `idx_feed_hashtags_hashtag`;
DROP INDEX IF EXISTS `idx_feed_hashtags_feed`;
CREATE INDEX IF NOT EXISTS `idx_comments_feed_status_parent_created` ON `comments`(`feed_id`, `status`, `parent_id`, `created_at`, `id`);
