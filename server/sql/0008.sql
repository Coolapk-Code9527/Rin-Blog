-- comments.parent_id 自引用外键（ON DELETE SET NULL）：SQLite 无法用 ALTER
-- 给已有列加外键，必须条件重建表，由迁移脚本 ensureSchema 按
-- pragma_foreign_key_list 检查后执行（存量孤儿/跨文章 parent_id 置空不删
-- 评论，存量环只报告不切边，见 scripts/fix-top-field.ts）。新库由 0000
-- 直接带外键。本文件只推进 migration_version（同 0007 惯例）。
SELECT 1;
