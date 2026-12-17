// 结构只读比对：pragma dump 实际表/列，与期望清单比对，报告缺失/多余。不写任何数据。
// 用法：
//   bun scripts/verify-schema.ts            # 本地
//   bun scripts/verify-schema.ts --remote --db rin   # 生产只读（SELECT/pragma，不修改）
import { $ } from "bun";

const args = process.argv.slice(2);
const remote = args.includes("--remote");
const dbIdx = args.indexOf("--db");
const DB_NAME = dbIdx >= 0 ? args[dbIdx + 1] : "rin";
const typ = remote ? "remote" : "local";

// 期望结构：与 server/src/db/schema.ts + server/sql 链保持同步，改 schema 时同步更新此处
const EXPECTED: Record<string, string[]> = {
  users: ["id", "username", "openid", "avatar", "permission", "created_at", "updated_at"],
  feeds: ["id", "alias", "title", "content", "summary", "summary_source", "content_hash", "ai_summary_status", "cover", "cover_source", "listed", "draft", "top", "uid", "created_at", "updated_at"],
  comments: ["id", "feed_id", "user_id", "nickname", "parent_id", "status", "source", "content", "created_at", "updated_at"],
  hashtags: ["id", "name", "description", "created_at", "updated_at"],
  feed_hashtags: ["feed_id", "hashtag_id", "created_at", "updated_at"],
  friends: ["id", "name", "desc", "avatar", "url", "uid", "accepted", "health", "sort", "created_at", "updated_at"],
  files: ["id", "path", "name", "size", "mime_type", "user_id", "thumbnail_hash", "width", "height", "access_level", "is_folder", "parent_path", "hash", "created_at", "modified_at"],
  info: ["key", "value"],
  ai_usage: ["id", "feature", "provider", "model", "status", "neurons_est", "duration_ms", "error", "feed_id", "created_at"],
  visits: ["id", "feed_id", "ip", "created_at"],
  feed_visit_stats: ["feed_id", "pv", "uv", "updated_at"],
  feed_visit_visitors: ["feed_id", "ip"],
  site_visit_stats: ["id", "total_pv", "total_uv", "first_visit_at", "today_date", "today_pv", "today_uv"],
  site_visit_visitors: ["ip"],
  site_today_visitors: ["day", "ip"],
  feed_files: ["feed_id", "file_id", "relation_type", "display_order", "created_at"],
  ai_conversations: ["id", "title", "created_at", "updated_at"],
  ai_messages: ["id", "conversation_id", "role", "content", "tool_calls", "created_at"],
  ai_pending_actions: ["id", "conversation_id", "kind", "title", "summary", "danger", "status", "payload", "snapshot", "result", "error", "created_at", "expires_at", "updated_at", "executed_at"],
};

// D1 rows_read 治理索引（0012 / ensureSchema D1_INDEX_SQL）：缺失说明迁移未跑，
// visits 全表扫会再次烧满免费档 rows_read
const EXPECTED_INDEXES = [
  "idx_visits_feed_ip",
  "idx_visits_created_ip",
  "idx_feeds_alias",
  "idx_hashtags_name",
  "idx_users_openid",
  "idx_comments_feed_status_created",
  "idx_comments_source_status_id",
  "idx_feed_files_file",
  "idx_ai_usage_created_neurons",
  "idx_ai_messages_conversation",
  "idx_ai_pending_actions_status",
  "idx_ai_pending_actions_conversation",
  // 结构批（0015）：标签/评论分页索引 + alias 部分唯一索引
  // （存量重复别名时 ensureSchema 跳过建唯一索引，此处会报缺失，
  // 改掉重复后重跑迁移补齐）
  "idx_feed_hashtags_hashtag_feed",
  "idx_feed_hashtags_feed_hashtag",
  "idx_comments_feed_status_parent_created",
  "idx_feeds_alias_unique",
];

async function query(sql: string): Promise<any[]> {
  const out = await $`wrangler d1 execute ${DB_NAME} --${typ} --json --command ${sql}`.quiet().text();
  const result = JSON.parse(out.slice(out.indexOf('[')));
  return result[0]?.results ?? [];
}

let problems = 0;
const tables = (await query(`SELECT name, sql FROM sqlite_master WHERE type='table'`)) as any[];
const tableNames = new Set(tables.map((t) => t.name));
for (const [table, cols] of Object.entries(EXPECTED)) {
  if (!tableNames.has(table)) {
    console.log(`MISSING TABLE ${table}`);
    problems++;
    continue;
  }
  const actual = new Set(
    (await query(`SELECT name FROM pragma_table_info('${table}')`)).map((r: any) => r.name),
  );
  for (const c of cols) {
    if (!actual.has(c)) {
      console.log(`MISSING COLUMN ${table}.${c}`);
      problems++;
    }
  }
  for (const c of actual) {
    if (!cols.includes(c)) console.log(`EXTRA COLUMN ${table}.${c} (仅报告，不处理)`);
  }
}
// comments.parent_id 必须有自引用外键 ON DELETE SET NULL（防幽灵回复，
// 由 ensureSchema 条件重建补齐）；缺失说明迁移未跑或重建未生效
if (tableNames.has("comments")) {
  const fkRows = (await query(
    `SELECT "table" AS tbl, "from" AS frm, "to" AS dst, on_delete AS od FROM pragma_foreign_key_list('comments')`,
  )) as any[];
  const parentFk = fkRows.find((r) => r.frm === "parent_id");
  if (!parentFk) {
    console.log("MISSING FK comments.parent_id -> comments.id (跑 bun scripts/migrate.ts 补齐)");
    problems++;
  } else if (parentFk.tbl !== "comments" || parentFk.dst !== "id" || String(parentFk.od).toUpperCase() !== "SET NULL") {
    console.log(`WRONG FK comments.parent_id -> ${parentFk.tbl}.${parentFk.dst} ON DELETE ${parentFk.od} (期望 comments.id SET NULL)`);
    problems++;
  }
}
// info 表必须有 UNIQUE(key)，否则 ON CONFLICT 迁移与配置保存会挂
const infoSql = tables.find((t) => t.name === "info")?.sql ?? "";
if (infoSql && !/UNIQUE/i.test(infoSql)) {
  console.log("WARNING info 表无 UNIQUE 约束，migration_version/config 的 ON CONFLICT 会失败");
  problems++;
}
const indexRows = (await query(`SELECT name FROM sqlite_master WHERE type='index'`)) as any[];
const indexNames = new Set(indexRows.map((r: any) => r.name));
for (const idx of EXPECTED_INDEXES) {
  if (!indexNames.has(idx)) {
    console.log(`MISSING INDEX ${idx} (跑 bun scripts/migrate.ts 补齐)`);
    problems++;
  }
}
const version = await query(`SELECT value FROM info WHERE key='migration_version'`).catch(() => []);
console.log(`migration_version = ${version[0]?.value ?? "(无)"}`);
console.log(problems === 0 ? "Schema OK" : `Schema problems: ${problems}`);
process.exit(problems === 0 ? 0 : 1);
