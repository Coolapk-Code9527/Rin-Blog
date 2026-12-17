// 存量图片宽高回填：files 表 width/height 为空的图片，下载文件头解析真实宽高后回填，
// 供前端预留比例防 CLS（新上传已由客户端量测落库，本脚本只补存量）。
// 安全默认：dry-run 只读（列出 + 预览量测结果，不写库）；--apply 才写。
// 远程双闸：--remote 必须同时带 --db <库名> --confirm，否则拒绝执行。
// 不读 .dev.vars/.env.local：图片访问域名经 --host 或环境变量 S3_ACCESS_HOST 传入。
//
// 用法：
//   bun scripts/backfill-image-dims.ts                              # 本地 D1 dry-run，只列缺宽高图片
//   bun scripts/backfill-image-dims.ts --host https://img.example.com            # dry-run + 预览量测
//   bun scripts/backfill-image-dims.ts --host https://img.example.com --apply    # 本地写入
//   bun scripts/backfill-image-dims.ts --remote --db rin --confirm \
//       --host https://img.example.com --apply --limit 200          # 生产写入（先 dry-run 核对）
// 选项：--limit N（默认 200） --concurrency N（默认 4，上限 16）
//       --referer URL（图床防盗链只放行本站域名时传，如 https://blog.115694.xyz/）
// 退出码：0 全部成功 / 1 参数或库访问等致命错误 / 2 部分图片失败（已跳过，见报告）
import { execFileSync } from "child_process";
import * as fs from "fs";
import * as path from "path";

export interface ImageDims {
  width: number;
  height: number;
  format: "png" | "jpeg" | "gif" | "webp";
}

const MAX_DIM = 100000; // 与服务端 validDim 上限一致
const HEAD_BYTES = 1024 * 1024; // 只下文件头 1MB，足够覆盖 JPEG SOF 前的 EXIF/APP 段
const FETCH_TIMEOUT_MS = 15000;

function validDims(width: number, height: number, format: ImageDims["format"]): ImageDims | null {
  if (!Number.isInteger(width) || !Number.isInteger(height)) return null;
  if (width <= 0 || height <= 0 || width > MAX_DIM || height > MAX_DIM) return null;
  return { width, height, format };
}

/** 纯解析图片文件头宽高（PNG/JPEG/GIF/WebP），不引依赖；无法识别或截断返回 null。 */
export function parseImageDims(bytes: Uint8Array): ImageDims | null {
  if (bytes.length < 10) return null;
  const u16be = (o: number) => (bytes[o] << 8) | bytes[o + 1];
  const u16le = (o: number) => bytes[o] | (bytes[o + 1] << 8);
  const u32be = (o: number) => bytes[o] * 0x1000000 + ((bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3]);
  const u32le = (o: number) => (bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16) | (bytes[o + 3] << 24)) >>> 0;
  const ascii = (o: number, n: number) => String.fromCharCode(...bytes.slice(o, o + n));

  // PNG：签名 + IHDR，宽高为大端 u32 @16/@20
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    ascii(12, 4) === "IHDR"
  ) {
    return validDims(u32be(16), u32be(20), "png");
  }

  // GIF：GIF87a/GIF89a，逻辑屏幕宽高小端 u16 @6/@8
  if (ascii(0, 4) === "GIF8" && (ascii(4, 2) === "7a" || ascii(4, 2) === "9a")) {
    return validDims(u16le(6), u16le(8), "gif");
  }

  // WebP：RIFF/WEBP + VP8 /VP8L/VP8X 三种块
  if (bytes.length >= 21 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") {
    const chunk = ascii(12, 4);
    if (chunk === "VP8 " && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      // 有损：帧标记后 14 位宽高 @26/@28
      return validDims(u16le(26) & 0x3fff, u16le(28) & 0x3fff, "webp");
    }
    if (chunk === "VP8L" && bytes.length >= 25 && bytes[20] === 0x2f) {
      // 无损：签名后 14+14 位打包 (宽-1, 高-1)
      const bits = u32le(21);
      return validDims((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1, "webp");
    }
    if (chunk === "VP8X" && bytes.length >= 30) {
      // 扩展：画布 (宽-1, 高-1) 各 24 位小端 @24/@27
      const w = bytes[24] | (bytes[25] << 8) | (bytes[26] << 16);
      const h = bytes[27] | (bytes[28] << 8) | (bytes[29] << 16);
      return validDims(w + 1, h + 1, "webp");
    }
    return null;
  }

  // JPEG：FFD8 后逐段扫描到 SOFn（排除 DHT C4 / JPG C8 / DAC CC），SOS 后无 SOF 放弃
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
    let i = 2;
    while (i + 3 < bytes.length) {
      if (bytes[i] !== 0xff) return null; // 段对齐丢失，视为损坏
      let marker = bytes[i + 1];
      while (marker === 0xff && i + 2 < bytes.length) {
        i++; // 跳过填充 FF
        marker = bytes[i + 1];
      }
      if (marker === 0xd9 || marker === 0xda) return null; // EOI / SOS 前未见 SOF
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
        i += 2; // 无长度段的独立标记
        continue;
      }
      const segLen = u16be(i + 2); // 含长度字段自身 2 字节
      if (segLen < 2) return null;
      if (SOF.has(marker)) {
        if (i + 8 >= bytes.length) return null;
        return validDims(u16be(i + 7), u16be(i + 5), "jpeg"); // 高在前、宽在后
      }
      i += 2 + segLen;
    }
    return null;
  }

  return null;
}

