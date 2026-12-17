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

// ---- comments 重建（parent_id 自引用外键，2026-12-14 幽灵数据审查 P0）----
// 外键 ON DELETE SET NULL：删父评论子回复提升为根，与列表构建语义一致，不级联删回复。
// 存量数据策略（不盲删）：
//   - parent 指向不存在的评论（孤儿）或其他文章的评论（跨文章挂载）：
//     只把 parent_id 置空提升为根，评论本身保留，显示结果与现状一致；
//     重建前打印受影响 id 清单留痕。
//   - 存量环（互为父子等）：外键本身合法、切哪条边是业务决定，迁移只检测
//     并打印 id 警告，不自动改；插入校验已阻止新回复挂到环上，存量环待对账处置。
// 复制分两步的原因：comments_new 的自引用外键指向 comments_new 自身，
// 若复制时直接带 parent_id，环/子先于父的行会因父行未入新表触发外键失败；
// 若外键指向旧 comments，DROP 旧表会按 SET NULL 把新表 parent_id 全部置空。
// 故先以 parent_id=NULL 复制全表，再 UPDATE 回填（此时父行已在新表，环也合法）。

export const COMMENTS_NEW_DDL = `CREATE TABLE comments_new (id integer PRIMARY KEY NOT NULL, feed_id integer NOT NULL, user_id integer, nickname text, parent_id integer, content text NOT NULL, created_at integer DEFAULT (unixepoch()) NOT NULL, updated_at integer DEFAULT (unixepoch()) NOT NULL, FOREIGN KEY (feed_id) REFERENCES feeds(id) ON DELETE cascade, FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE cascade, FOREIGN KEY (parent_id) REFERENCES comments_new(id) ON DELETE SET NULL)`

export function commentsCopySql(hasNickname: boolean): string {
    const nicknameExpr = hasNickname ? 'nickname' : 'NULL'
    return `INSERT INTO comments_new SELECT id, feed_id, user_id, ${nicknameExpr}, NULL, content, created_at, updated_at FROM comments`
}

// 回填 parent_id：仅当父评论存在且同文章才保留，其余（孤儿/跨文章）置空
export const COMMENTS_RESTORE_PARENT_SQL = `UPDATE comments_new SET parent_id = (SELECT CASE WHEN o.parent_id IS NOT NULL AND EXISTS (SELECT 1 FROM comments p WHERE p.id = o.parent_id AND p.feed_id = o.feed_id) THEN o.parent_id ELSE NULL END FROM comments o WHERE o.id = comments_new.id)`

export const COMMENTS_ORPHAN_SQL = `SELECT id, feed_id, parent_id FROM comments WHERE parent_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM comments p WHERE p.id = comments.parent_id AND p.feed_id = comments.feed_id) ORDER BY id`

export const COMMENTS_CYCLE_SQL = `WITH RECURSIVE chain(start_id, id, parent_id, depth) AS (SELECT id, id, parent_id, 0 FROM comments WHERE parent_id IS NOT NULL UNION ALL SELECT c.start_id, p.id, p.parent_id, c.depth + 1 FROM chain c JOIN comments p ON p.id = c.parent_id WHERE c.depth < 1000) SELECT DISTINCT start_id AS id FROM chain WHERE id = start_id AND depth > 0 ORDER BY id`

// DROP 旧表会连带删索引（0004/0006 建的），重建后必须补回
export const COMMENTS_INDEX_SQL = [
    `CREATE INDEX IF NOT EXISTS idx_comments_parent_id ON comments(parent_id)`,
    `CREATE INDEX IF NOT EXISTS idx_comments_feed_parent ON comments(feed_id, parent_id)`,
    `CREATE INDEX IF NOT EXISTS idx_comments_feed ON comments(feed_id, created_at)`,
]

export function hasParentForeignKey(fkRows: any[]): boolean {
    return fkRows.some((r: any) =>
        r.tbl === 'comments' && r.frm === 'parent_id' && r.dst === 'id' &&
        String(r.od).toUpperCase() === 'SET NULL')
}

