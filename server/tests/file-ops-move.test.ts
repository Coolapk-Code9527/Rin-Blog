// 移动/重命名审查修复单测：路径规范化、名称校验、R2 预检/复制/回滚/共享缩略图保留、
// substr 前缀条件大小写敏感（bun:sqlite 实测，与 D1/SQLite 同语义）。
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
    normalizeParentPath,
    normalizeRename,
    isSafePathSegment,
    isSafeFolderName,
    isSafeParentPath,
    thumbnailSharedBy,
    findExistingR2Targets,
    copyR2Object,
    copyR2Keys,
    deleteOldR2Keys,
    planFolderKeyMoves,
    type R2KeyMove,
} from "../src/utils/file-ops";

describe("normalizeParentPath 路径规范化", () => {
    test("补前导斜杠/折叠连续斜杠/去尾斜杠/trim", () => {
        expect(normalizeParentPath("a/b")).toBe("/a/b");
        expect(normalizeParentPath("//a//b/")).toBe("/a/b");
        expect(normalizeParentPath(" /a ")).toBe("/a");
        expect(normalizeParentPath("/")).toBe("/");
        expect(normalizeParentPath("//")).toBe("/");
        expect(normalizeParentPath("/a b/c")).toBe("/a b/c"); // 段内空格保留
        expect(normalizeParentPath("/ a / b ")).toBe("/a/b"); // 逐段 trim
    });
    test("空/纯空格拒绝（不当作根目录）", () => {
        expect(normalizeParentPath("")).toBeNull();
        expect(normalizeParentPath("   ")).toBeNull();
        expect(normalizeParentPath(null)).toBeNull();
        expect(normalizeParentPath(undefined)).toBeNull();
    });
});

describe("重命名与文件夹名校验", () => {
    test("trim 且拒纯空格", () => {
        expect(normalizeRename("  新名  ")).toBe("新名");
        expect(normalizeRename("   ")).toBeNull();
        expect(normalizeRename("")).toBeNull();
    });
    test("文件夹名拒 #?%（拒绝而非编码），文件显示名允许", () => {
        for (const bad of ["a#b", "a?b", "a%b", "a/b", "a\\b", "..", ".", ""]) {
            expect(isSafeFolderName(bad)).toBe(false);
        }
        expect(isSafeFolderName("我的 文件夹-1")).toBe(true);
        expect(isSafePathSegment("a#b?c%d")).toBe(true); // 文件名不进 URL
        expect(isSafePathSegment("a/b")).toBe(false);
    });
    test("父路径宽口径兼容存量特殊字符文件夹", () => {
        expect(isSafeParentPath("/a#b")).toBe(true);
        expect(isSafeParentPath("/a/../b")).toBe(false);
        expect(isSafeParentPath("/")).toBe(true);
    });
});

describe("substr 前缀条件大小写敏感（SQLite 实测）", () => {
    test("LIKE 会串入异大小写后代，substr 不会；emoji 文件夹 length() 按字符计", () => {
        const db = new Database(":memory:");
        db.run("create table files (path text)");
        const ins = db.prepare("insert into files values (?)");
        for (const p of ["/images/x", "/Images/y", "/images2/z", "/📁图/a", "/📁图2/b"]) ins.run(p);
        const likeRows = db.query("select path from files where path like '/Images/%'").all() as any[];
        expect(likeRows.map((r) => r.path)).toContain("/images/x"); // 旧 LIKE 的问题实证
        const q = (prefix: string) =>
            (db.query("select path from files where substr(path, 1, length(?1)) = ?1").all(prefix) as any[])
                .map((r) => r.path);
        expect(q("/images/")).toEqual(["/images/x"]);
        expect(q("/Images/")).toEqual(["/Images/y"]);
        expect(q("/📁图/")).toEqual(["/📁图/a"]);
        db.close();
    });
});

// ---- 假 S3 客户端：记录命令，按 key 集合模拟对象存在/缺失/故障 ----
function fakeS3(existing: Set<string>, opts: { failCopyFrom?: string; headErrorKeys?: Set<string> } = {}) {
    const calls: Array<{ cmd: string; input: any }> = [];
    const notFound = () => Object.assign(new Error("not found"), { name: "NoSuchKey", $metadata: { httpStatusCode: 404 } });
    return {
        calls,
        existing,
        async send(command: any) {
            const cmd = command.constructor.name;
            const input = command.input;
            calls.push({ cmd, input });
            if (cmd === "HeadObjectCommand") {
                if (opts.headErrorKeys?.has(input.Key)) throw new Error("head boom");
                if (!existing.has(input.Key)) throw notFound();
                return {};
            }
            if (cmd === "CopyObjectCommand") {
                const from = decodeURIComponent(input.CopySource.split("/").slice(1).join("/"));
                if (opts.failCopyFrom === from) throw new Error("copy boom");
                if (!existing.has(from)) throw notFound();
                existing.add(input.Key);
                return { CopyObjectResult: { ETag: '"x"' } };
            }
            if (cmd === "PutObjectCommand") { existing.add(input.Key); return {}; }
            if (cmd === "DeleteObjectCommand") { existing.delete(input.Key); return {}; }
            throw new Error(`unexpected command ${cmd}`);
        },
    };
}

