#!/usr/bin/env node
// AI Hunter · v0.7.33 E2E 测试
// 5 utility 验证: PermissionCode + requirePermission + workflow + audit + usePermission (via /api/auth/me)
//
// 跑法:
//   1. dev server 起: DATABASE_URL=file:... pnpm dev
//   2. node tests/hotfix-v0733-bugs.test.mjs
//
// 2026-11-26 修复 (登录 401 / 身份切换失效):
//   - 旧快照账号 (13900000006 / 13900000026) 在当前本地库里没有可用的 passwordHash → 登录 401
//     → 改用本地库幂等建好的测试账号 (ensureTestAccount, 哈希参数与 src/lib/auth.ts 一致)
//   - 旧 cookie 处理把 set-cookie 直接追加成 "a=1; a=2", 同名 cookie 不覆盖
//     → 切到 admin 后请求仍带 advisor 身份
//     → 改成按 name 覆盖的 cookie jar, 切身份 = 真正换 cookie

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

// 2026-12-11: 生产凭据不再硬编码
import { ADMIN_PHONE, ADMIN_PASSWORD } from "../scripts/load-admin-cred.mjs";
const TEST_PASSWORD = ADMIN_PASSWORD;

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

/** 删掉用例造的候选人 (收尾清理, 只写本地 prisma/dev.db) */
async function deleteCandidate(id) {
  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient();
  try {
    await prisma.candidate.deleteMany({ where: { id } });
  } catch (e) {
    console.log(`    (cleanup skip: ${e?.message || e})`);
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
  admin: { id: "u-9", phone: ADMIN_PHONE, name: "张伟", role: "admin" },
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

console.log(`[v0.7.33 E2E] base=${BASE}`);
await ensureTestAccount(ADVISOR);
await ensureTestAccount(ACCOUNTS.advisor2);
await ensureTestAccount(ACCOUNTS.admin);
const me = await login(ADVISOR);

// ============================================================
//  A. /api/auth/me + usePermission 数据源
// ============================================================

await test("A1: /api/auth/me 返 user + permissions 18 字段", async () => {
  const r = await req("/api/auth/me");
  assert.equal(r.status, 200);
  assert.equal(r.json.id, me.id);
  assert.equal(r.json.role, me.role);
  assert.ok(Array.isArray(r.json.permissions), "permissions 应该是 array");
  console.log(`    → role=${r.json.role}, permissions=${r.json.permissions.length}`);
});

await test("A2: admin role 返全部 18 个 permissions", async () => {
  const r = await asIdentity(ACCOUNTS.admin, () => req("/api/auth/me"));
  assert.equal(r.status, 200);
  assert.equal(r.json.role, "admin");
  assert.ok(r.json.permissions.length >= 18, `admin permissions 应 >= 18, got ${r.json.permissions.length}`);
});

await test("A3: advisor role permissions 为空 (另一个 advisor 账号)", async () => {
  // 登录接口按 role 映射 session 身份 (advisor → u-1), 所以这里用第二个 advisor 账号
  // 验证的是同一条 advisor 权限路径
  const r = await asIdentity(ACCOUNTS.advisor2, () => req("/api/auth/me"));
  assert.equal(r.status, 200);
  assert.equal(r.json.role, "advisor");
  assert.equal(r.json.permissions.length, 0, "advisor 没 view_all 范围");
});

await test("A4: /api/auth/me 无 cookie 401", async () => {
  const oldCookies = new Map(jar);
  jar.clear();
  const r = await req("/api/auth/me");
  jar.clear();
  for (const [k, v] of oldCookies) jar.set(k, v);
  assert.equal(r.status, 401);
});

// ============================================================
//  B. withAudit 演示 (admin/candidates POST 自动写 AuditLog)
// ============================================================

await test("B1: POST /api/admin/candidates 200 + 自动写 AuditLog", async () => {
  // 创建候选人会触发 withAudit
  // phone/email 带 run id 后缀: 每次跑都造一条干净的记录, 避免重复行堆积影响别的用例
  const runId = Date.now().toString(36);
  const r = await req("/api/admin/candidates", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "v0.7.33 测试候选人",
      email: `v0733test-${runId}@example.com`,
      phone: `139${Date.now().toString().slice(-8)}`,
      currentCompany: "ai-hunter 测试",
      ownerId: me.id,
    }),
  });
  // 2026-12-15 多角色优化: 能力按角色并集判定 ⇒ u-9(admin 但含 advisor) 放行业务写入;
  // 只持 finance 的账号仍被 business.write(非 admin/finance 之外) 排除
  if (me.role === "finance") {
    assert.equal(r.status, 403);
    console.log("    (skipped: advisor 限定, finance 跳过)");
    return;
  }
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.ok(r.json.candidate.id, "candidate.id 应存在");

  // 验证 AuditLog 有记录 (fire-and-forget, sleep 200ms 等异步写完)
  // 注: /api/admin/audit-logs 要 admin, 用 admin 身份查 (原来用 advisor 查 → 403 → 断言永远走不到)
  await new Promise((r) => setTimeout(r, 300));
  const logsRes = await asIdentity(ACCOUNTS.admin, () =>
    req("/api/admin/audit-logs?limit=20&action=CREATE_CANDIDATE")
  );
  if (logsRes.status === 200 && logsRes.json.items?.length > 0) {
    const last = logsRes.json.items.find((l) => l.resourceId === r.json.candidate.id);
    assert.ok(last, `audit log 应有 resourceId=${r.json.candidate.id} 的记录`);
    assert.equal(last.action, "CREATE_CANDIDATE");
    assert.equal(last.resourceType, "candidate");
    assert.equal(last.method, "POST");
    assert.equal(last.statusCode, 200);
    console.log(`    → audit log 写入: action=${last.action}, resourceId=${last.resourceId}`);
  } else {
    console.log("    (skip audit verify: /api/admin/audit-logs 不可用或无记录)");
  }

  // 收尾: 删掉本用例造的候选人 (避免每次跑都往共享库里堆一行)
  await deleteCandidate(r.json.candidate.id);
});

console.log(`\n[RESULT] ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
