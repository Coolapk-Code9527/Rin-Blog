-- CPU 结构优化：feeds.cover 预计算封面列。
-- 裸 ALTER ADD COLUMN 不可重入，列补齐由迁移脚本 ensureSchema 按 pragma 条件执行，
-- 本文件只推进 migration_version（见深度评估三、迁移铁律）。
SELECT 1;
