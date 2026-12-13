-- 收敛迁移（幂等）：info 表兜底 + 常用查询索引。
-- feeds.top / comments.nickname / comments.parent_id 等列的补齐无法用纯 SQL
-- 幂等表达，由迁移脚本 ensureSchema 按 pragma 检查后执行。
CREATE TABLE IF NOT EXISTS `info` (
	`key` text NOT NULL UNIQUE,
	`value` text NOT NULL
);
CREATE INDEX IF NOT EXISTS `idx_feeds_listed_draft_top` ON `feeds`(`listed`, `draft`, `top`, `created_at`);
CREATE INDEX IF NOT EXISTS `idx_comments_feed` ON `comments`(`feed_id`, `created_at`);
CREATE INDEX IF NOT EXISTS `idx_visits_feed` ON `visits`(`feed_id`);
CREATE INDEX IF NOT EXISTS `idx_feed_hashtags_feed` ON `feed_hashtags`(`feed_id`);
CREATE INDEX IF NOT EXISTS `idx_feed_hashtags_hashtag` ON `feed_hashtags`(`hashtag_id`);
