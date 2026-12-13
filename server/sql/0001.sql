-- visits 表；comments 的 nickname/可空 user_id 改造已收敛到迁移脚本的
-- 条件重建（scripts/fix-top-field.ts ensureSchema），此处不再无条件重建表，
-- 保证整条迁移链可重复执行（幂等）。
CREATE TABLE IF NOT EXISTS `visits` (
	`id` integer PRIMARY KEY NOT NULL,
	`feed_id` integer NOT NULL,
	`ip` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`feed_id`) REFERENCES `feeds`(`id`) ON UPDATE no action ON DELETE cascade
);
