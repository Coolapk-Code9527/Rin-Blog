-- AI 第0+1期：feeds.summary_source/content_hash/ai_summary_status、
-- comments.status/source 预留、ai_usage 用量表。
-- 纯 SQL 无法幂等 ADD COLUMN，由迁移脚本 ensureSchema 按 pragma 条件补列/建表
-- （见 scripts/fix-top-field.ts）。本文件只推进 migration_version（同 0007-0009 惯例）。
SELECT 1;