async function rebuildComments(typ: Typ, db: string, cols: Map<string, any>) {
    if (cols.has('parent_id')) {
        const orphans = await query(typ, db, COMMENTS_ORPHAN_SQL)
        if (orphans.length > 0) {
            console.log(`comments 存量孤儿/跨文章 parent_id ${orphans.length} 条，将置空提升为根（不删评论）:`,
                orphans.slice(0, 20).map((r: any) => `#${r.id}(feed ${r.feed_id} -> parent ${r.parent_id})`).join(', '),
                orphans.length > 20 ? `... 等 ${orphans.length} 条` : '')
        }
        const cycles = await query(typ, db, COMMENTS_CYCLE_SQL)
        if (cycles.length > 0) {
            console.warn(`comments 存量环 ${cycles.length} 个节点，迁移不自动切边，待对账处置:`,
                cycles.slice(0, 20).map((r: any) => `#${r.id}`).join(', '),
                cycles.length > 20 ? `... 等 ${cycles.length} 个` : '')
        }
    }
    await exec(typ, db, `DROP TABLE IF EXISTS comments_new`)
    await exec(typ, db, COMMENTS_NEW_DDL)
    await exec(typ, db, commentsCopySql(cols.has('nickname')))
    if (cols.has('parent_id')) {
        await exec(typ, db, COMMENTS_RESTORE_PARENT_SQL)
    }
    await exec(typ, db, `DROP TABLE comments`)
    await exec(typ, db, `ALTER TABLE comments_new RENAME TO comments`)
    for (const sql of COMMENTS_INDEX_SQL) {
        await exec(typ, db, sql)
    }
}

// D1 rows_read 治理索引（2026-12-16，与 server/sql/0012.sql 同批）：
// visits 是唯一大表（1 万+ 行），页脚统计/列表 PV·UV 全表扫曾一天烧满
// 免费档 500 万 rows_read。覆盖索引让今日统计走范围扫、MIN 取首项、
// PV·UV 不回表。纯 CREATE INDEX IF NOT EXISTS 可幂等表达，sql 链与此处双写。
export const D1_INDEX_SQL: Record<string, string[]> = {
    visits: [
        `CREATE INDEX IF NOT EXISTS idx_visits_feed_ip ON visits(feed_id, ip)`,
        `CREATE INDEX IF NOT EXISTS idx_visits_created_ip ON visits(created_at, ip)`,
        // 旧单列索引被 (feed_id, ip) 前缀覆盖，删掉省插入索引写
        `DROP INDEX IF EXISTS idx_visits_feed`,
    ],
    feeds: [`CREATE INDEX IF NOT EXISTS idx_feeds_alias ON feeds(alias)`],
    hashtags: [`CREATE INDEX IF NOT EXISTS idx_hashtags_name ON hashtags(name)`],
    users: [`CREATE INDEX IF NOT EXISTS idx_users_openid ON users(openid)`],
    comments: [
        `CREATE INDEX IF NOT EXISTS idx_comments_feed_status_created ON comments(feed_id, status, created_at)`,
        `CREATE INDEX IF NOT EXISTS idx_comments_source_status_id ON comments(source, status, id)`,
        // 结构批：评论根分页 (feed_id,status,parent_id,created_at,id) 覆盖排序+计数
        `CREATE INDEX IF NOT EXISTS idx_comments_feed_status_parent_created ON comments(feed_id, status, parent_id, created_at, id)`,
    ],
    feed_hashtags: [
        // 结构批：标签页按 hashtag 取文章、文章批量取标签；复合索引覆盖旧单列
        `CREATE INDEX IF NOT EXISTS idx_feed_hashtags_hashtag_feed ON feed_hashtags(hashtag_id, feed_id)`,
        `CREATE INDEX IF NOT EXISTS idx_feed_hashtags_feed_hashtag ON feed_hashtags(feed_id, hashtag_id)`,
        `DROP INDEX IF EXISTS idx_feed_hashtags_hashtag`,
        `DROP INDEX IF EXISTS idx_feed_hashtags_feed`,
    ],
    feed_files: [`CREATE INDEX IF NOT EXISTS idx_feed_files_file ON feed_files(file_id, feed_id)`],
    ai_usage: [
        `CREATE INDEX IF NOT EXISTS idx_ai_usage_created_neurons ON ai_usage(created_at, neurons_est)`,
        `DROP INDEX IF EXISTS idx_ai_usage_created`,
    ],
}

