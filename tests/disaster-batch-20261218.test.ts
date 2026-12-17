// 防灾批（2026-12-18 全系统深度审查建议顺序 1）：
// 1 配置 load 失败拒绝 save 防整包清空；2 评论 markdown schema 收紧；
// 3 评论 IP+feed 限流 + 匿名不自动 AI；4 migrator.ts 地雷拆除。
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import Container from "typedi";
import rehypeSanitize from "rehype-sanitize";
import { CacheImpl, ConfigLoadError } from "../server/src/utils/cache";
import {
  CommentRateLimiter,
  commentClientIp,
  COMMENT_FEED_LIMIT,
  COMMENT_IP_LIMIT,
} from "../server/src/utils/comment-rate-limit";
import {
  articleSanitizeSchema,
  commentSanitizeSchema,
} from "../client/src/utils/markdown-sanitize";

// ---- 1. 配置防清空：假 DB 注入 typedi ----
function fakeDb(opts: { row?: { value: string } | null; failLoad?: boolean }) {
  const writes: string[] = [];
  return {
    writes,
    run: async () => ({}),
    query: {
      info: {
        findFirst: async () => {
          if (opts.failLoad) throw new Error("D1 transient error");
          return opts.row ?? null;
        },
      },
    },
    insert: () => ({
      values: ({ value }: { value: string }) => ({
        onConflictDoUpdate: async () => {
          writes.push(value);
        },
      }),
    }),
  };
}

function makeConfig(db: ReturnType<typeof fakeDb>) {
  Container.set("db", db as any);
  Container.set("env", {} as any);
  return new CacheImpl("server.config");
}

describe("配置 load 失败拒绝 save（防整包清空）", () => {
  test("load 成功：set+save 合并写入，不丢既有键", async () => {
    const db = fakeDb({
      row: { value: JSON.stringify({ "site.name": "旧站名", keep: 1 }) },
    });
    const config = makeConfig(db);
    await config.set("site.name", "新站名", false);
    await config.save();
    expect(db.writes.length).toBe(1);
    expect(JSON.parse(db.writes[0])).toEqual({
      "site.name": "新站名",
      keep: 1,
    });
  });

  test("load 失败（D1 瞬时错误）：set/save 抛 ConfigLoadError 且零写入，读不抛", async () => {
    const db = fakeDb({ failLoad: true });
    const config = makeConfig(db);
    expect(await config.getOrDefault("site.name", "默认值")).toBe("默认值");
    expect(config.loadFailed).toBe(true);
    await expect(config.set("site.name", "x", false)).rejects.toBeInstanceOf(
      ConfigLoadError,
    );
    await expect(config.save()).rejects.toBeInstanceOf(ConfigLoadError);
    await expect(config.delete("site.name")).rejects.toBeInstanceOf(
      ConfigLoadError,
    );
    await expect(config.clear()).rejects.toBeInstanceOf(ConfigLoadError);
    expect(db.writes.length).toBe(0);
  });

  test("整包 JSON 损坏/非对象：同样拒绝 save，不把坏行洗成空配置", async () => {
    for (const value of ["{broken json", "[]", '"just a string"', "42"]) {
      const db = fakeDb({ row: { value } });
      const config = makeConfig(db);
      await expect(config.save()).rejects.toBeInstanceOf(ConfigLoadError);
      expect(db.writes.length).toBe(0);
    }
  });

  test("无行（首次运行）：空配置合法，save 放行", async () => {
    const db = fakeDb({ row: null });
    const config = makeConfig(db);
    await config.set("site.name", "首站", false);
    await config.save();
    expect(JSON.parse(db.writes[0])).toEqual({ "site.name": "首站" });
  });

  test("从未加载直接 save：先 load 再写既有整包，不写空副本", async () => {
    const db = fakeDb({ row: { value: JSON.stringify({ keep: 1 }) } });
    const config = makeConfig(db);
    await config.save();
    expect(JSON.parse(db.writes[0])).toEqual({ keep: 1 });
  });

  test("load 失败后恢复：重试间隔过后 load 成功，写入解除", async () => {
    const db = fakeDb({ failLoad: true });
    const config = makeConfig(db);
    await expect(config.set("a", 1, false)).rejects.toBeInstanceOf(
      ConfigLoadError,
    );
    // D1 恢复 + 越过 5s 重试间隔
    (db.query.info as any).findFirst = async () => ({
      value: JSON.stringify({ keep: 1 }),
    });
    (config as any).lastLoadTime = Date.now() - 6000;
    await config.set("a", 1, false);
    await config.save();
    expect(JSON.parse(db.writes[0])).toEqual({ keep: 1, a: 1 });
  });
});

// ---- 2. 评论 schema 收紧 ----
function hastTree() {
  return {
    type: "root",
    children: [
      {
        type: "element",
        tagName: "a",
        properties: {
          href: "https://evil.example",
          className: ["fixed", "inset-0", "opacity-0"],
        },
        children: [{ type: "text", value: "点我" }],
      },
      {
        type: "element",
        tagName: "div",
        properties: { className: ["fixed", "inset-0"] },
        children: [{ type: "text", value: "x" }],
      },
      {
        type: "element",
        tagName: "iframe",
        properties: { src: "https://www.youtube.com/embed/x" },
        children: [],
      },
      {
        type: "element",
        tagName: "video",
        properties: { src: "https://evil.example/v.mp4", controls: true },
        children: [],
      },
      {
        type: "element",
        tagName: "code",
        properties: { className: ["language-js"] },
        children: [{ type: "text", value: "1+1" }],
      },
    ],
  } as any;
}

