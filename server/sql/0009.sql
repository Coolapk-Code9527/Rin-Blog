-- friends.sort（友链手动排序）+ files.width/height（图片宽高占位防 CLS）：
-- 纯 SQL 无法幂等 ADD COLUMN，由迁移脚本 ensureSchema 按 pragma 条件补列
-- （见 scripts/fix-top-field.ts）。本文件只推进 migration_version（同 0007/0008 惯例）。
SELECT 1;