/** files.path（/文件夹/hash）拼公开 URL；path 已是完整 URL 时原样用。逐段编码兼容中文文件夹。 */
export function fileUrl(host: string, filePath: string): string {
  if (/^https?:\/\//i.test(filePath)) return filePath;
  const cleanHost = host.replace(/\/+$/, "");
  const cleanPath = filePath.startsWith("/") ? filePath : `/${filePath}`;
  return cleanHost + cleanPath.split("/").map(encodeURIComponent).join("/");
}

export interface BackfillOptions {
  apply: boolean;
  remote: boolean;
  confirm: boolean;
  db: string;
  dbExplicit: boolean;
  host: string;
  referer: string;
  limit: number;
  concurrency: number;
}

export function parseArgs(argv: string[], env: Record<string, string | undefined> = process.env): BackfillOptions {
  const opts: BackfillOptions = {
    apply: false,
    remote: false,
    confirm: false,
    db: "rin",
    dbExplicit: false,
    host: env.S3_ACCESS_HOST || "",
    referer: env.BACKFILL_REFERER || "",
    limit: 200,
    concurrency: 4,
  };
  const valueFlags = new Set(["--db", "--host", "--referer", "--limit", "--concurrency"]);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--apply") opts.apply = true;
    else if (arg === "--remote") opts.remote = true;
    else if (arg === "--confirm") opts.confirm = true;
    else if (valueFlags.has(arg)) {
      const value = argv[++i];
      if (!value || value.startsWith("--")) throw new Error(`${arg} 缺少参数值`);
      if (arg === "--db") { opts.db = value; opts.dbExplicit = true; }
      else if (arg === "--host") opts.host = value;
      else if (arg === "--referer") opts.referer = value;
      else if (arg === "--limit") opts.limit = Number(value);
      else if (arg === "--concurrency") opts.concurrency = Number(value);
    } else {
      throw new Error(`未知参数：${arg}（--help 查看用法）`);
    }
  }
  if (!Number.isInteger(opts.limit) || opts.limit <= 0 || opts.limit > 10000) {
    throw new Error("--limit 须为 1..10000 的整数");
  }
  if (!Number.isInteger(opts.concurrency) || opts.concurrency <= 0) {
    throw new Error("--concurrency 须为正整数");
  }
  opts.concurrency = Math.min(opts.concurrency, 16);
  if (opts.remote && (!opts.confirm || !opts.dbExplicit)) {
    throw new Error("拒绝执行：--remote 必须同时带 --db <库名> --confirm（双闸），且先 dry-run 核对清单。");
  }
  if (opts.host && !/^https?:\/\//i.test(opts.host)) {
    throw new Error("--host 须为 http(s):// 开头的访问域名");
  }
  return opts;
}

// ---- D1 访问（wrangler CLI，与 migrate.ts/fix-top-field.ts 同路）----

function wranglerBin(): string {
  const local = path.join(process.cwd(), "node_modules", ".bin", "wrangler");
  return fs.existsSync(local) ? local : "wrangler";
}

