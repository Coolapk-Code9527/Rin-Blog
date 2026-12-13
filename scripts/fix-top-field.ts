import { $ } from "bun"

// 迁移前置收敛：纯 SQL 无法幂等表达的列补齐/表重建在这里按 pragma 条件执行，
// 保证 server/sql 整条链可重复跑（新库、旧库、半途失败重跑都不报错、不丢数据）。

type Typ = 'local' | 'remote'

async function query(typ: Typ, db: string, sql: string): Promise<any[]> {
    const out = await $`wrangler d1 execute ${db} --${typ} --json --command ${sql}`.quiet().text()
    const result = JSON.parse(out.slice(out.indexOf('[')))
    return result[0]?.results ?? []
}

async function exec(typ: Typ, db: string, sql: string) {
    await $`wrangler d1 execute ${db} --${typ} --json --command ${sql}`.quiet()
}

async function tableExists(typ: Typ, db: string, table: string): Promise<boolean> {
    const rows = await query(typ, db, `SELECT name FROM sqlite_master WHERE type='table' AND name='${table}'`)
    return rows.length > 0
}

async function columns(typ: Typ, db: string, table: string): Promise<Map<string, any>> {
    const rows = await query(typ, db, `SELECT name, "notnull" AS nn FROM pragma_table_info('${table}')`)
    return new Map(rows.map((r: any) => [r.name, r]))
}

export async function ensureSchema(typ: Typ, db: string) {
    // info 表 + migration_version 行（旧版只 UPDATE 不 INSERT，版本永远存不进去）
    await exec(typ, db, `CREATE TABLE IF NOT EXISTS info (key TEXT NOT NULL UNIQUE, value TEXT NOT NULL)`)
    await exec(typ, db, `INSERT INTO info(key, value) VALUES('migration_version', '-1') ON CONFLICT(key) DO NOTHING`)

    if (await tableExists(typ, db, 'feeds')) {
        const cols = await columns(typ, db, 'feeds')
        if (!cols.has('top')) {
            console.log("Adding top column to feeds")
            await exec(typ, db, `ALTER TABLE feeds ADD COLUMN top INTEGER DEFAULT 0 NOT NULL`)
        }
        if (!cols.has('cover')) {
            console.log("Adding cover column to feeds")
            await exec(typ, db, `ALTER TABLE feeds ADD COLUMN cover TEXT`)
        }
    }

    if (await tableExists(typ, db, 'comments')) {
        let cols = await columns(typ, db, 'comments')
        // 旧库 comments.user_id 为 NOT NULL 且无 nickname：条件重建一次，保留已有列数据
        if (cols.get('user_id')?.nn === 1 || !cols.has('nickname')) {
            console.log("Rebuilding comments (nullable user_id + nickname)")
            const nicknameExpr = cols.has('nickname') ? 'nickname' : 'NULL'
            const parentExpr = cols.has('parent_id') ? 'parent_id' : 'NULL'
            await exec(typ, db, `DROP TABLE IF EXISTS comments_new`)
            await exec(typ, db, `CREATE TABLE comments_new (id integer PRIMARY KEY NOT NULL, feed_id integer NOT NULL, user_id integer, nickname text, parent_id integer, content text NOT NULL, created_at integer DEFAULT (unixepoch()) NOT NULL, updated_at integer DEFAULT (unixepoch()) NOT NULL, FOREIGN KEY (feed_id) REFERENCES feeds(id) ON DELETE cascade, FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE cascade)`)
            await exec(typ, db, `INSERT INTO comments_new SELECT id, feed_id, user_id, ${nicknameExpr}, ${parentExpr}, content, created_at, updated_at FROM comments`)
            await exec(typ, db, `DROP TABLE comments`)
            await exec(typ, db, `ALTER TABLE comments_new RENAME TO comments`)
            cols = await columns(typ, db, 'comments')
        }
        if (!cols.has('parent_id')) {
            console.log("Adding parent_id column to comments")
            await exec(typ, db, `ALTER TABLE comments ADD COLUMN parent_id integer`)
        }
    }
}

// 兼容旧调用点：收敛逻辑已并入 ensureSchema
export async function fixTopField(typ: Typ, db: string, _isInfoExistResult?: boolean) {
    await ensureSchema(typ, db)
}

export async function isInfoExist(typ: Typ, db: string) {
    return tableExists(typ, db, 'info')
}

export async function getMigrationVersion(typ: Typ, db: string) {
    await ensureSchema(typ, db)
    const rows = await query(typ, db, `SELECT value FROM info WHERE key='migration_version'`)
    if (rows.length === 0) return -1
    const v = parseInt(rows[0].value)
    return Number.isNaN(v) ? -1 : v
}

export async function updateMigrationVersion(typ: Typ, db: string, version: number) {
    await exec(typ, db, `CREATE TABLE IF NOT EXISTS info (key TEXT NOT NULL UNIQUE, value TEXT NOT NULL)`)
    await exec(typ, db, `INSERT INTO info(key, value) VALUES('migration_version', '${version}') ON CONFLICT(key) DO UPDATE SET value=excluded.value`)
    console.log("Updated migration_version to", version)
}
