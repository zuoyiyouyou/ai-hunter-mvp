#!/usr/bin/env node
// AI Hunter · macOS 本地安装包首次初始化脚本 (2026-12-16)
//
// 用途: 在「已由 prisma db push 生成的完整空库」上写入:
//   1) 默认工作区 (ws-default-001)
//   2) 个人管理员账号 (user-default-001, role=admin, 手机号+密码来自首次启动设置)
//
// 与 scripts/init-db.mjs 的区别:
//   - init-db.mjs 是早期手写建表脚本 (只覆盖约 25 张表 + demo 团队/项目种子), 用于 Docker/演示库;
//   - 本脚本不建表 (表结构由 template.db 的 prisma schema 保证), 也不写任何假人/演示数据,
//     只做首次运行需要的最小初始化。
//
// 用法:
//   INIT_ADMIN_NAME=张顾问 INIT_ADMIN_PHONE=13900000002 INIT_ADMIN_PASSWORD=abc123456 \
//     node scripts/local-db-seed.mjs /path/to/ai-hunter.db
//
// 幂等: 用户已存在时不做任何改写, 直接退出 0。

import { DatabaseSync } from "node:sqlite";
import { randomBytes, scryptSync } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

const DB_PATH = resolve(process.argv[2] || process.env.DB_PATH || "");
if (!process.argv[2] && !process.env.DB_PATH) {
  console.error("[local-db-seed] 缺少数据库路径 (第一个参数或 DB_PATH)");
  process.exit(2);
}
if (!existsSync(DB_PATH)) {
  console.error(`[local-db-seed] 数据库文件不存在: ${DB_PATH}`);
  process.exit(2);
}

const WS_ID = "ws-default-001";
const USER_ID = "user-default-001";

const name = (process.env.INIT_ADMIN_NAME || "").trim().slice(0, 40) || "我";
const phone = (process.env.INIT_ADMIN_PHONE || "").trim();
const password = process.env.INIT_ADMIN_PASSWORD || "";

if (!/^1[3-9]\d{9}$/.test(phone)) {
  console.error("[local-db-seed] INIT_ADMIN_PHONE 必须是 11 位中国大陆手机号");
  process.exit(2);
}
if (password.length < 6 || password.length > 64) {
  console.error("[local-db-seed] INIT_ADMIN_PASSWORD 长度需为 6-64 位");
  process.exit(2);
}

// 与 src/lib/auth.ts hashPassword 完全一致: $scrypt$<32hex salt>$<128hex hash>, scrypt N=16384 r=8 p=1
function hashPassword(plain) {
  const salt = randomBytes(16);
  const hash = scryptSync(plain, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `$scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

mkdirSync(dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec("PRAGMA journal_mode = WAL;");
db.exec("PRAGMA foreign_keys = ON;");

const now = Date.now();

// 1) 工作区
const existingWs = db.prepare(`SELECT id FROM "Workspace" WHERE id = ?`).get(WS_ID);
if (!existingWs) {
  db.prepare(
    `INSERT INTO "Workspace" ("id","name","createdAt","updatedAt") VALUES (?,?,?,?)`,
  ).run(WS_ID, `${name} 的工作区`, now, now);
  console.log(`[local-db-seed] 已创建默认工作区: ${WS_ID}`);
} else {
  console.log(`[local-db-seed] 工作区已存在: ${WS_ID}`);
}

// 2) 个人管理员账号
const existingUser = db.prepare(`SELECT id, phone FROM "User" WHERE id = ?`).get(USER_ID);
if (existingUser) {
  console.log(`[local-db-seed] 管理员账号已存在 (${existingUser.id}), 跳过 (idempotent)`);
} else {
  const phoneTaken = db.prepare(`SELECT id FROM "User" WHERE phone = ?`).get(phone);
  if (phoneTaken) {
    console.error(`[local-db-seed] 手机号已被占用: ${phone}`);
    db.close();
    process.exit(3);
  }
  db.prepare(
    `INSERT INTO "User"
      ("id","email","name","role","workspaceId","status","phone","passwordHash","mustChangePassword","createdAt","updatedAt")
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(USER_ID, "admin@example.com", name, "admin", WS_ID, "active", phone, hashPassword(password), 0, now, now);
  console.log(`[local-db-seed] 已创建管理员账号: id=${USER_ID} name=${name} phone=${phone}`);
}

// 3) 角色 (幂等): 个人猎头一人全包, 给管理员账号补齐全部 5 个角色
//    与生产 main admin (u-9: admin,advisor,leader,boss,finance) 口径一致;
//    只有 admin 的话业务写接口 (客户/候选人/项目) 会被 requireBusinessUser 403 拦住。
const PERSONAL_ROLES = ["admin", "advisor", "leader", "boss", "finance"];
for (const role of PERSONAL_ROLES) {
  const exists = db.prepare(`SELECT id FROM "UserRole" WHERE userId = ? AND role = ?`).get(USER_ID, role);
  if (exists) continue;
  const id = `ur_${randomBytes(8).toString("hex")}`;
  db.prepare(`INSERT INTO "UserRole" ("id","userId","role","createdAt") VALUES (?,?,?,?)`).run(
    id,
    USER_ID,
    role,
    now,
  );
}
console.log(`[local-db-seed] 角色已就绪: ${PERSONAL_ROLES.join(", ")}`);

db.close();
console.log("[local-db-seed] 完成");
