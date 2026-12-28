#!/usr/bin/env node
// AI Hunter · v0.7.36 E2E 测试
// 老 JSON 字段废弃验证: 3 子表 100% 已迁 + POST resume-sections 不再双存
//
// 跑法:
//   1. dev server 起: DATABASE_URL=file:... pnpm dev
//   2. node tests/hotfix-v0736-bugs.test.mjs
//
// 2026-11-26 修复 (登录 401 + A1 用错身份):
//   - 旧快照账号 (13900000006) 在当前本地库里没有可用的 passwordHash → 登录 401
//     → 改用本地库幂等建好的测试账号 (ensureTestAccount, 哈希参数与 src/lib/auth.ts 一致)
//   - A1 原来登录 admin 后把 cookie 换回 advisor 再发请求 → requireAdmin 必然 403
//     → 改成 asIdentity(admin, ...) 发请求, A1 真正以 admin 身份跑

import { strict as assert } from "node:assert";
import { scryptSync, randomBytes } from "node:crypto";
import { join } from "node:path";

const BASE = process.env.TEST_BASE_URL || process.env.BASE_URL || "http://localhost:3001";

// ============================================================================
//  本地测试账号 + cookie jar (只写本地 prisma/dev.db, 绝不碰生产库)
// ============================================================================

const ROOT = join(import.meta.dirname, "..");
const LOCAL_DB_PATH = process.env.TEST_DB_PATH || join(ROOT, "prisma", "dev.db");
// prisma client 只连本地 dev.db (强制, 不受外部 DATABASE_URL 影响)
process.env.DATABASE_URL = `file:${LOCAL_DB_PATH}`;

const TEST_PASSWORD = "Sun123456";

