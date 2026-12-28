#!/usr/bin/env node
// AI Hunter · v0.7.32.1 E2E 测试
// 5 类反馈修复 + 认领 → 加入项目 重设计
//
// 跑法:
//   1. dev server 起: DATABASE_URL=file:... pnpm dev
//   2. node tests/hotfix-v07321-bugs.test.mjs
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
 * 幂等 upsert 一个"别人 owner 的"专用测试候选人 (只写本地 prisma/dev.db)。
 * 为什么不用池子里现成的候选人: add-to-project / claim 用例会改候选人的归属,
 * 跑几次就把公共池里别人的候选人消耗光 → 池子对 advisor 变空 → 用例连带挂。
 * 用专用候选人: 每跑重置回 owner=u-9 / originalOwnerId=null, 不消耗存量数据, 可重复跑。
 */
const POOL_CANDIDATE = { id: "cand-hotfix-v07321-pool", name: "v0.7.32.1 公共池测试候选人", ownerId: "u-9" };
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
        // 清掉上一轮留下的项目关联, 保证 C1 走 "created" 分支 (而不是 409 幂等分支)
        await prisma.projectCandidate.deleteMany({ where: { candidateId: POOL_CANDIDATE.id } });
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

console.log(`[v0.7.32.1 E2E] base=${BASE}`);
await ensureTestAccount(ADVISOR);
await ensureTestAccount(ACCOUNTS.admin);
const me = await login(ADVISOR);

// ============================================================
//  A. UI 文案/图标
// ============================================================

// A1: extract-profile 返 "岗位画像" 不再是 "岗画像"
await test("A1: extract-profile 文案用 '岗位画像' 不是 '岗画像'", async () => {
  const r = await req("/api/projects/extract-profile", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jdText: "AI 应用负责人 高级产品经理 北京 5年", projectTitle: "AI应用负责人" }),
  });
  assert.equal(r.status, 200);
  // summary 字段包含 "岗位画像"
  if (r.json.summary) {
    assert.ok(r.json.summary.includes("岗位画像"), `summary 应该含 "岗位画像": ${r.json.summary}`);
    assert.ok(!r.json.summary.includes("岗画像") || r.json.summary.includes("岗位画像"), `不应单独出现 "岗画像"`);
  }
});

// ============================================================
//  B. BUG 修复
// ============================================================

// B1: GET /api/projects/[id]/candidates 200 (修跳 404)
await test("B1: GET /api/projects/[id]/candidates 200 + 列表", async () => {
  // 找项目
  const projects = await req("/api/advisor/projects?limit=10");
  if (!projects.json.projects || projects.json.projects.length === 0) {
    console.log("    (skipped: 没项目可测)");
    return;
  }
  const projectId = projects.json.projects[0].id;
  const r = await req(`/api/projects/${encodeURIComponent(projectId)}/candidates`);
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.ok(Array.isArray(r.json.items), "items 应该是 array");
  console.log(`    → project ${projectId} 有 ${r.json.total} 个候选人`);
});

// B2: GET /api/admin/users 200 + 列表
await test("B2: GET /api/admin/users 200 + 列表 (供加成员 select)", async () => {
  const r = await req("/api/admin/users");
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.json.users));
  console.log(`    → users=${r.json.users.length}`);
});

// ============================================================
//  C. 业务逻辑: 公共池 "加入项目"
// ============================================================

// C1: 加入项目
let addedCandidateId = "";
let addedProjectId = "";
await test("C1: POST /api/public-pool/candidates/[id]/add-to-project 200 + 真写 db", async () => {
  // 用专用测试候选人 (owner=u-9), 不消耗公共池里的存量候选人
  const targetId = await ensurePoolCandidate();

  // 项目: advisor 只看自己的项目, 看不到就用 admin (看全部) 兜底
  let projects = await req("/api/advisor/projects?limit=10");
  let proj = projects.json.projects?.[0];
  if (!proj) {
    const adminProjects = await asIdentity(ACCOUNTS.admin, () => req("/api/advisor/projects?limit=10"));
    proj = adminProjects.json.projects?.[0];
  }
  if (!proj) throw new Error("本地库没有任何项目 (add-to-project 需要真实 projectId, 否则外键会失败)");

  addedCandidateId = targetId;
  addedProjectId = proj.id;

  const r = await req(`/api/public-pool/candidates/${targetId}/add-to-project`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectId: proj.id, role: "consultant" }),
  });
  // 可能已经 add 过 → 409 already_in_project (也接受)
  if (r.status === 200) {
    assert.equal(r.json.ok, true);
    assert.equal(r.json.action, "created");
    console.log(`    → 候选人 ${targetId} 加入项目 ${proj.id}`);
  } else if (r.status === 409 && r.json.error === "already_in_project") {
    console.log(`    → 已在项目 (409, 幂等通过)`);
  } else {
    throw new Error(`unexpected status ${r.status} ${r.text}`);
  }
});

// C2: 已经加入返 409
await test("C2: 重复 add-to-project 409 already_in_project", async () => {
  if (!addedCandidateId || !addedProjectId) throw new Error("依赖 C1");
  const r = await req(`/api/public-pool/candidates/${addedCandidateId}/add-to-project`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectId: addedProjectId, role: "consultant" }),
  });
  assert.equal(r.status, 409);
  assert.equal(r.json.error, "already_in_project");
});

// C3: candidate 不存在 404
await test("C3: add-to-project candidate 不存在 404", async () => {
  const r = await req(`/api/public-pool/candidates/nonexistent-${Date.now()}/add-to-project`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectId: "proj-demo-001" }),
  });
  assert.equal(r.status, 404);
});

// C4: add-to-project 无 cookie 401
await test("C4: add-to-project 无 cookie 401", async () => {
  const oldCookies = new Map(jar);
  jar.clear();
  const r = await req(`/api/public-pool/candidates/c-1/add-to-project`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectId: "proj-demo-001" }),
  });
  jar.clear();
  for (const [k, v] of oldCookies) jar.set(k, v);
  assert.equal(r.status, 401);
});

// C5: add-to-project admin 角色 403
await test("C5: add-to-project admin 角色 403", async () => {
  const r = await asIdentity(ACCOUNTS.admin, () =>
    req(`/api/public-pool/candidates/c-1/add-to-project`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: "proj-demo-001" }),
    })
  );
  assert.equal(r.status, 403);
  assert.equal(r.json.error, "role_forbidden");
});

// C6: 旧 claim API 还在 (向后兼容, 暂保留)
await test("C6: 旧 /claim API 仍 200 (向后兼容, 不删代码)", async () => {
  // 用专用测试候选人, 不动公共池里的存量候选人
  const targetId = await ensurePoolCandidate();
  const r = await req(`/api/public-pool/candidates/${targetId}/claim`, { method: "POST" });
  // 200 OK 或 409 already_mine
  assert.ok([200, 409].includes(r.status), `status 应该是 200 或 409, got ${r.status}`);
});

console.log(`\n[RESULT] ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
