import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { extractFileReferences, filterFileReferences } from "../server/src/utils/file-references";
import { normalizePath } from "../server/src/utils/s3";
import { syncFeedFileReferences } from "../server/src/services/feed";
import { validateCommentParent, type CommentParentRow } from "../server/src/utils/comment-parent";
import {
  COMMENTS_CYCLE_SQL,
  COMMENTS_INDEX_SQL,
  COMMENTS_NEW_DDL,
  COMMENTS_ORPHAN_SQL,
  COMMENTS_RESTORE_PARENT_SQL,
  commentsCopySql,
  hasParentForeignKey,
} from "../scripts/fix-top-field";

describe("extractFileReferences 引用提取", () => {
  test("Markdown 图片/链接/标题语法/尖括号", () => {
    const md = [
      "![图](/images/a.png)",
      "[附件](/files/b.pdf)",
      '![图2](/images/c.png "标题")',
      "![图3](</images/d e.png>)",
    ].join("\n");
    expect(extractFileReferences(md)).toEqual([
      "/images/a.png",
      "/images/c.png",
      "/images/d e.png",
      "/files/b.pdf",
    ]);
  });

  test("HTML img/source/video poster/audio source（写作页模板形态）", () => {
    const html = [
      '<img src="/images/e.jpg" alt="x">',
      "<img alt='y' src='/images/f.jpg'>",
      '<video controls>\n  <source src="/videos/v.mp4" type="video/mp4">\n</video>',
      '<audio controls><source src="/audio/a.mp3" type="audio/mp3"></audio>',
      '<video src="/videos/w.mp4" poster="/images/poster.jpg" controls></video>',
    ].join("\n");
    expect(extractFileReferences(html)).toEqual([
      "/images/e.jpg",
      "/images/f.jpg",
      "/videos/v.mp4",
      "/audio/a.mp3",
      "/videos/w.mp4",
      "/images/poster.jpg",
    ]);
  });

  test("srcset 多候选，data-src 不误记，srcset 含 data: 整段跳过", () => {
    const html = [
      '<img src="/i/main.jpg" srcset="/i/small.jpg 480w, /i/big.jpg 1024w">',
      '<img data-src="/i/lazy.jpg" src="/i/real.jpg">',
      '<img srcset="data:image/png;base64,iVBORw0KGgo= 1x, /i/other.jpg 2x">',
    ].join("\n");
    const refs = extractFileReferences(html);
    expect(refs).toContain("/i/main.jpg");
    expect(refs).toContain("/i/small.jpg");
    expect(refs).toContain("/i/big.jpg");
    expect(refs).toContain("/i/real.jpg");
    expect(refs).not.toContain("/i/lazy.jpg");
    expect(refs).not.toContain("/i/other.jpg");
  });

  test("参考链接定义，脚注不误记；空内容零引用", () => {
    const md = "正文 [图][img1]\n\n[img1]: /images/ref.png\n[^1]: 脚注文字\n";
    expect(extractFileReferences(md)).toEqual(["/images/ref.png"]);
    expect(extractFileReferences("")).toEqual([]);
    expect(extractFileReferences("纯文字，没有任何引用。")).toEqual([]);
  });
});

describe("filterFileReferences 过滤与去重", () => {
  test("剔除 data:/锚点/mailto/缩略图，标准化后去重保序", () => {
    const refs = [
      "data:image/png;base64,AAAA",
      "#section",
      "mailto:a@example.com",
      "/images/thumb_abc.jpg",
      "https://blog.115694.xyz/images/a.png",
      "/images/a.png",
      "/images/b.png",
    ];
    expect(filterFileReferences(refs, normalizePath)).toEqual(["/images/a.png", "/images/b.png"]);
  });

  test("只有非文件引用时结果为空（触发零引用清关联）", () => {
    expect(filterFileReferences(["data:image/png;base64,AAAA", "#x"], normalizePath)).toEqual([]);
    expect(filterFileReferences([], normalizePath)).toEqual([]);
  });
});

describe("syncFeedFileReferences 零引用清关联", () => {
  function mockDb(existingFiles: { id: number; path: string }[] = []) {
    const calls: string[] = [];
    const db: any = {
      select: () => ({
        from: () => ({ where: async () => existingFiles }),
      }),
      delete: () => ({
        where: async () => {
          calls.push("delete-feed-files");
        },
      }),
      update: () => ({ set: () => ({ where: async () => calls.push("update-file") }) }),
      insert: () => ({
        values: async (v: any) => {
          calls.push(`insert-feed-file:${v.feedId}:${v.fileId}`);
        },
      }),
    };
    return { db, calls };
  }

  test("文章删光引用：清旧 feed_files 关联后返回", async () => {
    const { db, calls } = mockDb();
    await syncFeedFileReferences(db, 7, "改完只剩纯文字了。", 1);
    expect(calls).toEqual(["delete-feed-files"]);
  });

  test("正文清空为空串同样清关联", async () => {
    const { db, calls } = mockDb();
    await syncFeedFileReferences(db, 7, "", 1);
    expect(calls).toEqual(["delete-feed-files"]);
  });

  test("<source> 视频引用能建关联（此前漏记）", async () => {
    const { db, calls } = mockDb([{ id: 42, path: "/videos/v.mp4" }]);
    await syncFeedFileReferences(db, 7, '<video controls><source src="/videos/v.mp4"></video>', 1);
    expect(calls).toContain("delete-feed-files");
    expect(calls).toContain("insert-feed-file:7:42");
  });
});