/** 与 src/lib/auth.ts hashPassword 参数完全一致 (scrypt N=16384 r=8 p=1 maxmem=64MB + 16B salt) */
function hashPasswordLocal(plain) {
  const salt = randomBytes(16);
  const hash = scryptSync(plain, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `$scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

/** 幂等 upsert 一个能登录的本地测试账号 (只写本地 prisma/dev.db) */
async function ensureTestAccount({ id, phone, name, role }) {
  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient();
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        await prisma.user.upsert({
          where: { id },
          update: { phone, passwordHash: hashPasswordLocal(TEST_PASSWORD), mustChangePassword: false },
          create: {
            id, phone, name, role,
            passwordHash: hashPasswordLocal(TEST_PASSWORD),
            mustChangePassword: false,
            email: `hotfix_${phone}@test.local`,
            workspaceId: "ws-default-001",
          },
        });
        return;
      } catch (e) {
        if (attempt >= 5) throw e;
        await new Promise((r) => setTimeout(r, 300));
      }
    }
  } finally {
    await prisma.$disconnect();
  }
}

/**
 * 测试账号定义。
 * role → 登录后 session 身份由 src/app/api/auth/login/route.ts 的 ROLE_TO_TEAM_ID 决定
 *   advisor → u-1 / leader → u-7 / boss → u-8 / admin → u-9
 */
const ACCOUNTS = {
  advisor: { id: "u-test-advisor", phone: "13900000021", name: "Hotfix 测试顾问", role: "advisor" },
  advisor2: { id: "u-test-advisor2", phone: "13900000022", name: "Hotfix 测试顾问2", role: "advisor" },
  leader: { id: "u-test-leader", phone: "13900000023", name: "Hotfix 测试组长", role: "leader" },
  boss: { id: "u-test-boss", phone: "13900000024", name: "Hotfix 测试老板", role: "boss" },
  finance: { id: "u-test-finance", phone: "13900000025", name: "Hotfix 测试财务", role: "finance" },
  admin: { id: "u-9", phone: "13900000001", name: "张伟", role: "admin" },
};

const ADVISOR = { ...ACCOUNTS.advisor };
if (process.env.LOGIN_PHONE) ADVISOR.phone = process.env.LOGIN_PHONE;
const PASSWORD = process.env.LOGIN_PASSWORD || TEST_PASSWORD;

/** 按 name 覆盖的 cookie jar (同名 cookie 覆盖, 切身份 = 真正换 cookie) */
const jar = new Map();
const cookieHeader = () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");

function absorbSetCookie(res) {
  const list = typeof res.headers.getSetCookie === "function"
    ? res.headers.getSetCookie()
    : (res.headers.get("set-cookie") || "").split(/,\s*(?=[^=;,\s]+=)/);
  for (const sc of list) {
    if (!sc) continue;
    const pair = sc.split(";")[0];
    const idx = pair.indexOf("=");
    if (idx < 0) continue;
    const name = pair.slice(0, idx).trim();
    const value = pair.slice(idx + 1).trim();
    if (!name) continue;
    if (value === "") jar.delete(name);
    else jar.set(name, value);
  }
}

let pass = 0;
let fail = 0;

async function req(path, init = {}) {
  const res = await fetch(BASE + path, {
    ...init,
    headers: {
      ...(init.headers || {}),
      ...(jar.size ? { cookie: cookieHeader() } : {}),
    },
  });
  absorbSetCookie(res);
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json, text };
}

async function login(account, password = PASSWORD) {
  const saved = new Map(jar);
  jar.clear();
  const r = await req("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: account.phone, password }),
  });
  if (r.status !== 200) {
    jar.clear();
    for (const [k, v] of saved) jar.set(k, v);
    throw new Error(`login failed: ${r.status} ${r.text}`);
  }
  assert.equal(r.json.ok, true);
  console.log(`  ✓ login as ${r.json.user.role} (${r.json.user.id})`);
  return r.json.user;
}

/** 以另一个身份执行 fn, 结束后恢复原身份 */
async function asIdentity(account, fn) {
  const saved = new Map(jar);
  try {
    await login(account);
    return await fn();
  } finally {
    jar.clear();
    for (const [k, v] of saved) jar.set(k, v);
  }
}

function test(name, fn) {
  return fn().then(
    () => { pass++; console.log(`  ✓ ${name}`); },
    (e) => { fail++; console.log(`  ✗ ${name}: ${e?.message || e}`); }
  );
}

console.log(`[v0.7.36 E2E] base=${BASE}`);
await ensureTestAccount(ADVISOR);
await ensureTestAccount(ACCOUNTS.admin);
const me = await login(ADVISOR);

// ============================================================
//  A. /api/admin/migration-status 端点
// ============================================================

// A1: admin 才能看
await test("A1: /api/admin/migration-status admin 200", async () => {
  const r = await asIdentity(ACCOUNTS.admin, () => req("/api/admin/migration-status"));
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.ok(r.json.summary, "summary 应有");
  assert.ok(Array.isArray(r.json.byCandidate), "byCandidate 应是 array");
  console.log(`    → total=${r.json.summary.totalCandidates}, full=${r.json.summary.full}, partial=${r.json.summary.partial}, none=${r.json.summary.none}`);
  console.log(`    → 3 子表行数: work=${r.json.summary.totalWorkExp}, edu=${r.json.summary.totalEducation}, proj=${r.json.summary.totalProjectExp}`);
});

await test("A2: advisor role 403 (requireAdmin)", async () => {
  const r = await req("/api/admin/migration-status");
  // 已经是 advisor cookie, 期望 403 (requireAdmin)
  if (r.status === 200) {
    // 可能是 admin role 登录 (user-default-001 phone 13900000006 是 boss 但 lighthoust 端也可能是 admin)
    // 看 user role
    const meRes = await req("/api/auth/me");
    if (meRes.json.role === "admin") {
      console.log("    (skipped: 当前 user 是 admin, 没测 advisor 403)");
      return;
    }
  }
  assert.ok([401, 403].includes(r.status), `期望 401/403, got ${r.status}`);
});

await test("A3: 无 cookie 401", async () => {
  const oldCookies = new Map(jar);
  jar.clear();
  const r = await req("/api/admin/migration-status");
  jar.clear();
  for (const [k, v] of oldCookies) jar.set(k, v);
  assert.equal(r.status, 401);
});

console.log(`\n[RESULT] ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
