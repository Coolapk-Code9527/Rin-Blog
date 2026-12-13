-- comments.parent_id 列由 0000（新库）/迁移脚本 ensureSchema（旧库）保证存在，
-- 此处只建索引，保证可重复执行。
CREATE INDEX IF NOT EXISTS `idx_comments_parent_id` ON `comments`(`parent_id`);
CREATE INDEX IF NOT EXISTS `idx_comments_feed_parent` ON `comments`(`feed_id`, `parent_id`);
