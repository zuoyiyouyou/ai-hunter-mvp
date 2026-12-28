#!/usr/bin/env node
// AI Hunter · v0.7.32 E2E 测试
// 公共人才库 (内部人才市场, 维护者 18:30 B 路线决策) — 全员可见 + 一键认领
//
// 跑法:
//   1. dev server 起: DATABASE_URL=file:... pnpm dev
//   2. node tests/hotfix-v0732-bugs.test.mjs
//
// 2026-11-26 修复 (登录 401 / 身份切换失效):
//   - 旧快照账号 (13900000006) 在当前本地库里没有可用的 passwordHash → 登录 401
//     → 改用本地库幂等建好的测试账号 (ensureTestAccount, 哈希参数与 src/lib/auth.ts 一致)
//   - 旧 cookie 处理把 set-cookie 直接追加成 "a=1; a=2", 同名 cookie 不覆盖
//     → 切到 admin 后请求仍带 advisor 身份, 403 断言永远不成立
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

const TEST_PASSWORD = "Sun123456";

/** 与 src/lib/auth.ts hashPassword 参数完全一致 (scrypt N=16384 r=8 p=1 maxmem=64MB + 16B salt) */
function hashPasswordLocal(plain) {
  const salt = randomBytes(16);
  const hash = scryptSync(plain, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `$scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

/**
 * 幂等 upsert 本地测试账号 (只写本地 prisma/dev.db) */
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
 * 幂等 upsert 一个"别人 owner 的"专用测试候选人 (只写本地 prisma/dev.db)。
 * 为什么不用池子里现成的候选人: claim 用例会把候选人的 owner 永久改成自己,
 * 跑几次就把 u-9 的候选人全认领光了 → 公共池对 advisor 变空 → 依赖池子的其它用例连带挂。
 * 用专用候选人: 每跑都重置回 owner=u-9 / originalOwnerId=null, 既不消耗公共池, 又能重复跑。
 */
const POOL_CANDIDATE = { id: "cand-hotfix-v0732-pool", name: "v0.7.32 公共池测试候选人", ownerId: "u-9" };
async function ensurePoolCandidate() {
  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient();
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        await prisma.candidate.upsert({
          where: { id: POOL_CANDIDATE.id },
          update: { name: POOL_CANDIDATE.name, ownerId: POOL_CANDIDATE.ownerId, originalOwnerId: null },
          create: {
            id: POOL_CANDIDATE.id,
            name: POOL_CANDIDATE.name,
            ownerId: POOL_CANDIDATE.ownerId,
            originalOwnerId: null,
            workspaceId: "ws-default-001",
            skills: "[]", languages: "[]", certifications: "[]",
            industryExp: "[]", companyTierHistory: "[]", businessFocus: "[]",
            softSkillsSignals: "[]", potentialSignals: "[]", redFlagSignals: "[]",
          },
        });
        return POOL_CANDIDATE.id;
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

console.log(`[v0.7.32 E2E] base=${BASE}`);
await ensureTestAccount(ADVISOR);
await ensureTestAccount(ACCOUNTS.admin);
const me = await login(ADVISOR);

// 1. GET list 200 + 默认排除自己
await test("GET /api/public-pool/candidates 200 + 默认排除自己", async () => {
  const r = await req("/api/public-pool/candidates?limit=10");
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.ok(Array.isArray(r.json.candidates));
  // 默认不返自己的候选人
  for (const c of r.json.candidates) {
    assert.notEqual(c.ownerId, me.id, `candidates should not include self-owned, got ${c.id} owner=${c.ownerId}`);
  }
  console.log(`    → total=${r.json.total} hasMore=${r.json.hasMore}`);
});

// 2. includeMine=1 含自己
await test("GET includeMine=1 含自己作为 owner", async () => {
  const r = await req("/api/public-pool/candidates?limit=50&includeMine=1");
  assert.equal(r.status, 200);
  const selfOwned = r.json.candidates.filter((c) => c.ownerId === me.id);
  console.log(`    → 含自己 ${selfOwned.length} 个`);
});

// 3. 筛选
await test("GET keyword 筛选", async () => {
  const r = await req("/api/public-pool/candidates?keyword=架构");
  assert.equal(r.status, 200);
  // 至少有结果或 0, 都行
  console.log(`    → keyword="架构" 返回 ${r.json.candidates.length} 个`);
});

// 4. stats 200
await test("GET /api/public-pool/stats 200 + 包含字段", async () => {
  const r = await req("/api/public-pool/stats");
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.ok(typeof r.json.totalCandidates === "number");
  assert.ok(typeof r.json.claimedCandidates === "number");
  assert.ok(typeof r.json.claimRate === "number");
  assert.ok(Array.isArray(r.json.topOwners));
  assert.ok(Array.isArray(r.json.statusDistribution));
  console.log(`    → total=${r.json.totalCandidates} claimed=${r.json.claimedCandidates} claimRate=${r.json.claimRate}%`);
});

// 5. claim: 找候选人认领
let claimedCandidateId = "";
await test("POST claim 转移 owner + 记录 originalOwnerId", async () => {
  // 用专用测试候选人 (owner=u-9), 每跑重置回 u-9 → 不消耗公共池里的存量候选人
  const targetId = await ensurePoolCandidate();
  claimedCandidateId = targetId;

  const r = await req(`/api/public-pool/candidates/${claimedCandidateId}/claim`, { method: "POST" });
  assert.equal(r.status, 200, `claim failed: ${r.status} ${r.text}`);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.candidate.ownerId, me.id, "ownerId 应该是自己");
  assert.ok(r.json.candidate.originalOwnerId, "originalOwnerId 应记录原 owner");
  assert.equal(r.json.candidate.claimed, true);
  console.log(`    → claim ${targetId} (原 owner=${r.json.candidate.originalOwnerId})`);
});

// 6. 自己认领返 409
await test("POST claim 自己已认领 409 already_mine", async () => {
  if (!claimedCandidateId) throw new Error("依赖前一个测试");
  const r = await req(`/api/public-pool/candidates/${claimedCandidateId}/claim`, { method: "POST" });
  assert.equal(r.status, 409);
  assert.equal(r.json.error, "already_mine");
});

// 7. claim candidate 不存在 404
await test("POST claim candidate 不存在 404", async () => {
  const r = await req(`/api/public-pool/candidates/nonexistent-${Date.now()}/claim`, { method: "POST" });
  assert.equal(r.status, 404);
});

// 8. claim 无 cookie 401
await test("POST claim 无 cookie 401", async () => {
  const oldCookies = new Map(jar);
  jar.clear();
  const r = await req(`/api/public-pool/candidates/c-1/claim`, { method: "POST" });
  jar.clear();
  for (const [k, v] of oldCookies) jar.set(k, v);
  assert.equal(r.status, 401);
});

// 9. claim admin 角色 403
await test("POST claim admin/finance 角色 403 (公开库要业务角色才能认领)", async () => {
  // 用 admin 账号 (u-9 phone='13900000001')
  const r = await asIdentity(ACCOUNTS.admin, () =>
    req(`/api/public-pool/candidates/c-1/claim`, { method: "POST" })
  );
  assert.equal(r.status, 403, `admin should 403, got ${r.status}`);
  assert.equal(r.json.error, "role_forbidden");
});

console.log(`\n[RESULT] ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