// ---- visits 汇总层 + alias 唯一约束（结构批 2026-12-18，0015 同批）----
// 汇总表读路径 O(1)，原始 visits 保留可重建；回填全部 INSERT OR IGNORE
// 幂等（INSERT SELECT 后接 ON CONFLICT 在 SQLite 有语法歧义），已有汇总行不被覆盖。
// 今日口径 UTC+8：date('now','+8 hours') 为今日日期串，今日零点 unix 秒
// 由该日期串回退 8 小时换算，与 server/src/utils/visit-stats.ts 一致。
export const VISIT_SUMMARY_DDL = [
    `CREATE TABLE IF NOT EXISTS feed_visit_stats (feed_id integer PRIMARY KEY REFERENCES feeds(id) ON DELETE CASCADE, pv integer DEFAULT 0 NOT NULL, uv integer DEFAULT 0 NOT NULL, updated_at integer DEFAULT (unixepoch()) NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS feed_visit_visitors (feed_id integer NOT NULL REFERENCES feeds(id) ON DELETE CASCADE, ip text NOT NULL, PRIMARY KEY (feed_id, ip))`,
    `CREATE TABLE IF NOT EXISTS site_visit_stats (id integer PRIMARY KEY CHECK (id = 1), total_pv integer DEFAULT 0 NOT NULL, total_uv integer DEFAULT 0 NOT NULL, first_visit_at integer, today_date text DEFAULT '' NOT NULL, today_pv integer DEFAULT 0 NOT NULL, today_uv integer DEFAULT 0 NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS site_visit_visitors (ip text PRIMARY KEY)`,
    `CREATE TABLE IF NOT EXISTS site_today_visitors (day text NOT NULL, ip text NOT NULL, PRIMARY KEY (day, ip))`,
]

const TODAY_START_SQL = `CAST(strftime('%s', date('now', '+8 hours') || ' 00:00:00', '-8 hours') AS INTEGER)`

export const VISIT_SUMMARY_BACKFILL_SQL = [
    `INSERT OR IGNORE INTO feed_visit_visitors (feed_id, ip) SELECT DISTINCT feed_id, ip FROM visits WHERE feed_id IN (SELECT id FROM feeds)`,
    `INSERT OR IGNORE INTO feed_visit_stats (feed_id, pv, uv, updated_at) SELECT feed_id, COUNT(*), COUNT(DISTINCT ip), COALESCE(MAX(created_at), unixepoch()) FROM visits WHERE feed_id IN (SELECT id FROM feeds) GROUP BY feed_id`,
    `INSERT OR IGNORE INTO site_visit_visitors (ip) SELECT DISTINCT ip FROM visits`,
    `INSERT OR IGNORE INTO site_today_visitors (day, ip) SELECT date('now', '+8 hours'), ip FROM visits WHERE created_at >= ${TODAY_START_SQL}`,
    `INSERT OR IGNORE INTO site_visit_stats (id, total_pv, total_uv, first_visit_at, today_date, today_pv, today_uv) SELECT 1, COUNT(*), COUNT(DISTINCT ip), MIN(created_at), date('now', '+8 hours'), COALESCE(SUM(CASE WHEN created_at >= ${TODAY_START_SQL} THEN 1 ELSE 0 END), 0), COUNT(DISTINCT CASE WHEN created_at >= ${TODAY_START_SQL} THEN ip END) FROM visits`,
]

