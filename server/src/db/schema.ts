import { relations, sql } from "drizzle-orm";
import { integer, sqliteTable, text, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";

const created_at = integer("created_at", { mode: 'timestamp' }).default(sql`(unixepoch())`).notNull();
const updated_at = integer("updated_at", { mode: 'timestamp' }).default(sql`(unixepoch())`).notNull();

export const feeds = sqliteTable("feeds", {
    id: integer("id").primaryKey(),
    alias: text("alias"),
    title: text("title"),
    summary: text("summary").default("").notNull(),
    // AI 摘要（第0+1期）：来源 manual/ai/excerpt，人工摘要永不被 AI 覆盖；
    // content_hash 判正文是否变化需重生成；ai_summary_status: idle/queued/done/failed
    summarySource: text("summary_source").default("excerpt").notNull(),
    contentHash: text("content_hash"),
    aiSummaryStatus: text("ai_summary_status").default("idle").notNull(),
    // 预计算封面图 URL：写入时由 extractImage 算好；''=已计算无图，NULL=存量待回填
    cover: text("cover"),
    // AI 生图（第3期）：封面来源 excerpt/ai/manual，ai/manual 封面保存文章时不被正文首图覆盖
    coverSource: text("cover_source").default("excerpt").notNull(),
    content: text("content").notNull(),
    listed: integer("listed").default(1).notNull(),
    draft: integer("draft").default(1).notNull(),
    top: integer("top").default(0).notNull(),
    uid: integer("uid").references(() => users.id).notNull(),
    createdAt: created_at,
    updatedAt: updated_at,
});

export const visits = sqliteTable("visits", {
    id: integer("id").primaryKey(),
    feedId: integer("feed_id").references(() => feeds.id, { onDelete: 'cascade' }).notNull(),
    ip: text("ip").notNull(),
    createdAt: created_at,
});

// visits 汇总层（结构批 2026-12-18，迁移 0015 + ensureSchema）：
// 读路径只读汇总，原始 visits 保留可重建。feeds.alias 的部分唯一索引
// idx_feeds_alias_unique 同批由迁移建（drizzle schema 不表达部分索引，
// 勿用 drizzle-kit generate 以此为准绳，见审查报告 schema/sql 不一致项）。
export const feedVisitStats = sqliteTable("feed_visit_stats", {
    feedId: integer("feed_id").primaryKey().references(() => feeds.id, { onDelete: 'cascade' }),
    pv: integer("pv").default(0).notNull(),
    uv: integer("uv").default(0).notNull(),
    updatedAt: updated_at,
});
export const feedVisitVisitors = sqliteTable("feed_visit_visitors", {
    feedId: integer("feed_id").references(() => feeds.id, { onDelete: 'cascade' }).notNull(),
    ip: text("ip").notNull(),
});
export const siteVisitStats = sqliteTable("site_visit_stats", {
    id: integer("id").primaryKey(),
    totalPv: integer("total_pv").default(0).notNull(),
    totalUv: integer("total_uv").default(0).notNull(),
    firstVisitAt: integer("first_visit_at"),
    todayDate: text("today_date").default("").notNull(), // UTC+8 YYYY-MM-DD
    todayPv: integer("today_pv").default(0).notNull(),
    todayUv: integer("today_uv").default(0).notNull(),
});
export const siteVisitVisitors = sqliteTable("site_visit_visitors", {
    ip: text("ip").primaryKey(),
});
export const siteTodayVisitors = sqliteTable("site_today_visitors", {
    day: text("day").notNull(),
    ip: text("ip").notNull(),
});

export const info = sqliteTable("info", {
    key: text("key").notNull().unique(),
    value: text("value").notNull(),
});

export const friends = sqliteTable("friends", {
    id: integer("id").primaryKey(),
    name: text("name").notNull(),
    desc: text("desc"),
    avatar: text("avatar").notNull(),
    url: text("url").notNull(),
    uid: integer("uid").references(() => users.id, { onDelete: 'cascade' }).notNull(),
    accepted: integer("accepted").default(0).notNull(),
    health: text("health").default("").notNull(),
    // 管理员手动排序：越小越靠前，前台按 sort,id 展示（不再随机打乱）
    sort: integer("sort").default(0).notNull(),
    createdAt: created_at,
    updatedAt: updated_at,
});

export const users = sqliteTable("users", {
    id: integer("id").primaryKey(),
    username: text("username").notNull(),
    openid: text("openid").notNull(),
    avatar: text("avatar"),
    permission: integer("permission").default(0),
    createdAt: created_at,
    updatedAt: updated_at,
});

export const comments = sqliteTable("comments", {
    id: integer("id").primaryKey(),
    feedId: integer("feed_id").references(() => feeds.id, { onDelete: 'cascade' }).notNull(),
    userId: integer("user_id").references(() => users.id, { onDelete: 'cascade' }),
    // 自引用外键：删父评论时子回复置空提升为根（与列表构建的孤儿提升语义一致，
    // 不级联删回复）；存量库由迁移脚本 ensureSchema 条件重建补齐
    parentId: integer("parent_id").references((): AnySQLiteColumn => comments.id, { onDelete: 'set null' }),
    nickname: text("nickname"),
    // 第0期预留（评论 AI 第4期用）：status=published/pending，source=user/ai
    status: text("status").default("published").notNull(),
    source: text("source").default("user").notNull(),
    content: text("content").notNull(),
    createdAt: created_at,
    updatedAt: updated_at,
});

export const hashtags = sqliteTable("hashtags", {
    id: integer("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description"),
    createdAt: created_at,
    updatedAt: updated_at,
});

export const feedHashtags = sqliteTable("feed_hashtags", {
    feedId: integer("feed_id").references(() => feeds.id, { onDelete: 'cascade' }).notNull(),
    hashtagId: integer("hashtag_id").references(() => hashtags.id, { onDelete: 'cascade' }).notNull(),
    createdAt: created_at,
    updatedAt: updated_at,
});

// 文件表
export const files = sqliteTable("files", {
    id: integer("id").primaryKey(),
    path: text("path").notNull().unique(),
    name: text("name").notNull(),
    size: integer("size").notNull(),
    mimeType: text("mime_type").notNull(),
    userId: integer("user_id").references(() => users.id, { onDelete: 'cascade' }).notNull(),
    thumbnailHash: text("thumbnail_hash"),
    // 图片原始宽高（上传时客户端量测落库）：卡片/首图/正文图预留比例防 CLS，
    // 非图片或存量文件为 NULL，前端无 dims 时走原定高容器
    width: integer("width"),
    height: integer("height"),
    accessLevel: text("access_level").default("public").notNull(),
    isFolder: integer("is_folder").default(0).notNull(),
    parentPath: text("parent_path"),
    hash: text("hash").notNull(),
    createdAt: created_at,
    modifiedAt: integer("modified_at", { mode: 'timestamp' }).default(sql`(unixepoch())`).notNull(),
});

// 文件与文章关联表
export const feedFiles = sqliteTable("feed_files", {
    feedId: integer("feed_id").references(() => feeds.id, { onDelete: 'cascade' }).notNull(),
    fileId: integer("file_id").references(() => files.id, { onDelete: 'cascade' }).notNull(),
    relationType: text("relation_type").default("embed").notNull(),
    displayOrder: integer("display_order").default(0).notNull(),
    createdAt: created_at,
});

export const feedsRelations = relations(feeds, ({ many, one }) => ({
    hashtags: many(feedHashtags),
    user: one(users, {
        fields: [feeds.uid],
        references: [users.id],
    }),
    comments: many(comments),
    files: many(feedFiles)
}));

export const commentsRelations = relations(comments, ({ one, many }) => ({
    feed: one(feeds, {
        fields: [comments.feedId],
        references: [feeds.id],
    }),
    user: one(users, {
        fields: [comments.userId],
        references: [users.id],
    }),
    parent: one(comments, {
        fields: [comments.parentId],
        references: [comments.id],
        relationName: "CommentReplies"
    }),
    replies: many(comments, {
        relationName: "CommentReplies"
    }),
}));

export const hashtagsRelations = relations(hashtags, ({ many }) => ({
    feeds: many(feedHashtags),
}));

export const feedHashtagsRelations = relations(feedHashtags, ({ one }) => ({
    feed: one(feeds, {
        fields: [feedHashtags.feedId],
        references: [feeds.id],
    }),
    hashtag: one(hashtags, {
        fields: [feedHashtags.hashtagId],
        references: [hashtags.id],
    }),
}));

// 文件关系定义
export const filesRelations = relations(files, ({ one, many }) => ({
    user: one(users, {
        fields: [files.userId],
        references: [users.id],
    }),
    feeds: many(feedFiles),
}));

// 文件-文章关系定义
export const feedFilesRelations = relations(feedFiles, ({ one }) => ({
    feed: one(feeds, {
        fields: [feedFiles.feedId],
        references: [feeds.id],
    }),
    file: one(files, {
        fields: [feedFiles.fileId],
        references: [files.id],
    }),
}));
// AI 用量记录（限流/日预算/设置页用量展示）
export const aiUsage = sqliteTable("ai_usage", {
    id: integer("id").primaryKey(),
    feature: text("feature").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    status: text("status").notNull(),
    neuronsEst: integer("neurons_est").default(0).notNull(),
    durationMs: integer("duration_ms").default(0).notNull(),
    error: text("error"),
    feedId: integer("feed_id"),
    createdAt: created_at,
});

// AI 助手会话（A期只读）：只存管理员对话，可续聊/一键删除；
// 内容含文章节选属私密数据，不进公开缓存。tool_calls 存 JSON 审计轨迹。
export const aiConversations = sqliteTable("ai_conversations", {
    id: integer("id").primaryKey(),
    title: text("title").default("").notNull(),
    createdAt: created_at,
    updatedAt: updated_at,
});
export const aiMessages = sqliteTable("ai_messages", {
    id: integer("id").primaryKey(),
    conversationId: integer("conversation_id")
        .references(() => aiConversations.id, { onDelete: 'cascade' }).notNull(),
    role: text("role").notNull(), // user/assistant
    content: text("content").notNull(),
    toolCalls: text("tool_calls"), // JSON [{name,args,summary}]
    createdAt: created_at,
});

// AI 助手 B期待确认卡：propose_* 只落卡不执行，管理员 confirm 才写库。
// payload/snapshot/result 均 JSON 文本；snapshot 供 stale 复核与 undo 恢复，
// 不对前端暴露。status: pending/executing/executed/rejected/expired/failed/
// undoing/undone；danger: normal/high；expiresAt=创建+24h。
export const aiPendingActions = sqliteTable("ai_pending_actions", {
    id: integer("id").primaryKey(),
    conversationId: integer("conversation_id")
        .references(() => aiConversations.id, { onDelete: 'set null' }),
    kind: text("kind").notNull(),
    title: text("title").default("").notNull(),
    summary: text("summary").default("").notNull(),
    danger: text("danger").default("normal").notNull(),
    status: text("status").default("pending").notNull(),
    payload: text("payload").notNull(),
    snapshot: text("snapshot"),
    result: text("result"),
    error: text("error"),
    createdAt: created_at,
    expiresAt: integer("expires_at", { mode: 'timestamp' }).notNull(),
    updatedAt: updated_at,
    executedAt: integer("executed_at", { mode: 'timestamp' }),
});
