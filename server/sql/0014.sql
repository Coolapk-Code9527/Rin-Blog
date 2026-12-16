-- AI 助手 B期写操作待确认卡（2026-12-16）：模型 propose_* 只生成卡片行，
-- 管理员 confirm 才执行真实写；payload=待执行参数 JSON，snapshot=执行前
-- 目标快照 JSON（stale 复核 + undo 恢复），result=执行结果 JSON。
-- status: pending/executing/executed/rejected/expired/failed/undoing/undone；
-- danger: normal/high（发布/删除/删有引用标签）。ensureSchema 同步建表。
CREATE TABLE IF NOT EXISTS `ai_pending_actions` (
  `id` integer PRIMARY KEY NOT NULL,
  `conversation_id` integer REFERENCES `ai_conversations`(`id`) ON DELETE SET NULL,
  `kind` text NOT NULL,
  `title` text DEFAULT '' NOT NULL,
  `summary` text DEFAULT '' NOT NULL,
  `danger` text DEFAULT 'normal' NOT NULL,
  `status` text DEFAULT 'pending' NOT NULL,
  `payload` text NOT NULL,
  `snapshot` text,
  `result` text,
  `error` text,
  `created_at` integer DEFAULT (unixepoch()) NOT NULL,
  `expires_at` integer NOT NULL,
  `updated_at` integer DEFAULT (unixepoch()) NOT NULL,
  `executed_at` integer
);
CREATE INDEX IF NOT EXISTS `idx_ai_pending_actions_status` ON `ai_pending_actions`(`status`, `id`);
CREATE INDEX IF NOT EXISTS `idx_ai_pending_actions_conversation` ON `ai_pending_actions`(`conversation_id`, `id`);
