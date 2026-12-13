// 本地假数据种子：只写本地 D1（--local），幂等可重跑，不含任何生产数据。
// 用法：bun run db:migrate && bun run db:seed:local
import { $ } from "bun";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

const DB_NAME = process.env.DB_NAME || "rin";

const sql = `
INSERT OR IGNORE INTO users (id, username, openid, avatar, permission)
VALUES (1, 'LocalAdmin', 'local-admin', '', 1);
INSERT OR IGNORE INTO hashtags (id, name, description) VALUES
  (1, '本地开发', '本地种子标签'),
  (2, '示例', '');
INSERT OR IGNORE INTO feeds (id, alias, title, content, summary, listed, draft, top, uid) VALUES
  (1, 'hello-local', '本地开发示例文章', '# 你好，本地环境\n\n这篇是 seed 脚本插入的假数据，用于本地验证列表/详情/评论。', '本地种子文章摘要', 1, 0, 1, 1),
  (2, 'markdown-demo', 'Markdown 渲染示例', '## 代码\n\n\`\`\`ts\nconsole.log("hello")\n\`\`\`\n\n- 列表项\n- **加粗**', 'Markdown 示例摘要', 1, 0, 0, 1),
  (3, 'draft-demo', '草稿示例（访客不可见）', '草稿内容，验证可见性。', '', 1, 1, 0, 1);
INSERT OR IGNORE INTO feed_hashtags (feed_id, hashtag_id) VALUES (1, 1), (2, 2);
INSERT OR IGNORE INTO comments (id, feed_id, user_id, nickname, content) VALUES
  (1, 1, NULL, '本地访客', '本地种子评论'),
  (2, 1, 1, NULL, '管理员回复示例');
`;

const tmp = path.join(os.tmpdir(), `rin-seed-local-${Date.now()}.sql`);
fs.writeFileSync(tmp, sql);
try {
  await $`wrangler d1 execute ${DB_NAME} --local --file ${tmp}`;
  console.log("Seed done (local D1 only): admin id=1, feeds 1-3, comments 1-2");
  console.log("本地管理员登录：用 .dev.vars 的 JWT_SECRET 自签 token（见 LOCAL_DEV.md），或自建 GitHub OAuth App。");
} finally {
  fs.unlinkSync(tmp);
}
