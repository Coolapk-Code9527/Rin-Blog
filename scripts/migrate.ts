// 只迁移不部署：跑 server/sql 幂等链 + ensureSchema 条件补列，绝不改配置/灌 secrets/部署。
// 用法：
//   bun scripts/migrate.ts                 # 本地 D1（默认，--local）
//   bun scripts/migrate.ts --remote --db rin --confirm   # 生产，必须显式确认，执行前先备份
import * as fs from "fs";
import * as path from "path";
import { execSync } from "child_process";
import { ensureSchema, getMigrationVersion, updateMigrationVersion } from "./fix-top-field";

const args = process.argv.slice(2);
const remote = args.includes("--remote");
const dbIdx = args.indexOf("--db");
const DB_NAME = dbIdx >= 0 ? args[dbIdx + 1] : "rin";
const typ = remote ? "remote" : "local";

if (remote && !args.includes("--confirm")) {
  console.error("拒绝执行：--remote 必须同时带 --db <库名> --confirm，且执行前先做 d1 export 备份。");
  process.exit(1);
}
console.log(`Migrating D1 "${DB_NAME}" (${typ}) — migrate only, no deploy.`);

const SQL_DIR = path.join(__dirname, "..", "server", "sql");
await ensureSchema(typ as any, DB_NAME);
const migrationVersion = await getMigrationVersion(typ as any, DB_NAME);
const sqlFiles = fs
  .readdirSync(SQL_DIR)
  .filter((f) => f.endsWith(".sql"))
  .filter((f) => parseInt(f.split("-")[0]) > migrationVersion)
  .sort();
console.log("migration_version:", migrationVersion, "pending:", sqlFiles);

for (const file of sqlFiles) {
  execSync(`wrangler d1 execute ${DB_NAME} --${typ} --file "${path.join(SQL_DIR, file)}"`, {
    stdio: "inherit",
  });
  console.log(`Executed ${file}`);
}
if (sqlFiles.length > 0) {
  await updateMigrationVersion(typ as any, DB_NAME, parseInt(sqlFiles[sqlFiles.length - 1].split("-")[0]));
}
await ensureSchema(typ as any, DB_NAME);
console.log("Migration done.");
