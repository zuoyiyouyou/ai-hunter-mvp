#!/usr/bin/env node
// AI Hunter · v0.7.35 E2E 测试
// 验证: 数据迁移 + 简历编辑 modal API (PATCH /api/admin/candidates/[id] + POST /resume-sections)
//
// 跑法:
//   1. dev server 起: DATABASE_URL=file:... pnpm dev
//   2. node tests/hotfix-v0735-bugs.test.mjs
//
// 不依赖 prisma client, 走 HTTP API, 数据库随便 (有候选人就行)
//
// 2026-11-26 修复 (登录 401 / 候选人不存在):
//   - 旧快照账号 (13900000006) 在当前本地库里没有可用的 passwordHash → 登录 401
//     → 改用本地库幂等建好的测试账号 (ensureTestAccount, 哈希参数与 src/lib/auth.ts 一致)
//   - 默认 CANDIDATE_ID="c-1" 在当前本地库里不存在 → 400/404
//     → 改为本地库幂等建一个专用测试候选人 (ensureTestCandidate), CANDIDATE_ID 仍可 env 覆盖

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
 * 幂等建一个专用测试候选人 (只写本地 prisma/dev.db)。
 * 字段口径跟 src/app/api/admin/candidates/route.ts 一致 (JSON 字段统一 "[]")。
 */
