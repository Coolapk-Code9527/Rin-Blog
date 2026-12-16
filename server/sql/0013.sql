-- AI 助手 A期只读（2026-12-16）：会话存档两表。ensureSchema 同步建表，
-- 本文件保证纯 SQL 链也能补齐。只存管理员对话，删会话级联删消息。
CREATE TABLE IF NOT EXISTS `ai_conversations` (
  `id` integer PRIMARY KEY NOT NULL,
  `title` text DEFAULT '' NOT NULL,
  `created_at` integer DEFAULT (unixepoch()) NOT NULL,
  `updated_at` integer DEFAULT (unixepoch()) NOT NULL
);
CREATE TABLE IF NOT EXISTS `ai_messages` (
  `id` integer PRIMARY KEY NOT NULL,
  `conversation_id` integer NOT NULL REFERENCES `ai_conversations`(`id`) ON DELETE CASCADE,
  `role` text NOT NULL,
  `content` text NOT NULL,
  `tool_calls` text,
  `created_at` integer DEFAULT (unixepoch()) NOT NULL
);
CREATE INDEX IF NOT EXISTS `idx_ai_messages_conversation` ON `ai_messages`(`conversation_id`, `id`);
