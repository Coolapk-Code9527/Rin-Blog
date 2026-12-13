# Rin-Blog 本地开发指南

## 原则：本地开发不连生产库

本地一律 Wrangler 本地模拟（`--local` 本地 D1），**禁止** `--remote` 连生产。
默认脚本已改本地：`bun run dev:server` = `wrangler dev --port 11498 --local`；
`server` 包的 `dev:remote` 已禁用（直接报错），远程调试需手动执行并自担风险。

## 首次搭建（约 15 分钟）

```bash
bun install --frozen-lockfile

# 1. 本地 wrangler 配置（wrangler.toml 已被 gitignore，不提交）
cp wrangler.example.toml wrangler.toml
# 把 database_id 改成任意占位 UUID（如 00000000-0000-0000-0000-000000000001），
# 本地模式只用 database_name 建本地 SQLite，不会连生产。

# 2. 本地环境变量（占位值即可跑通接口）
cp .dev.vars.example .dev.vars

# 3. 初始化本地 D1 + 假数据种子（幂等，可重跑）
bun run db:migrate        # 或 bun run db:migrate:only（只迁移不部署）
bun run db:seed:local     # 管理员 id=1、示例文章/标签/评论，零生产数据
bun run db:verify-schema  # 只读比对本地结构
```

## 日常启动

```bash
bun run dev:server   # 后端 http://localhost:11498（本地 D1，热重载）
bun run dev:client   # 前端 http://localhost:5173（开发模式自动连 localhost:11498）
# 或根目录 bun run dev 同时起两个
bun run dev:cron     # 需要测 cron 时（--test-scheduled 手动触发）
```

## 本地管理员登录

- 日常推荐自签 JWT：用 `.dev.vars` 的 `JWT_SECRET` 按服务端格式签一个
  `{ id: 1, exp: 7d }` 的 token，塞进前端 cookie `token`，管理功能全可用。
- 真登录流程：自建 GitHub OAuth App，callback 填
  `http://localhost:11498/user/github/callback`，把 Client ID/Secret 写进 `.dev.vars`。
  空库首个登录用户自动成为管理员。

## 文件上传 / MinIO（按需，本阶段未搭建）

R2 走 S3 API 而非 binding，wrangler 本地 R2 模拟无效。本地测上传需 MinIO：

```bash
docker run -d --name rin-minio -p 9000:9000 -p 9001:9001 \
  -e MINIO_ROOT_USER=minioadmin -e MINIO_ROOT_PASSWORD=minioadmin \
  minio/minio server /data --console-address ":9001"
# 控制台 http://localhost:9001 建桶 blogbucket，并设为公开读
```

`.dev.vars.example` 的 `S3_*` 已按此预填（path-style）。不装 MinIO 时
文章/评论/设置等功能不受影响，只有上传/文件管理/RSS 落桶类接口会失败。

## 迁移纪律

- 新字段只能加进 `scripts/fix-top-field.ts` 的 `ensureSchema` 条件 ALTER，
  禁止在 `server/sql/NNNN.sql` 写裸 `ALTER ADD COLUMN`（重跑必失败）。
- 只迁移入口：`bun run db:migrate:only`（本地）；
  生产：`bun scripts/migrate.ts --remote --db rin --confirm`，执行前先 `d1 export` 备份，
  迁移后跑 `bun scripts/verify-schema.ts --remote --db rin` 只读核对，再部署。
- 本地验证三件套：新库全链、旧库全链、同库连跑两遍。

## 站点配置

配置存 D1 `info` 表（`config:client`/`config:server`），公共缓存为 Worker 内存 TTL。
本地设置页修改只落本地 D1。

## 测试与检查

```bash
bun run test
cd server && bunx tsc --noEmit   # 已知既有 1 个 image.ts 错误
cd client && bunx tsc --noEmit && bun run build:skip-check
```

部署后仍须浏览器实际打开线上确认渲染，本地通过不等于线上通过。