describe("R2 目标预检 findExistingR2Targets", () => {
    test("任一目标已存在即列出（文件夹移动据此 409，不覆盖孤儿）", async () => {
        const s3 = fakeS3(new Set(["pics/.keep", "pics/aaa"]));
        expect(await findExistingR2Targets(s3, "b", ["pics/.keep", "pics/bbb", "pics/aaa", "pics/aaa"]))
            .toEqual(["pics/.keep", "pics/aaa"]);
        expect(await findExistingR2Targets(s3, "b", ["new/x"])).toEqual([]);
    });
    test("Head 故障抛错，不误判为不存在", async () => {
        const s3 = fakeS3(new Set(), { headErrorKeys: new Set(["x"]) });
        await expect(findExistingR2Targets(s3, "b", ["x"])).rejects.toThrow("head boom");
    });
});

describe("copyR2Object 走 CopyObjectCommand", () => {
    test("服务端复制、CopySource 按段编码、不发 Get/Put", async () => {
        const s3 = fakeS3(new Set(["我的 文件夹/a b"]));
        await copyR2Object(s3, "bucket", "我的 文件夹/a b", "新/a b");
        expect(s3.calls).toHaveLength(1);
        expect(s3.calls[0].cmd).toBe("CopyObjectCommand");
        expect(s3.calls[0].input.CopySource).toBe(
            `bucket/${encodeURIComponent("我的 文件夹")}/${encodeURIComponent("a b")}`);
        expect(s3.existing.has("新/a b")).toBe(true);
    });
    test("响应缺 CopyObjectResult 时 Head 确认，确认不到抛错", async () => {
        const noResult = {
            async send(command: any) {
                if (command.constructor.name === "HeadObjectCommand") {
                    throw Object.assign(new Error("nf"), { name: "NoSuchKey", $metadata: { httpStatusCode: 404 } });
                }
                return {}; // CopyObject 200 但无 CopyObjectResult（内嵌错误形态）
            },
        };
        await expect(copyR2Object(noResult, "b", "a", "c")).rejects.toThrow("复制结果无法确认");
    });
});

describe("copyR2Keys 回滚只删本次新建", () => {
    const moves: R2KeyMove[] = [
        { from: "old/.keep", to: "new/.keep", kind: "keep", optional: true },
        { from: "old/aaa", to: "new/aaa", kind: "file", optional: false },
        { from: "old/bbb", to: "new/bbb", kind: "file", optional: false },
    ];
    test("中途失败：已新建目标被删，源对象与无关对象不动", async () => {
        const s3 = fakeS3(new Set(["old/.keep", "old/aaa", "old/bbb", "other/keep-me"]),
            { failCopyFrom: "old/bbb" });
        await expect(copyR2Keys(s3, "b", moves)).rejects.toThrow("R2 复制失败");
        expect([...s3.existing].sort()).toEqual(["old/.keep", "old/aaa", "old/bbb", "other/keep-me"]);
    });
    test("成功返回 created 清单；.keep 缺失补建、缩略图缺失 warning", async () => {
        const s3 = fakeS3(new Set(["old/aaa"]));
        const { warnings, created } = await copyR2Keys(s3, "b", [
            { from: "old/.keep", to: "new/.keep", kind: "keep", optional: true },
            { from: "old/aaa", to: "new/aaa", kind: "file", optional: false },
            { from: "old/thumb_t", to: "new/thumb_t", kind: "thumbnail", optional: true },
        ]);
        expect(created).toEqual(["new/.keep", "new/aaa"]);
        expect(warnings).toEqual(["缩略图缺失，已跳过：old/thumb_t"]);
        expect(s3.existing.has("new/.keep")).toBe(true);
    });
});

describe("共享缩略图判定与保留", () => {
    const rows = [
        { id: 1, parentPath: "/images", thumbnailHash: "t1" },
        { id: 2, parentPath: "/images", thumbnailHash: "t1" }, // 与 1 共享
        { id: 3, parentPath: "/other", thumbnailHash: "t1" },  // 同 hash 不同目录，不共享
        { id: 4, parentPath: null, thumbnailHash: "t2" },
        { id: 5, parentPath: "/", thumbnailHash: "t2" },      // null 与 '/' 同为根目录，共享
    ];
    test("thumbnailSharedBy 精确比对 key 且排除移动集合", () => {
        expect(thumbnailSharedBy(rows, "images/thumb_t1", new Set([1])).map((r) => r.id)).toEqual([2]);
        expect(thumbnailSharedBy(rows, "images/thumb_t1", new Set([1, 2]))).toEqual([]);
        expect(thumbnailSharedBy(rows, "thumb_t2", new Set([4])).map((r) => r.id)).toEqual([5]);
    });
    test("deleteOldR2Keys 保留共享旧缩略图并 warning，其余正常删", async () => {
        const s3 = fakeS3(new Set(["images/aaa", "images/thumb_t1"]));
        const warnings = await deleteOldR2Keys(s3, "b", [
            { from: "images/aaa", to: "pics/aaa", kind: "file", optional: false },
            { from: "images/thumb_t1", to: "pics/thumb_t1", kind: "thumbnail", optional: true },
        ], new Set(["images/thumb_t1"]));
        expect(warnings).toEqual(["旧缩略图仍被其他文件共享，已保留：images/thumb_t1"]);
        expect(s3.existing.has("images/aaa")).toBe(false);
        expect(s3.existing.has("images/thumb_t1")).toBe(true);
    });
    test("同目录同 hash 子文件缩略图迁移计划只一份", () => {
        const moves = planFolderKeyMoves("/images", "/pics", [
            { id: 1, path: "/images/aaa", parentPath: "/images", isFolder: 0, thumbnailHash: "t1" },
            { id: 2, path: "/images/bbb", parentPath: "/images", isFolder: 0, thumbnailHash: "t1" },
        ]);
        expect(moves.filter((m) => m.kind === "thumbnail")).toHaveLength(1);
    });
});
