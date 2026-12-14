import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

// P2 全局组：i18n 缺键/硬编码中文、深色对比度边角、color-scheme、
// footer 年份、全局 CSS 重复、z 标尺、触控目标

const root = join(import.meta.dir, "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");
const LANGS = ["en", "zh-CN", "zh-TW", "ja"];

function flatten(obj: Record<string, unknown>, prefix = "", out = new Map<string, unknown>()) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object") flatten(v as Record<string, unknown>, key, out);
    else out.set(key, v);
  }
  return out;
}
const locales = Object.fromEntries(
  LANGS.map((l) => [l, flatten(JSON.parse(read(`client/public/locales/${l}/translation.json`)))]),
);

function walk(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, acc);
    else if (/\.(tsx|ts)$/.test(name)) acc.push(p);
  }
  return acc;
}

describe("i18n 缺键", () => {
  test("四语键集一致且无 [TODO 占位译文", () => {
    const [first, ...rest] = LANGS.map((l) => new Set(locales[l].keys()));
    for (const s of rest) {
      expect([...s].filter((k) => !first.has(k))).toEqual([]);
      expect([...first].filter((k) => !s.has(k))).toEqual([]);
    }
    for (const l of LANGS) {
      const todos = [...locales[l].entries()].filter(
        ([, v]) => typeof v === "string" && v.startsWith("[TODO"),
      );
      expect(todos).toEqual([]);
    }
  });

  test("源码静态 t('...') 键在四语都存在且为字符串", () => {
    const used = new Set<string>();
    for (const file of walk(join(root, "client/src"))) {
      const src = readFileSync(file, "utf8");
      for (const m of src.matchAll(/\bt\(\s*['"]([^'"$]+(?:\$[a-z]+)*)['"]/g)) used.add(m[1]);
    }
    expect(used.size).toBeGreaterThan(500);
    for (const l of LANGS) {
      const missing = [...used].filter(
        (k) =>
          typeof locales[l].get(k) !== "string" &&
          // 复数键以 $count_one/$count_other 形式存储
          typeof locales[l].get(`${k}_one`) !== "string",
      );
      expect(missing).toEqual([]);
    }
  });
});

describe("footer 年份与 color-scheme", () => {
  test("footer 年份动态生成，不再写死 2025", () => {
    const src = read("client/src/components/footer.tsx");
    expect(src).toContain("new Date().getFullYear()");
    expect(src).not.toContain("2025 Powered by Rin");
  });
  test("color-scheme 浅/深都声明（CSS + meta + 首屏内联）", () => {
    const css = read("client/src/index.css");
    expect(css).toContain("color-scheme: light");
    expect(css).toContain("color-scheme: dark");
    const html = read("client/index.html");
    expect(html).toContain('<meta name="color-scheme" content="light dark" />');
    expect(html).toContain("color-scheme: dark");
  });
});

describe("z 标尺", () => {
  test("无标尺外写死层级（99999/12000/1000 弹窗/z-5）", () => {
    const files = walk(join(root, "client/src"));
    const all = files.map((f) => readFileSync(f, "utf8")).join("\n");
    expect(all).not.toContain("zIndex: 99999");
    expect(all).not.toContain("z-[1200");
    expect(all).not.toContain("zIndex: 1000");
    expect(all).not.toMatch(/\bz-5\b/);
  });
  test("移动端 z 标尺补齐 dialog/nested/preview/lightbox", () => {
    const css = read("client/src/index.css");
    for (const v of ["--z-dialog: 1420", "--z-nested-dialog: 1440", "--z-preview: 1460", "--z-lightbox: 1480"]) {
      expect(css).toContain(v);
    }
    const cfg = read("client/src/utils/modal-config.ts");
    expect(cfg).toContain("LIGHTBOX: 1480");
  });
});

describe("全局 CSS 重复", () => {
  test("同名 @keyframes 全局只定义一次", () => {
    const css = read("client/src/index.css") + read("client/src/styles/modal-animations.css");
    const names = [...css.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]);
    const dup = names.filter((n, i) => names.indexOf(n) !== i);
    expect(dup).toEqual([]);
  });
  test("header 不再运行时注入动画样式", () => {
    expect(read("client/src/components/header.tsx")).not.toContain("createElement('style')");
  });
});

describe("触控目标与深色对比度边角", () => {
  test("Button 触控高度走 --touch-min，IconButton 粗指针放大", () => {
    const src = read("client/src/components/button.tsx");
    expect(src).toContain("min-h-touch");
    expect(src).toContain("[@media(pointer:coarse)]:min-w-touch");
  });
  test("footer 彩色标签/主题按钮不用低对比 500 色阶配白字", () => {
    const src = read("client/src/components/footer.tsx");
    expect(src).not.toContain("bg-yellow-500 text-white");
    expect(src).not.toContain("bg-teal-500 text-white");
    expect(src).not.toContain("bg-orange-500");
    expect(src).not.toContain("bg-purple-500");
  });
  test("markdown 深色行内代码/删除线/已访问链接有深色变体", () => {
    const css = read("client/src/index.css");
    expect(css).toContain("color: #f9a8d4");
    expect(css).toContain("color: #fca5a5");
    expect(css).toContain("color: #94a3b8");
  });
});
