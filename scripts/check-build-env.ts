// 构建环境版本校验（告警为主，不擅自中断构建）：
// Pages 预构建曾因拉取 bun latest 403 致部署失败，版本须钉死（见 docs/DEPLOY.md）。
// 期望值来源：package.json 的 packageManager（bun）+ .nvmrc（node 主版本）。
// 用法：bun scripts/check-build-env.ts [--strict]   # --strict 时版本不符退出 1
// 建议 Pages 构建命令：bun scripts/check-build-env.ts && bun install --frozen-lockfile && bun b
import { execFileSync } from "child_process";
import * as fs from "fs";
import * as path from "path";

export interface BuildEnvCheck {
  ok: boolean;
  warnings: string[];
  bunActual: string;
  nodeActual: string;
  bunExpected: string;
  nodeMajorExpected: string;
}

export function evaluateBuildEnv(input: {
  bunActual: string;
  nodeActual: string;
  bunExpected: string;
  nodeMajorExpected: string;
}): BuildEnvCheck {
  const warnings: string[] = [];
  if (input.bunExpected && input.bunActual !== input.bunExpected) {
    warnings.push(
      `bun 版本 ${input.bunActual || "(未检测到)"} != 期望 ${input.bunExpected}：` +
        `Pages 请在 dashboard 设 BUN_VERSION=${input.bunExpected}（Pages 不读 packageManager 字段），本地请切换到该版本。`,
    );
  }
  const nodeMajor = input.nodeActual.replace(/^v/, "").split(".")[0];
  if (input.nodeMajorExpected && input.nodeActual && nodeMajor !== input.nodeMajorExpected) {
    warnings.push(
      `node 版本 ${input.nodeActual} 主版本 != 期望 ${input.nodeMajorExpected}（.nvmrc）：` +
        `Pages 请设 NODE_VERSION=${input.nodeMajorExpected} 或确认 .nvmrc 生效。`,
    );
  }
  return { ok: warnings.length === 0, warnings, ...input };
}

function expectedVersions(root: string): { bunExpected: string; nodeMajorExpected: string } {
  let bunExpected = "";
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const match = /^bun@(.+)$/.exec(pkg.packageManager || "");
    if (match) bunExpected = match[1];
  } catch {}
  let nodeMajorExpected = "";
  try {
    nodeMajorExpected = fs.readFileSync(path.join(root, ".nvmrc"), "utf8").trim().replace(/^v/, "").split(".")[0];
  } catch {}
  return { bunExpected, nodeMajorExpected };
}

// 实测版本：bun 下 process.version 是其 Node 兼容号（非系统 node），必须子进程问本体
function probeVersion(bin: string): string {
  try {
    return execFileSync(bin, ["--version"], { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

function main() {
  const strict = process.argv.includes("--strict");
  const { bunExpected, nodeMajorExpected } = expectedVersions(process.cwd());
  const check = evaluateBuildEnv({
    bunActual: (process.versions as any).bun || probeVersion("bun"),
    nodeActual: probeVersion("node"),
    bunExpected,
    nodeMajorExpected,
  });
  console.log(
    `构建环境：bun ${check.bunActual || "(未检测到)"}（期望 ${bunExpected || "未声明"}），` +
      `node ${check.nodeActual || "(未检测到，跳过)"}（期望主版本 ${nodeMajorExpected || "未声明"}）`,
  );
  for (const warning of check.warnings) console.warn(`警告：${warning}`);
  if (!check.ok && strict) {
    console.error("版本不符且 --strict：中断构建。");
    process.exit(1);
  }
  if (check.ok) console.log("构建环境版本与仓库声明一致。");
}

if (process.argv[1] && path.basename(process.argv[1]) === "check-build-env.ts") {
  main();
}
