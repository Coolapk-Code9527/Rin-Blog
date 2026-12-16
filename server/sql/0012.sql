-- D1 rows_read 治理（2026-12-16）：visits 已 1 万+ 行，是唯一大表。
-- 近 24h rows_read 5.14M 中，页脚统计三条全表扫 visits 占约 80%，
-- 列表/详情 PV·UV 批量聚合占约 20%。本迁移补覆盖索引：
--   visits(feed_id, ip)    列表/详情 PV·UV、popular 排序子查询走覆盖索引，不再回表取 ip
--   visits(created_at, ip) 今日统计走范围扫、MIN(created_at) 取索引首项，不再全表扫
--   其余小表按等值查询补索引（alias/name/openid 等），防表长大后全表扫。
-- ensureSchema 同步建同一批索引（scripts/fix-top-field.ts D1_INDEX_SQL），
-- 本文件保证纯 SQL 链也能补齐。建索引一次性扫表计 rows_read/rows_written，量级约 visits 行数。
CREATE INDEX IF NOT EXISTS `idx_visits_feed_ip` ON `visits`(`feed_id`, `ip`);
CREATE INDEX IF NOT EXISTS `idx_visits_created_ip` ON `visits`(`created_at`, `ip`);
-- 旧单列索引被 (feed_id, ip) 前缀覆盖，删掉省每次 visit 插入的索引写
DROP INDEX IF EXISTS `idx_visits_feed`;
CREATE INDEX IF NOT EXISTS `idx_feeds_alias` ON `feeds`(`alias`);
CREATE INDEX IF NOT EXISTS `idx_hashtags_name` ON `hashtags`(`name`);
CREATE INDEX IF NOT EXISTS `idx_users_openid` ON `users`(`openid`);
CREATE INDEX IF NOT EXISTS `idx_comments_feed_status_created` ON `comments`(`feed_id`, `status`, `created_at`);
CREATE INDEX IF NOT EXISTS `idx_comments_source_status_id` ON `comments`(`source`, `status`, `id`);
CREATE INDEX IF NOT EXISTS `idx_feed_files_file` ON `feed_files`(`file_id`, `feed_id`);
-- ai_usage 今日用量 SUM(neurons_est) 走覆盖索引，替代旧单列索引
CREATE INDEX IF NOT EXISTS `idx_ai_usage_created_neurons` ON `ai_usage`(`created_at`, `neurons_est`);
DROP INDEX IF EXISTS `idx_ai_usage_created`;