function d1(opts: BackfillOptions, sql: string): any[] {
  const out = execFileSync(
    wranglerBin(),
    ["d1", "execute", opts.db, opts.remote ? "--remote" : "--local", "--json", "--command", sql],
    { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  );
  const parsed = JSON.parse(out.slice(out.indexOf("[")));
  return parsed[0]?.results ?? [];
}

interface FileRow {
  id: number;
  path: string;
  name: string;
  mime_type: string;
  size: number;
  width: number | null;
  height: number | null;
}

const SUPPORTED_MIME = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

async function fetchHead(url: string, referer: string): Promise<Uint8Array> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(url, {
      headers: {
        Range: `bytes=0-${HEAD_BYTES - 1}`,
        ...(referer ? { Referer: referer } : {}),
      },
      signal: controller.signal,
      redirect: "follow",
    });
    if (resp.status !== 200 && resp.status !== 206) {
      throw new Error(`HTTP ${resp.status}`);
    }
    if (!resp.body) return new Uint8Array(await resp.arrayBuffer()).slice(0, HEAD_BYTES);
    // 服务端忽略 Range 时流式只读前 HEAD_BYTES，避免整图下载
    const reader = resp.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (total < HEAD_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
    }
    await reader.cancel().catch(() => {});
    const head = new Uint8Array(Math.min(total, HEAD_BYTES));
    let offset = 0;
    for (const chunk of chunks) {
      const take = Math.min(chunk.length, head.length - offset);
      head.set(chunk.slice(0, take), offset);
      offset += take;
      if (offset >= head.length) break;
    }
    return head;
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log("用法见文件头注释：默认 dry-run 只读，--apply 写入，--remote 需 --db <库名> --confirm 双闸。");
    return;
  }
  const opts = parseArgs(argv);
  const typ = opts.remote ? "remote" : "local";
  console.log(
    `图片宽高回填：D1 "${opts.db}" (${typ})，${opts.apply ? "APPLY 写入" : "dry-run 只读"}，limit=${opts.limit}`,
  );

  const rows: FileRow[] = d1(
    opts,
    `SELECT id, path, name, mime_type, size, width, height FROM files
     WHERE is_folder = 0 AND mime_type LIKE 'image/%'
       AND (width IS NULL OR height IS NULL OR width <= 0 OR height <= 0)
     ORDER BY id LIMIT ${opts.limit}`,
  );
  console.log(`缺宽高图片 ${rows.length} 张（本批上限 ${opts.limit}，跑完可重跑续批）`);
  // wrangler 本地 JSON 把 NULL 返回成字符串 "null"，显示时归一
  const showDim = (v: number | string | null) => (v === null || v === "null" ? "NULL" : v);
  for (const row of rows) {
    console.log(`  #${row.id} ${row.path} (${row.mime_type}, ${row.size}B, 现 ${showDim(row.width)}x${showDim(row.height)})`);
  }
  if (rows.length === 0) return;

  if (!opts.host) {
    const msg = "未提供 --host / S3_ACCESS_HOST：仅列清单，不量测。量测需传图片访问域名（脚本不读 .dev.vars）。";
    if (opts.apply) throw new Error(`--apply 必须量测后写入。${msg}`);
    console.log(msg);
    return;
  }

  const failures: { id: number; path: string; reason: string }[] = [];
  const measured: { row: FileRow; dims: ImageDims }[] = [];
  let unsupported = 0;

  // 分批并发量测，单张失败跳过并记录，不中断整批
  for (let start = 0; start < rows.length; start += opts.concurrency) {
    const batch = rows.slice(start, start + opts.concurrency);
    await Promise.all(
      batch.map(async (row) => {
        if (!SUPPORTED_MIME.has(row.mime_type)) {
          unsupported++;
          failures.push({ id: row.id, path: row.path, reason: `不支持的格式 ${row.mime_type}（仅 PNG/JPEG/GIF/WebP）` });
          return;
        }
        try {
          const head = await fetchHead(fileUrl(opts.host, row.path), opts.referer);
          const dims = parseImageDims(head);
          if (!dims) throw new Error(`文件头解析失败（已下 ${head.length}B，格式与 mime 不符或损坏）`);
          measured.push({ row, dims });
        } catch (err: any) {
          failures.push({ id: row.id, path: row.path, reason: err?.name === "AbortError" ? "下载超时" : String(err?.message || err) });
        }
      }),
    );
    console.log(`量测进度 ${Math.min(start + opts.concurrency, rows.length)}/${rows.length}`);
  }

  measured.sort((a, b) => a.row.id - b.row.id);
  for (const { row, dims } of measured) {
    console.log(`  ${opts.apply ? "回填" : "将回填"} #${row.id} ${row.path} -> ${dims.width}x${dims.height} (${dims.format})`);
  }

  if (opts.apply && measured.length > 0) {
    // 每批一条多语句 UPDATE；WHERE 带缺宽高条件，幂等且不覆盖量测期间新写入的宽高
    const BATCH = 50;
    for (let start = 0; start < measured.length; start += BATCH) {
      const sql = measured
        .slice(start, start + BATCH)
        .map(({ row, dims }) =>
          `UPDATE files SET width = ${dims.width}, height = ${dims.height} WHERE id = ${row.id} AND (width IS NULL OR height IS NULL OR width <= 0 OR height <= 0);`,
        )
        .join("\n");
      d1(opts, sql);
    }
    console.log(`已写入 ${measured.length} 张（分 ${Math.ceil(measured.length / BATCH)} 批）`);
  }

  console.log(
    `报告：候选 ${rows.length}，量测成功 ${measured.length}，${opts.apply ? "已回填" : "dry-run 未写库"}，` +
      `不支持格式 ${unsupported}，失败 ${failures.length - unsupported}`,
  );
  for (const f of failures.slice(0, 50)) {
    console.log(`  失败 #${f.id} ${f.path}：${f.reason}`);
  }
  if (failures.length > 50) console.log(`  …其余 ${failures.length - 50} 条失败略`);
  if (failures.length > 0) process.exitCode = 2;
}

if (process.argv[1] && path.basename(process.argv[1]) === "backfill-image-dims.ts") {
  main().catch((err) => {
    console.error(`致命错误：${err?.message || err}`);
    process.exit(1);
  });
}