// alias 部分唯一索引：非空别名唯一，NULL（无别名）可多行。
// 存量若有重复别名，建索引必失败——ensureSchema 先查重打印清单并跳过
// 建索引（不删数据、不阻塞其余迁移），主人改掉重复后重跑迁移即补齐；
// 0015.sql 因此不直接建此索引（同 0008 条件迁移先例）。
export const ALIAS_UNIQUE_INDEX_SQL =
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_feeds_alias_unique ON feeds(alias) WHERE alias IS NOT NULL AND alias <> ''`
export const ALIAS_DUPLICATES_SQL =
    `SELECT alias, COUNT(*) AS n, GROUP_CONCAT(id) AS ids FROM feeds WHERE alias IS NOT NULL AND alias <> '' GROUP BY alias HAVING COUNT(*) > 1 ORDER BY alias`

async function ensureVisitSummaryAndAlias(typ: Typ, db: string) {
    if (await tableExists(typ, db, 'feeds')) {
        for (const sql of VISIT_SUMMARY_DDL) await exec(typ, db, sql)
        if (await tableExists(typ, db, 'visits')) {
            // 只在汇总缺失时回填（全站行不存在或文章汇总为空而 visits 有行），
            // 避免每次迁移全表扫 visits 烧 rows_read；回填语句本身幂等
            const site = await query(typ, db, `SELECT id FROM site_visit_stats WHERE id = 1`)
            const feedStats = await query(typ, db, `SELECT COUNT(*) AS n FROM feed_visit_stats`)
            const visitRows = await query(typ, db, `SELECT COUNT(*) AS n FROM visits`)
            if (visitRows[0]?.n > 0 && (site.length === 0 || feedStats[0]?.n === 0)) {
                console.log("Backfilling visit summary tables from visits")
                for (const sql of VISIT_SUMMARY_BACKFILL_SQL) await exec(typ, db, sql)
            }
        }
        // 空串别名归一为 NULL（无别名），与应用层写入一致
        await exec(typ, db, `UPDATE feeds SET alias = NULL WHERE alias = ''`)
        const dups = await query(typ, db, ALIAS_DUPLICATES_SQL)
        if (dups.length > 0) {
            console.warn(`feeds 存量重复别名 ${dups.length} 组，跳过唯一索引（改掉重复后重跑迁移补齐）:`,
                dups.slice(0, 20).map((r: any) => `"${r.alias}" x${r.n} (ids ${r.ids})`).join(', '))
        } else {
            await exec(typ, db, ALIAS_UNIQUE_INDEX_SQL)
        }
    }
}

async function ensureIndexes(typ: Typ, db: string) {
    for (const [table, sqls] of Object.entries(D1_INDEX_SQL)) {
        if (!(await tableExists(typ, db, table))) continue
        for (const sql of sqls) {
            await exec(typ, db, sql)
        }
    }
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

    if (await tableExists(typ, db, 'feeds')) {
        const cols = await columns(typ, db, 'feeds')
        if (!cols.has('summary_source')) {
            console.log("Adding summary_source column to feeds")
            await exec(typ, db, `ALTER TABLE feeds ADD COLUMN summary_source TEXT DEFAULT 'excerpt' NOT NULL`)
            // 存量非空摘要视为人工/既有，标 manual 防 AI 覆盖；空摘要保持 excerpt
            await exec(typ, db, `UPDATE feeds SET summary_source='manual' WHERE summary IS NOT NULL AND summary <> ''`)
        }
        if (!cols.has('content_hash')) {
            console.log("Adding content_hash column to feeds")
            await exec(typ, db, `ALTER TABLE feeds ADD COLUMN content_hash TEXT`)
        }
        if (!cols.has('cover_source')) {
            console.log("Adding cover_source column to feeds")
            await exec(typ, db, `ALTER TABLE feeds ADD COLUMN cover_source TEXT DEFAULT 'excerpt' NOT NULL`)
        }
        if (!cols.has('ai_summary_status')) {
            console.log("Adding ai_summary_status column to feeds")
            await exec(typ, db, `ALTER TABLE feeds ADD COLUMN ai_summary_status TEXT DEFAULT 'idle' NOT NULL`)
        }
    }

    await exec(typ, db, `CREATE TABLE IF NOT EXISTS ai_usage (id integer PRIMARY KEY NOT NULL, feature text NOT NULL, provider text NOT NULL, model text NOT NULL, status text NOT NULL, neurons_est integer DEFAULT 0 NOT NULL, duration_ms integer DEFAULT 0 NOT NULL, error text, feed_id integer, created_at integer DEFAULT (unixepoch()) NOT NULL)`)
    // ai_usage 索引并入 ensureIndexes 的覆盖索引 (created_at, neurons_est)

    if (await tableExists(typ, db, 'friends')) {
        const cols = await columns(typ, db, 'friends')
        if (!cols.has('sort')) {
            console.log("Adding sort column to friends")
            await exec(typ, db, `ALTER TABLE friends ADD COLUMN sort INTEGER DEFAULT 0 NOT NULL`)
        }
    }

    if (await tableExists(typ, db, 'files')) {
        const cols = await columns(typ, db, 'files')
        if (!cols.has('width')) {
            console.log("Adding width column to files")
            await exec(typ, db, `ALTER TABLE files ADD COLUMN width INTEGER`)
        }
        if (!cols.has('height')) {
            console.log("Adding height column to files")
            await exec(typ, db, `ALTER TABLE files ADD COLUMN height INTEGER`)
        }
    }

    // 上次重建若在 DROP comments 后、RENAME 前中断，数据在 comments_new 里，先救回
    if (!(await tableExists(typ, db, 'comments')) && await tableExists(typ, db, 'comments_new')) {
        console.log("Recovering comments from comments_new (interrupted rebuild)")
        await exec(typ, db, `ALTER TABLE comments_new RENAME TO comments`)
        for (const sql of COMMENTS_INDEX_SQL) {
            await exec(typ, db, sql)
        }
    }

    if (await tableExists(typ, db, 'comments')) {
        const cols = await columns(typ, db, 'comments')
        const fkRows = await query(typ, db,
            `SELECT "table" AS tbl, "from" AS frm, "to" AS dst, on_delete AS od FROM pragma_foreign_key_list('comments')`)
        // 条件重建（任一命中只重建一次）：旧库 user_id NOT NULL / 无 nickname /
        // 无 parent_id 列 / parent_id 无 SET NULL 自引用外键。已达标则零动作，幂等。
        if (cols.get('user_id')?.nn === 1 || !cols.has('nickname') || !cols.has('parent_id') || !hasParentForeignKey(fkRows)) {
            console.log("Rebuilding comments (nullable user_id + nickname + parent_id FK ON DELETE SET NULL)")
            await rebuildComments(typ, db, cols)
        }
        const cols2 = await columns(typ, db, 'comments')
        if (!cols2.has('status')) {
            console.log("Adding status column to comments (AI phase-0 reserve)")
            await exec(typ, db, `ALTER TABLE comments ADD COLUMN status TEXT DEFAULT 'published' NOT NULL`)
        }
        if (!cols2.has('source')) {
            console.log("Adding source column to comments (AI phase-0 reserve)")
            await exec(typ, db, `ALTER TABLE comments ADD COLUMN source TEXT DEFAULT 'user' NOT NULL`)
        }
    }

    // AI 助手 A期会话表（0013 同批，幂等建表）
    await exec(typ, db, `CREATE TABLE IF NOT EXISTS ai_conversations (id integer PRIMARY KEY NOT NULL, title text DEFAULT '' NOT NULL, created_at integer DEFAULT (unixepoch()) NOT NULL, updated_at integer DEFAULT (unixepoch()) NOT NULL)`)
    await exec(typ, db, `CREATE TABLE IF NOT EXISTS ai_messages (id integer PRIMARY KEY NOT NULL, conversation_id integer NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE, role text NOT NULL, content text NOT NULL, tool_calls text, created_at integer DEFAULT (unixepoch()) NOT NULL)`)
    await exec(typ, db, `CREATE INDEX IF NOT EXISTS idx_ai_messages_conversation ON ai_messages(conversation_id, id)`)

    // AI 助手 B期待确认卡（0014 同批，幂等建表；payload/snapshot/result 为 JSON）
    await exec(typ, db, `CREATE TABLE IF NOT EXISTS ai_pending_actions (id integer PRIMARY KEY NOT NULL, conversation_id integer REFERENCES ai_conversations(id) ON DELETE SET NULL, kind text NOT NULL, title text DEFAULT '' NOT NULL, summary text DEFAULT '' NOT NULL, danger text DEFAULT 'normal' NOT NULL, status text DEFAULT 'pending' NOT NULL, payload text NOT NULL, snapshot text, result text, error text, created_at integer DEFAULT (unixepoch()) NOT NULL, expires_at integer NOT NULL, updated_at integer DEFAULT (unixepoch()) NOT NULL, executed_at integer)`)
    await exec(typ, db, `CREATE INDEX IF NOT EXISTS idx_ai_pending_actions_status ON ai_pending_actions(status, id)`)
    await exec(typ, db, `CREATE INDEX IF NOT EXISTS idx_ai_pending_actions_conversation ON ai_pending_actions(conversation_id, id)`)

    // visits 汇总层 + alias 唯一约束（结构批）
    await ensureVisitSummaryAndAlias(typ, db)

    // 最后补索引：comments 可能刚重建（索引随旧表删除），此处统一收敛
    await ensureIndexes(typ, db)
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
