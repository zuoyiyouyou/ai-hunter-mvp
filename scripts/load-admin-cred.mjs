// AI Hunter · 本地凭据加载器 (2026-12-11)
//
// 为什么有它: 生产管理员账号的密码曾经**硬编码**在 11 个脚本/测试文件里
//   ("Sun123456"), 其中若干已在 2026-09-03 的提交里进过远端仓库 ——
//   等于把生产凭据写进了 git 历史。2026-12-11 那次密码重置已经把这条链作废,
//   现在把硬编码全部改成从环境变量 / 本地私有文件读。
//
// 读取顺序:
//   1. process.env.ADMIN_PHONE / ADMIN_PASSWORD        (CI / 临时覆盖)
//   2. ~/.ai-hunter/.env 里的 AI_HUNTER_PHONE / AI_HUNTER_PASSWORD  (本机私有, 已在 .gitignore)
//
// ⚠️ 本文件**不含任何凭据明文**, 只负责读取。
import { readFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

function loadDotEnv(file) {
  const out = {};
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

const dotenv = loadDotEnv(path.join(os.homedir(), ".ai-hunter", ".env"));

export const ADMIN_PHONE = process.env.ADMIN_PHONE || dotenv.AI_HUNTER_PHONE || "";
export const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || dotenv.AI_HUNTER_PASSWORD || "";

/** 没读到凭据时给出明确提示 (而不是拿 undefined 去登录, 报一堆 401 看不懂) */
export function requireAdminCred() {
  if (!ADMIN_PHONE || !ADMIN_PASSWORD) {
    console.error(
      "[cred] 读不到管理员凭据。请设置环境变量 ADMIN_PHONE / ADMIN_PASSWORD, " +
        "或在 ~/.ai-hunter/.env 里写 AI_HUNTER_PHONE= / AI_HUNTER_PASSWORD=。",
    );
    process.exit(2);
  }
  return { ADMIN_PHONE, ADMIN_PASSWORD };
}
