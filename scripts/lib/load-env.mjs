// 供 scripts/*.mjs 使用的最小 .env 加载器 (2026-11-30 第二十一轮)
//
// 为什么需要: `node scripts/xxx.mjs` 不会加载 .env, 而 PrismaClient 构造时必须已有
// DATABASE_URL, 否则报 `Environment variable not found: DATABASE_URL`。
// src/lib/prisma.ts 之所以"看起来能用", 是因为它在 Next.js 里跑, env 由框架注入;
// 一旦被脚本 jiti 加载就没有这层注入了。
//
// 约定:
//   - 不覆盖已存在的 process.env (外部注入优先, 便于临时指向别的库)
//   - .env.local 优先于 .env (与 Next.js 的优先级一致)
//   - 都缺时兜底到仓库内 prisma/dev.db, 保证至少能跑起来
//
// 用法: 在 scripts 里第一行 import "./lib/load-env.mjs"; ——
// ESM 的模块求值顺序保证了它先于后面的 jiti 加载执行。

import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");

function parseEnvFile(p) {
  if (!fs.existsSync(p)) return {};
  const out = {};
  for (const line of fs.readFileSync(p, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let val = m[2];
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length > 1) ||
      (val.startsWith("'") && val.endsWith("'") && val.length > 1)
    ) {
      val = val.slice(1, -1);
    }
    out[m[1]] = val;
  }
  return out;
}

for (const f of [".env.local", ".env"]) {
  const parsed = parseEnvFile(path.join(ROOT, f));
  for (const [k, v] of Object.entries(parsed)) {
    if (process.env[k] === undefined) process.env[k] = v;
  }
}

if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = `file:${path.join(ROOT, "prisma/dev.db")}`;
}

export const ENV_ROOT = ROOT;
export const ENV_DATABASE_URL = process.env.DATABASE_URL;
