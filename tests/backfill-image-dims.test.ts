import { describe, expect, test } from "bun:test";
import { parseImageDims, fileUrl, parseArgs } from "../scripts/backfill-image-dims";
import { evaluateBuildEnv } from "../scripts/check-build-env";

const bytes = (...parts: (number[] | string)[]) =>
  new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)));
const u32be = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u16be = (n: number) => [(n >> 8) & 255, n & 255];
const u16le = (n: number) => [n & 255, (n >> 8) & 255];

describe("图片头解析：PNG/GIF", () => {
  test("PNG IHDR", () => {
    const png = bytes([0x89], "PNG", [0x0d, 0x0a, 0x1a, 0x0a], u32be(13), "IHDR", u32be(1920), u32be(1080), [8, 2, 0, 0, 0]);
    expect(parseImageDims(png)).toEqual({ width: 1920, height: 1080, format: "png" });
  });
  test("GIF89a / GIF87a", () => {
    expect(parseImageDims(bytes("GIF89a", u16le(320), u16le(240), [0, 0, 0]))).toEqual({ width: 320, height: 240, format: "gif" });
    expect(parseImageDims(bytes("GIF87a", u16le(1), u16le(1), [0, 0, 0]))).toEqual({ width: 1, height: 1, format: "gif" });
  });
});

describe("图片头解析：JPEG", () => {
  const segment = (marker: number, payload: number[]) => [0xff, marker, ...u16be(payload.length + 2), ...payload];
  const sof = (marker: number, w: number, h: number) => segment(marker, [8, ...u16be(h), ...u16be(w), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);

  test("APP0 后 SOF0", () => {
    const jpg = bytes([0xff, 0xd8], segment(0xe0, [..."JFIF\0"].map((c) => c.charCodeAt(0))), sof(0xc0, 800, 600));
    expect(parseImageDims(jpg)).toEqual({ width: 800, height: 600, format: "jpeg" });
  });
  test("EXIF APP1 + DHT(C4 不误认 SOF) 后 SOF2 渐进式", () => {
    const jpg = bytes(
      [0xff, 0xd8],
      segment(0xe1, new Array(200).fill(0)),
      segment(0xc4, [0, 1, 2, 3]),
      sof(0xc2, 4032, 3024),
    );
    expect(parseImageDims(jpg)).toEqual({ width: 4032, height: 3024, format: "jpeg" });
  });
  test("SOS 前无 SOF / 截断返回 null", () => {
    expect(parseImageDims(bytes([0xff, 0xd8], segment(0xe0, [1, 2]), [0xff, 0xda, 0, 8, 1, 1]))).toBeNull();
    expect(parseImageDims(bytes([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8]))).toBeNull();
  });
});

describe("图片头解析：WebP 三种块", () => {
  const riff = (chunk: string, payload: number[]) =>
    bytes("RIFF", u16le(payload.length + 12), [0, 0], "WEBP", chunk, u16le(payload.length), [0, 0], payload);

  test("VP8 有损（14 位宽高，缩放位清零）", () => {
    const payload = [0, 0, 0, 0x9d, 0x01, 0x2a, ...u16le(1280), ...u16le(720)];
    expect(parseImageDims(riff("VP8 ", payload))).toEqual({ width: 1280, height: 720, format: "webp" });
  });
  test("VP8L 无损（14+14 位打包宽-1/高-1）", () => {
    const bits = (640 - 1) | ((480 - 1) << 14);
    const payload = [0x2f, bits & 255, (bits >> 8) & 255, (bits >> 16) & 255, (bits >> 24) & 255, 0];
    expect(parseImageDims(riff("VP8L", payload))).toEqual({ width: 640, height: 480, format: "webp" });
  });
  test("VP8X 扩展（24 位画布宽-1/高-1）", () => {
    const le24 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255];
    const payload = [0x10, 0, 0, 0, ...le24(2560 - 1), ...le24(1440 - 1)];
    expect(parseImageDims(riff("VP8X", payload))).toEqual({ width: 2560, height: 1440, format: "webp" });
  });
});

describe("图片头解析：拒绝垃圾输入", () => {
  test("空/截断/非图片/零宽高", () => {
    expect(parseImageDims(new Uint8Array())).toBeNull();
    expect(parseImageDims(bytes("GIF89a", [0]))).toBeNull();
    expect(parseImageDims(bytes("not an image at all........"))).toBeNull();
    expect(parseImageDims(bytes("GIF89a", u16le(0), u16le(10), [0, 0, 0]))).toBeNull();
  });
});

describe("回填脚本参数闸门", () => {
  test("默认 dry-run 本地", () => {
    const opts = parseArgs([], {});
    expect(opts.apply).toBe(false);
    expect(opts.remote).toBe(false);
    expect(opts.db).toBe("rin");
  });
  test("--remote 缺 --confirm 或 --db 拒绝", () => {
    expect(() => parseArgs(["--remote"], {})).toThrow("--confirm");
    expect(() => parseArgs(["--remote", "--confirm"], {})).toThrow("--db");
    expect(() => parseArgs(["--remote", "--db", "rin"], {})).toThrow("--confirm");
    expect(parseArgs(["--remote", "--db", "rin", "--confirm", "--apply"], {}).apply).toBe(true);
  });
  test("未知参数与非法 limit 拒绝，并发封顶 16", () => {
    expect(() => parseArgs(["--nope"], {})).toThrow("未知参数");
    expect(() => parseArgs(["--limit", "0"], {})).toThrow("--limit");
    expect(parseArgs(["--concurrency", "99"], {}).concurrency).toBe(16);
  });
  test("fileUrl 拼接与中文路径编码", () => {
    expect(fileUrl("https://img.example.com/", "/images/abc")).toBe("https://img.example.com/images/abc");
    expect(fileUrl("https://img.example.com", "配置/abc")).toBe("https://img.example.com/%E9%85%8D%E7%BD%AE/abc");
    expect(fileUrl("https://img.example.com", "https://other.example.com/x")).toBe("https://other.example.com/x");
  });
});

describe("构建环境校验", () => {
  test("版本一致无警告，不符告警", () => {
    expect(evaluateBuildEnv({ bunActual: "1.4.4", nodeActual: "v24.22.1", bunExpected: "1.4.4", nodeMajorExpected: "24" }).ok).toBe(true);
    const bad = evaluateBuildEnv({ bunActual: "1.2.0", nodeActual: "v20.0.0", bunExpected: "1.4.4", nodeMajorExpected: "24" });
    expect(bad.ok).toBe(false);
    expect(bad.warnings).toHaveLength(2);
    expect(bad.warnings[0]).toContain("BUN_VERSION=1.4.4");
  });
});