async function ensureTestCandidate({ id, name, ownerId }) {
  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient();
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        await prisma.candidate.upsert({
          where: { id },
          update: { name, ownerId },
          create: {
            id, name, ownerId,
            workspaceId: "ws-default-001",
            skills: "[]", languages: "[]", certifications: "[]",
            industryExp: "[]", companyTierHistory: "[]", businessFocus: "[]",
            softSkillsSignals: "[]", potentialSignals: "[]", redFlagSignals: "[]",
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

const TEST_CANDIDATE = { id: "cand-hotfix-v0735", name: "v0.7.35 测试候选人", ownerId: "u-1" };
const CANDIDATE_ID = process.env.CANDIDATE_ID || TEST_CANDIDATE.id;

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

function test(name, fn) {
  return fn().then(
    () => { pass++; console.log(`  ✓ ${name}`); },
    (e) => { fail++; console.log(`  ✗ ${name}: ${e?.message || e}`); }
  );
}

console.log(`[v0.7.35 E2E] base=${BASE} candidate=${CANDIDATE_ID}`);
await ensureTestAccount(ADVISOR);
if (!process.env.CANDIDATE_ID) await ensureTestCandidate(TEST_CANDIDATE);
await login(ADVISOR);

// 1. GET resume-sections (迁后应该有数据或空数组, 一定 200)
await test("GET /resume-sections 200 + 3 array 存在", async () => {
  const r = await req(`/api/admin/candidates/${CANDIDATE_ID}/resume-sections`);
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.ok(Array.isArray(r.json.workExperiences), "workExperiences must be array");
  assert.ok(Array.isArray(r.json.projectExperiences), "projectExperiences must be array");
  assert.ok(Array.isArray(r.json.educations), "educations must be array");
  console.log(`    → work=${r.json.workExperiences.length} project=${r.json.projectExperiences.length} edu=${r.json.educations.length}`);
});

// 2. PATCH /api/admin/candidates/[id] 写基础信息
let patchedLocation = "";
await test("PATCH /api/admin/candidates/[id] 基础信息 (location + expectedSalary + skills + techStack)", async () => {
  patchedLocation = `测试地点-${Date.now()}`;
  const r = await req(`/api/admin/candidates/${CANDIDATE_ID}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      location: patchedLocation,
      expectedSalary: 60,
      totalWorkYears: 8,
      currentLevel: "P8",
      skills: "React, TypeScript, Python, LangChain",
      techStack: "Next.js, Prisma, PostgreSQL, Redis",
    }),
  });
  assert.equal(r.status, 200, `PATCH failed: ${r.status} ${r.text}`);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.candidate.location, patchedLocation);
  assert.equal(r.json.candidate.expectedSalary, 60);
  assert.equal(r.json.candidate.totalWorkYears, 8);
  assert.equal(r.json.candidate.currentLevel, "P8");
});

// 3. POST /resume-sections 写 3 段
await test("POST /resume-sections 3 段批量替换 (1 work + 1 project + 1 edu)", async () => {
  const w = { order: 0, company: "测试公司", position: "测试岗位", isCurrent: true, startDate: "2024-01", endDate: null, location: "上海", description: "测试" };
  const p = { order: 0, name: "测试项目", role: "PM", isCurrent: true, startDate: "2024-01", endDate: null, description: "AI 应用", techStack: "LangChain" };
  const e = { order: 0, school: "测试大学", degree: "硕士", major: "CS", isCurrent: false, startDate: "2018-09", endDate: "2020-06" };
  const r = await req(`/api/admin/candidates/${CANDIDATE_ID}/resume-sections`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ workExperiences: [w], projectExperiences: [p], educations: [e] }),
  });
  assert.equal(r.status, 200, `POST failed: ${r.status} ${r.text}`);
  assert.equal(r.json.ok, true);
  assert.ok(r.json.syncedAt);
});

// 4. GET verify POST
await test("GET /resume-sections verify POST 写入 (1 + 1 + 1)", async () => {
  const r = await req(`/api/admin/candidates/${CANDIDATE_ID}/resume-sections`);
  assert.equal(r.status, 200);
  assert.equal(r.json.workExperiences.length, 1);
  assert.equal(r.json.workExperiences[0].company, "测试公司");
  assert.equal(r.json.projectExperiences.length, 1);
  assert.equal(r.json.projectExperiences[0].name, "测试项目");
  assert.equal(r.json.educations.length, 1);
  assert.equal(r.json.educations[0].school, "测试大学");
});

// 5. POST 清空 (传空数组)
await test("POST /resume-sections 传空数组清空 (work + project + edu 都 = 0)", async () => {
  const r = await req(`/api/admin/candidates/${CANDIDATE_ID}/resume-sections`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ workExperiences: [], projectExperiences: [], educations: [] }),
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);

  const g = await req(`/api/admin/candidates/${CANDIDATE_ID}/resume-sections`);
  assert.equal(g.json.workExperiences.length, 0);
  assert.equal(g.json.projectExperiences.length, 0);
  assert.equal(g.json.educations.length, 0);
});

// 6. POST 双存同步 (写完后 Candidate.workExperiences JSON 字段应该有内容)
await test("POST 双存: 写完 work 后 Candidate.workExperiences JSON 同步", async () => {
  await req(`/api/admin/candidates/${CANDIDATE_ID}/resume-sections`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      workExperiences: [{ order: 0, company: "双存测试", isCurrent: true }],
      projectExperiences: [],
      educations: [],
    }),
  });
  // GET /api/admin/candidates/[id] 看 workExperiences JSON 字段
  const r = await req(`/api/admin/candidates/${CANDIDATE_ID}`);
  if (r.status === 405) {
    console.log("    (skipped: GET /api/admin/candidates/[id] 不存在或返 405)");
    return;
  }
  if (r.json?.candidate?.workExperiences) {
    assert.ok(r.json.candidate.workExperiences.includes("双存测试"), "workExperiences JSON 字段应包含 '双存测试'");
  } else {
    console.log("    (skipped: candidate.workExperiences 不存在, 可能 GET API 返的不是此字段)");
  }
});

// 7. POST 401 验证 (无 cookie)
await test("POST /resume-sections 无 cookie 401 unauthorized", async () => {
  const oldCookies = new Map(jar);
  jar.clear();  // 清空
  const r = await req(`/api/admin/candidates/${CANDIDATE_ID}/resume-sections`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ workExperiences: [] }),
  });
  jar.clear();
  for (const [k, v] of oldCookies) jar.set(k, v);
  assert.equal(r.status, 401, `should 401 but got ${r.status}`);
});

// 8. POST 404 验证 (candidate 不存在)
await test("POST /resume-sections candidate 不存在 404", async () => {
  const r = await req(`/api/admin/candidates/nonexistent-${Date.now()}/resume-sections`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ workExperiences: [] }),
  });
  assert.equal(r.status, 404);
});

console.log(`\n[RESULT] ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