describe("validateCommentParent 父评论校验", () => {
  const rows = new Map<number, CommentParentRow>([
    [1, { id: 1, feedId: 10, parentId: null }],
    [2, { id: 2, feedId: 10, parentId: 1 }],
    [3, { id: 3, feedId: 20, parentId: null }],
    [4, { id: 4, feedId: 10, parentId: 5 }],
    [5, { id: 5, feedId: 10, parentId: 4 }],
    [6, { id: 6, feedId: 10, parentId: 999 }],
    [7, { id: 7, feedId: 10, parentId: 3 }],
    [8, { id: 8, feedId: 10, parentId: 8 }],
  ]);
  const lookup = async (id: number) => rows.get(id) ?? null;

  test("同文章正常父链放行", async () => {
    expect(await validateCommentParent(2, 10, lookup)).toEqual({ ok: true });
    expect(await validateCommentParent(1, 10, lookup)).toEqual({ ok: true });
  });

  test("父不存在 / 跨文章拒绝", async () => {
    expect(await validateCommentParent(999, 10, lookup)).toEqual({ ok: false, reason: "parent_not_found" });
    expect(await validateCommentParent(3, 10, lookup)).toEqual({ ok: false, reason: "parent_cross_feed" });
  });

  test("挂到存量环（含自环）拒绝", async () => {
    expect(await validateCommentParent(4, 10, lookup)).toEqual({ ok: false, reason: "parent_cycle" });
    expect(await validateCommentParent(8, 10, lookup)).toEqual({ ok: false, reason: "parent_cycle" });
  });

  test("祖先缺失/跨文章视为根边界放行（父本身可见）", async () => {
    expect(await validateCommentParent(6, 10, lookup)).toEqual({ ok: true });
    expect(await validateCommentParent(7, 10, lookup)).toEqual({ ok: true });
  });
});

describe("comments parent_id 外键迁移 SQL（内存 SQLite 实跑）", () => {
  function seedOldDb() {
    const db = new Database(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    db.exec(`CREATE TABLE feeds (id integer PRIMARY KEY);
             CREATE TABLE users (id integer PRIMARY KEY);
             INSERT INTO feeds VALUES (1), (2);
             INSERT INTO users VALUES (1);
             CREATE TABLE comments (id integer PRIMARY KEY, feed_id integer NOT NULL, user_id integer, nickname text, parent_id integer, content text NOT NULL, created_at integer DEFAULT 0 NOT NULL, updated_at integer DEFAULT 0 NOT NULL);
             INSERT INTO comments (id, feed_id, parent_id, content) VALUES
               (1, 1, NULL, 'root'), (2, 1, 1, 'child'), (3, 1, 999, 'orphan'),
               (4, 1, 5, 'cross-feed'), (5, 2, NULL, 'other-feed'),
               (6, 1, 7, 'cycle-a'), (7, 1, 6, 'cycle-b'), (8, 1, 2, 'grandchild');`);
    return db;
  }

  function rebuild(db: Database, hasNickname = true, hasParent = true) {
    db.exec("DROP TABLE IF EXISTS comments_new");
    db.exec(COMMENTS_NEW_DDL);
    db.exec(commentsCopySql(hasNickname));
    if (hasParent) db.exec(COMMENTS_RESTORE_PARENT_SQL);
    db.exec("DROP TABLE comments");
    db.exec("ALTER TABLE comments_new RENAME TO comments");
    for (const sql of COMMENTS_INDEX_SQL) db.exec(sql);
  }

  test("孤儿/跨文章置空不删评论，合法父链与环保留，FK 生效", () => {
    const db = seedOldDb();
    const orphans = db.query(COMMENTS_ORPHAN_SQL).all() as any[];
    expect(orphans.map((r) => r.id)).toEqual([3, 4]);
    const cycles = db.query(COMMENTS_CYCLE_SQL).all() as any[];
    expect(cycles.map((r) => r.id)).toEqual([6, 7]);

    rebuild(db);
    const rows = db.query("SELECT id, parent_id FROM comments ORDER BY id").all() as any[];
    expect(rows).toEqual([
      { id: 1, parent_id: null },
      { id: 2, parent_id: 1 },
      { id: 3, parent_id: null },
      { id: 4, parent_id: null },
      { id: 5, parent_id: null },
      { id: 6, parent_id: 7 },
      { id: 7, parent_id: 6 },
      { id: 8, parent_id: 2 },
    ]);
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);

    // 孤儿插入被外键拒绝
    expect(() =>
      db.exec("INSERT INTO comments (id, feed_id, parent_id, content) VALUES (9, 1, 999, 'x')"),
    ).toThrow();
    // 删父评论子回复置空提升为根，不级联删除
    db.exec("DELETE FROM comments WHERE id = 1");
    expect(db.query("SELECT parent_id FROM comments WHERE id = 2").all()).toEqual([{ parent_id: null }]);

    // 幂等判定：重建后外键达标，ensureSchema 不再重建
    const fkRows = db
      .query(`SELECT "table" AS tbl, "from" AS frm, "to" AS dst, on_delete AS od FROM pragma_foreign_key_list('comments')`)
      .all() as any[];
    expect(hasParentForeignKey(fkRows)).toBe(true);
  });

  test("hasParentForeignKey 判定", () => {
    expect(hasParentForeignKey([])).toBe(false);
    expect(hasParentForeignKey([{ tbl: "comments", frm: "parent_id", dst: "id", od: "CASCADE" }])).toBe(false);
    expect(hasParentForeignKey([{ tbl: "comments", frm: "parent_id", dst: "id", od: "SET NULL" }])).toBe(true);
  });
});
