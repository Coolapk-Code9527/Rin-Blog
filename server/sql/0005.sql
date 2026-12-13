-- P0 配置私有化：站点配置改存 D1 info 表（config:server / config:client），
-- 公共缓存改为 isolate 内存 TTL，不再写公开 R2 JSON。
-- 幂等：可重复执行。代码侧 load/save 前也会 CREATE TABLE IF NOT EXISTS 兜底。
CREATE TABLE IF NOT EXISTS info (
    key TEXT NOT NULL UNIQUE,
    value TEXT NOT NULL
);
