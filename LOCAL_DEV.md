# Rin-Blog 本地开发指南

## 原则：本地开发不连生产库

本地一律用 Wrangler 本地模拟（local D1 / 本地 R2 模拟），**不要**用 `--remote` 连生产 D1/R2，
不要把生产 `wrangler.toml` 的 database_id 指向本地开发。生产数据只在部署时由 Wrangler 操作。

## 环境

- Bun（包管理与运行时）、Node 20+
- 安装依赖：`bun install --frozen-lockfile`

## 启动

```bash
# 后端（本地模拟 D1，端口 11498）
cd server && bunx wrangler dev --port 11498 --local
# 前端（另一个终端，端口 5173）
cd client && bunx --bun vite
```

或根目录 `bun run dev:client` + 手动起后端。根目录 `dev:server` 历史上带 `--remote`，不要用它连生产。

## 本地数据库初始化

```bash
bun run db:migrate   # scripts/dev-migrator.ts，对本地 D1 跑 server/sql 迁移链（幂等，可重跑）
```

迁移链 `server/sql/0000~0006.sql` 全部幂等；列补齐（feeds.top、comments.nickname/parent_id）
与旧库 comments 条件重建由 `scripts/fix-top-field.ts` 的 `ensureSchema` 在迁移前按 pragma 执行，
版本号存 D1 `info` 表 `migration_version`。

## 环境变量

- 后端本地：`.dev.vars`（不提交）放 `RIN_GITHUB_CLIENT_ID/SECRET`、`JWT_SECRET`、`S3_ACCESS_KEY_ID/SECRET`；
  本地可用占位值，登录/上传功能需要真实值时再填自己的测试应用。
- 前端：`client/.env.local` 只放白名单变量 `API_URL/NAME/DESCRIPTION/AVATAR/PAGE_SIZE/REACT_APP_DEBUG_*`，
  `vite.config.ts` 只注入白名单，其余环境变量不会进前端包。本地 `API_URL=http://localhost:11498`。

## 站点配置

站点配置（client/server config）存 D1 `info` 表（`config:client`/`config:server`），
不再写公开 R2 JSON；公共缓存为 Worker 内存 TTL。设置页修改即落 D1。

## 测试与检查

```bash
bun run test          # 纯函数最小测试（标签/游标/alert剥离/redirect白名单）
cd server && bunx tsc --noEmit
cd client && bun run build:skip-check
```
