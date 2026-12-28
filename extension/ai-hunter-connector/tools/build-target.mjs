#!/usr/bin/env node
// AI Hunter Connector · 多目标构建 (2026-12-10)
//
// 干什么: 同一套源码出两个包 ——
//   生产包: API 基址 = https://aihunter.example.com
//   测试包: API 基址 = http://127.0.0.1:3001 (lh 测试实例, 经 SSH 隧道访问)
//
// 怎么做: 只动两处, 业务代码零改动 ——
//   1. src/config.js 写 globalThis.AIH_API_BASE (popup.js 读它)
//   2. manifest.json 的 host_permissions 增加测试源的权限
//
// 用法:
//   node tools/build-target.mjs prod            # 生产包 (默认)
//   node tools/build-target.mjs test            # 测试包
//   node tools/build-target.mjs test --out /tmp/x
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// ⚠️ .mjs 是 ESM: 没有 require, 也没有 __dirname (踩过两次)
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const TARGETS = {
  prod: {
    api: "https://aihunter.example.com",
    label: "生产 (aihunter.example.com)",
    extraHosts: [],
  },
  test: {
    api: "http://127.0.0.1:3001",
    label: "测试 (lh 测试实例 127.0.0.1:3001, 需 SSH 隧道)",
    extraHosts: ["http://127.0.0.1:3001/*"],
  },
};

const args = process.argv.slice(2);
const which = args[0] || "prod";
const outIdx = args.indexOf("--out");
const OUT = outIdx >= 0 ? args[outIdx + 1] : path.join(ROOT, `dist-${which}`);
const T = TARGETS[which];
if (!T) {
  console.error("用法: node tools/build-target.mjs <prod|test> [--out 目录]");
  process.exit(1);
}

// ---- 1. 清空并复制源码 ----
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const copy = (from, to) => {
  fs.cpSync(path.join(ROOT, from), path.join(OUT, to), { recursive: true });
};
["manifest.json", "README.md", "icons", "src"].forEach((f) => copy(f, f));

// ---- 2. 注入 API 基址 ----
fs.writeFileSync(
  path.join(OUT, "src", "config.js"),
  `// 构建时生成 —— 目标: ${T.label}\nglobalThis.AIH_API_BASE = "${T.api}";\n`,
  "utf8",
);

// ---- 3. manifest 追加测试源权限 ----
const mf = JSON.parse(fs.readFileSync(path.join(OUT, "manifest.json"), "utf8"));
const hosts = mf.host_permissions || [];
for (const h of T.extraHosts) if (!hosts.includes(h)) hosts.push(h);
mf.host_permissions = hosts;
fs.writeFileSync(path.join(OUT, "manifest.json"), JSON.stringify(mf, null, 2), "utf8");

// ---- 4. 打包 ----
const parent = path.dirname(OUT);
const base = path.basename(OUT);
const zip = path.join(parent, `${base}.zip`);
fs.rmSync(zip, { force: true });
execFileSync("zip", ["-r", "-q", zip, base, "-x", "*.DS_Store", "__MACOSX/*"], { cwd: parent });

console.log(`✓ ${which} 包已构建: ${OUT}`);
console.log(`  API 基址: ${T.api}`);
console.log(`  host_permissions: ${hosts.join(", ")}`);
console.log(`  zip: ${zip}`);