describe("评论 markdown schema 收紧", () => {
  test("评论档：className 全剥（防全屏透明链接）、iframe/video 不放行、链接本身保留", () => {
    const out = JSON.stringify(
      rehypeSanitize(commentSanitizeSchema)(hastTree()),
    );
    expect(out).not.toContain("className");
    expect(out).not.toContain("fixed");
    expect(out).not.toContain("iframe");
    expect(out).not.toContain("video");
    expect(out).toContain("https://evil.example"); // 普通链接仍可点，只是不能全屏劫持
    expect(out).toContain("点我");
  });

  test("文章档不受影响：className/iframe/video 保留（作者内容）", () => {
    const out = JSON.stringify(
      rehypeSanitize(articleSanitizeSchema)(hastTree()),
    );
    expect(out).toContain("fixed");
    expect(out).toContain("iframe");
    expect(out).toContain("video");
  });

  test("评论渲染处传 variant=comment，Markdown 按档选 schema", () => {
    const feed = readFileSync(
      new URL("../client/src/page/feed.tsx", import.meta.url),
      "utf8",
    );
    const md = readFileSync(
      new URL("../client/src/components/markdown.tsx", import.meta.url),
      "utf8",
    );
    expect(feed).toContain('variant="comment"');
    expect(md).toContain(
      "isComment ? commentSanitizeSchema : articleSanitizeSchema",
    );
  });
});

// ---- 3. 评论限流 + 匿名不自动 AI ----
describe("评论 IP+feed 限流", () => {
  test("同 IP 同文章超限 429 判定，换文章/换 IP 不受 feed 桶影响", () => {
    const limiter = new CommentRateLimiter();
    const now = 1_000_000;
    for (let i = 0; i < COMMENT_FEED_LIMIT; i++) {
      expect(limiter.check("1.2.3.4", 7, now + i).allowed).toBe(true);
    }
    const blocked = limiter.check("1.2.3.4", 7, now + 100);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);
    expect(limiter.check("1.2.3.4", 8, now + 100).allowed).toBe(true); // 换文章
    expect(limiter.check("5.6.7.8", 7, now + 100).allowed).toBe(true); // 换 IP
  });

  test("同 IP 全站上限防轮换文章刷；窗口滑过后恢复；被限尝试不延长封禁", () => {
    const limiter = new CommentRateLimiter();
    const now = 2_000_000;
    for (let i = 0; i < COMMENT_IP_LIMIT; i++) {
      expect(limiter.check("9.9.9.9", 100 + i, now + i).allowed).toBe(true);
    }
    expect(limiter.check("9.9.9.9", 999, now + 100).allowed).toBe(false);
    // 1 小时窗口滑过（以最早一次为准）后恢复
    expect(
      limiter.check("9.9.9.9", 999, now + 60 * 60 * 1000 + 1).allowed,
    ).toBe(true);
  });

  test("IP 只取 cf-connecting-ip，x-forwarded-for 不采信，无头归 unknown 桶", () => {
    expect(commentClientIp({ "cf-connecting-ip": "1.2.3.4" })).toBe("1.2.3.4");
    expect(commentClientIp({ "x-forwarded-for": "6.6.6.6" })).toBe("unknown");
    expect(commentClientIp({})).toBe("unknown");
  });

  test("服务端接线：429+Retry-After、管理员豁免、匿名不调自动 AI、自动路径见昵称跳过", () => {
    const comments = readFileSync(
      new URL("../server/src/services/comments.ts", import.meta.url),
      "utf8",
    );
    const ai = readFileSync(
      new URL("../server/src/services/ai.ts", import.meta.url),
      "utf8",
    );
    expect(comments).toContain(
      "commentRateLimiter.check(commentClientIp(headers), feedId)",
    );
    expect(comments).toContain("set.status = 429");
    expect(comments).toContain("Retry-After");
    // 自动 AI 只剩登录用户一处调用（匿名处已移除）
    expect(comments.match(/await maybeAutoCommentReply\(/g)?.length).toBe(1);
    expect(comments).toContain("匿名评论默认不自动触发 AI 生成");
    // 纵深：队列/同步自动路径见匿名昵称跳过，手动草稿不受限
    expect(ai).toContain("if (comment.nickname && !opts.manual)");
    expect(ai).toContain("匿名评论不自动生成 AI 回复");
  });
});

// ---- 4. migrator 地雷拆除 ----
describe("migrator.ts 地雷拆除", () => {
  test("脚本已删、cf-deploy 已删、workflow 只迁移、DEPLOY 注明禁用", () => {
    expect(existsSync(new URL("../scripts/migrator.ts", import.meta.url))).toBe(
      false,
    );
    const pkg = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    );
    expect(pkg.scripts["cf-deploy"]).toBeUndefined();
    expect(pkg.scripts["db:migrate:only"]).toContain("scripts/migrate.ts");
    const workflow = readFileSync(
      new URL("../.github/workflows/deploy.yaml", import.meta.url),
      "utf8",
    );
    expect(workflow).toContain("bun scripts/migrate.ts --remote");
    expect(workflow).not.toContain("bun scripts/migrator.ts");
    expect(workflow).not.toContain("S3_SECRET_ACCESS_KEY");
    expect(workflow).not.toContain("JWT_SECRET");
    expect(workflow).toContain("workflow_dispatch");
    const deploy = readFileSync(
      new URL("../docs/DEPLOY.md", import.meta.url),
      "utf8",
    );
    expect(deploy).toContain("禁用已删除的 `scripts/migrator.ts`");
    expect(deploy).toContain(
      "bun scripts/migrate.ts --remote --db rin --confirm",
    );
  });
});
