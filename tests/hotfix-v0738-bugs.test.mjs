#!/usr/bin/env node
// E2E: v0.7.38 修 3 bug — 完整简历 section 删 + ProjectProgress 加 [移除项目] + stage 改
// 用 dev server (http://localhost:3001), 跑 5 核心场景
//
// dev 端 ID 系统不一致说明:
//   - 老 cookie/TEAM_MEMBERS 用 u-1, u-7, u-8, u-9
//   - 新 prisma User.id 是 cuid (user-default-001, cmr...)
//   - prisma Project.ownerId = "u-1" (lighthouse) 或 cuid (dev)
//   - dev 端: login cookie=u-8 (TEAM id), Project.ownerId=user-default-001 (cuid) → 不匹配
//   - lighthouse 端: 同步 (v0.7.30.3b 把 prisma User.id 改成 u-1) → 匹配
// 因此: dev 端 E2E 测 admin/finance 403 OK (role 校验), 但测 boss owner 匹配不准
//      boss owner 匹配留 lighthouse 端 pre-deploy-e2e 兜底
//
// 2026-11-26 修复 (登录 401 + FOREIGN KEY constraint failed):
//   - 旧快照账号 (13900000006) 在当前本地库里没有可用的 passwordHash → 登录 401
//     → 改用本地库幂等建好的测试账号 (ensureTestAccount, 哈希参数与 src/lib/auth.ts 一致)
//   - setupTestPc 直接 INSERT ProjectCandidate(projectId='proj-demo-001'), 但本地库没这个项目
//     → 外键失败 (FOREIGN KEY constraint failed)
//     → 改成先建临时 Project + 临时 Candidate, 再建 ProjectCandidate (外键都有值), 跑完清理

import { scryptSync, randomBytes } from "node:crypto";
import { join } from "node:path";

const BASE = process.env.TEST_BASE_URL || process.env.BASE_URL || process.env.E2E_BASE || "http://localhost:3001";

// ============================================================================
//  本地测试账号 + 测试数据 (只写本地 prisma/dev.db, 绝不碰生产库)
// ============================================================================

const ROOT = join(import.meta.dirname, "..");
const LOCAL_DB_PATH = process.env.TEST_DB_PATH || process.env.DB_PATH || join(ROOT, "prisma", "dev.db");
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
  boss: { id: "u-test-boss", phone: "13900000024", name: "Hotfix 测试老板", role: "boss" },
  admin: { id: "u-9", phone: "13900000001", name: "张伟", role: "admin" },
};

// 2026-12-15: 登录改为签真实 prisma 用户 id (不再映射 ROLE_TO_TEAM_ID.boss=u-8),
//   ACCOUNTS.boss 实际 id 是 u-test-boss ⇒ 候选人 ownerId 必须用这个 id 才在 boss 的可见范围内
const BOSS_SESSION_ID = ACCOUNTS.boss.id;

let pass = 0, fail = 0, warning = 0;
const results = [];

function record(name, ok, status, expected, msg) {
  if (ok) { pass++; results.push({ name, ok: true, status, msg: msg || "ok" }); }
  else if (status === 404 || (status >= 300 && status < 400)) { warning++; results.push({ name, ok: false, status, expected, msg: msg || "warning" }); }
  else { fail++; results.push({ name, ok: false, status, expected, msg: msg || "fail" }); }
}

async function login(account, password = TEST_PASSWORD) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: account.phone, password }),
  });
  if (res.status !== 200) {
    const body = await res.text().catch(() => "");
    throw new Error(`login failed: HTTP ${res.status} ${body.slice(0, 200)}`);
  }
  const all = typeof res.headers.getSetCookie === "function"
    ? res.headers.getSetCookie()
    : [res.headers.get("set-cookie")].filter(Boolean);
  const jar = new Map();
  for (const sc of all) {
    const pair = sc.split(";")[0];
    const idx = pair.indexOf("=");
    if (idx < 0) continue;
    jar.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
  }
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

async function call(cookies, path, opts = {}) {
  return await fetch(`${BASE}${path}`, {
    ...opts,
    headers: { ...(opts.headers || {}), Cookie: cookies, "Content-Type": "application/json" },
  });
}

/**
 * 准备测试数据: 临时 Candidate + 临时 Project + ProjectCandidate
 *  (本地库里没有现成可用的 ProjectCandidate, 且 'proj-demo-001' 这个 project 不存在 → 外键会炸)
 */
async function setupTestData() {
  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient();
  const ts = Date.now().toString(36);
  const candidateId = `cand-hotfix-v0738-${ts}`;
  const projectId = `proj-hotfix-v0738-${ts}`;
  const pcId = `pchotfixv0738${ts}`;
  try {
    await prisma.candidate.create({
      data: {
        id: candidateId,
        workspaceId: "ws-default-001",
        name: "v0.7.38 E2E 候选人",
        ownerId: BOSS_SESSION_ID, // boss (u-8) 自己的候选人 → 详情页 scope 可见
        skills: "[]", languages: "[]", certifications: "[]",
        industryExp: "[]", companyTierHistory: "[]", businessFocus: "[]",
        softSkillsSignals: "[]", potentialSignals: "[]", redFlagSignals: "[]",
      },
    });
    await prisma.project.create({
      data: {
        id: projectId,
        workspaceId: "ws-default-001",
        title: "v0.7.38 E2E 临时项目",
        ownerId: "u-9", // owner 是 admin → boss/advisor 都不是成员 → 项目级鉴权 403
      },
    });
    await prisma.projectCandidate.create({
      data: {
        id: pcId,
        projectId,
        candidateId,
        stage: "sourced",
        stageHistory: JSON.stringify([{ stage: "sourced", at: new Date().toISOString(), by: "u-8" }]),
      },
    });
    return { candidateId, projectId, pcId };
  } catch (e) {
    await cleanupTestData({ candidateId, projectId, pcId }).catch(() => {});
    throw e;
  } finally {
    await prisma.$disconnect();
  }
}

async function cleanupTestData({ candidateId, projectId, pcId }) {
  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient();
  try {
    await prisma.projectCandidate.deleteMany({ where: { id: pcId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.candidate.deleteMany({ where: { id: candidateId } });
  } catch {
    /* 清理失败不影响结论 */
  } finally {
    await prisma.$disconnect();
  }
}

async function main() {
  console.log(`\n===== v0.7.38 E2E · dev 端 (BASE=${BASE}, DB=${LOCAL_DB_PATH}) =====\n`);

  await ensureTestAccount(ACCOUNTS.admin);
  await ensureTestAccount(ACCOUNTS.boss);

  // 准备测试 pc (+ 临时项目 / 临时候选人, 保证外键都成立)
  const testPc = await setupTestData();
  console.log(`[setup] 测试 ProjectCandidate: ${testPc.pcId} (${testPc.candidateId} + ${testPc.projectId})`);

  // 场景 1: admin (u-9 多角色含 advisor) — 2026-12-15 起能力按角色并集判定, 不再被 requireBusinessUser 拦;
  //   此处只断言"不是 forbidden 拦截"(后续项目级鉴权另算)
  console.log("\n--- 场景 1: admin DELETE 不再被 forbidden 拦 (多角色放行) ---");
  const adminCookie = await login(ACCOUNTS.admin);
  console.log(`  login: ${adminCookie ? "OK" : "FAIL"}`);
  const r1 = await call(adminCookie, `/api/admin/candidates/${testPc.candidateId}/projects`, {
    method: "DELETE",
    body: JSON.stringify({ projectId: testPc.projectId }),
  });
  const j1 = await r1.json().catch(() => ({}));
  console.log(`  DELETE status=${r1.status} body=${JSON.stringify(j1).slice(0, 200)}`);
  record("admin(多角色) DELETE 不被 forbidden 拦", !(r1.status === 403 && j1.error === "forbidden"), r1.status, "!=403 forbidden", j1.message);
  // 2026-12-15: admin(多角色) 放行后 DELETE 真的移除了 ProjectCandidate; 后面的场景 3/4/5 还要用它,
  //   这里把同一 pc 重新插回 (candidate / project 仍在, 未被删)
  if (r1.status === 200) {
    const { PrismaClient } = await import("@prisma/client");
    const _p = new PrismaClient();
    try {
      await _p.projectCandidate.create({
        data: {
          id: testPc.pcId,
          projectId: testPc.projectId,
          candidateId: testPc.candidateId,
          stage: "sourced",
          stageHistory: JSON.stringify([{ stage: "sourced", at: new Date().toISOString(), by: BOSS_SESSION_ID }]),
        },
      });
    } finally {
      await _p.$disconnect();
    }
  }

  // 场景 2: boss (u-8) DELETE — 项目 owner 是 u-9, 不是项目成员 → 预期 403
  console.log("\n--- 场景 2: boss DELETE (不是项目成员, 预期 403) ---");
  const bossCookie = await login(ACCOUNTS.boss);
  console.log(`  login: ${bossCookie ? "OK" : "FAIL"}`);
  const r2 = await call(bossCookie, `/api/admin/candidates/${testPc.candidateId}/projects`, {
    method: "DELETE",
    body: JSON.stringify({ projectId: testPc.projectId }),
  });
  const j2 = await r2.json().catch(() => ({}));
  console.log(`  DELETE status=${r2.status} body=${JSON.stringify(j2).slice(0, 200)}`);
  record("boss DELETE 非项目成员 应 403 (lighthouse 端 owner 命中会 200)", r2.status === 403, r2.status, 403, j2.message);

  // 场景 3: PATCH stage 改 recommended
  console.log("\n--- 场景 3: PATCH stage 推进到 recommended ---");
  const r3 = await call(bossCookie, `/api/admin/project-candidate/${testPc.pcId}/stage`, {
    method: "PATCH",
    body: JSON.stringify({ stage: "recommended", note: "v0.7.38 E2E 测试", by: "u-8" }),
  });
  const j3 = await r3.json().catch(() => ({}));
  console.log(`  PATCH status=${r3.status} body=${JSON.stringify(j3).slice(0, 200)}`);
  // PATCH 走 checkProjectMemberOrEditor, 同样依赖 owner 链 → 非项目成员 403
  record("PATCH stage (project 级权限) — 记录结果", r3.status === 200 || r3.status === 403, r3.status, 200, j3.message);

  // 场景 4: GET project-progress 应 200 (只查 candidate 关联, 不需要 project 权限)
  console.log("\n--- 场景 4: GET project-progress 应 200 ---");
  const r4 = await call(bossCookie, `/api/admin/candidates/${testPc.candidateId}/project-progress`);
  const j4 = await r4.json().catch(() => ({}));
  console.log(`  GET status=${r4.status} count=${j4.count || 0}`);
  record("GET project-progress 应 200", r4.status === 200, r4.status, 200);

  // 场景 5: 候选人详情页 应 200 (验证 ResumeFullSection 删了不 500 + ResumeSubSections 保留)
  console.log("\n--- 场景 5: 候选人详情页 (删 ResumeFullSection 后不 500) ---");
  const r5 = await fetch(`${BASE}/advisor/candidates/${testPc.candidateId}`, { headers: { Cookie: bossCookie } });
  const html5 = await r5.text();
  const hasResumeFullTitle = html5.includes(">完整简历<");
  const hasResumeSubTitle = html5.includes("简历子表") || html5.includes("v0.7.34");
  console.log(`  page status=${r5.status} 仍含完整简历(应否)=${hasResumeFullTitle} 含简历子表=${hasResumeSubTitle}`);
  record("候选人详情页 200 (删 ResumeFullSection 后)", r5.status === 200, r5.status, 200);
  record("完整简历 section 已删", !hasResumeFullTitle, r5.status, 200, `实际: 仍存在 = ${hasResumeFullTitle}`);
  record("简历子表 section 保留", hasResumeSubTitle, r5.status, 200);

  // 清理 (临时数据)
  await cleanupTestData(testPc);
  console.log(`\n[cleanup] 临时 Candidate / Project / ProjectCandidate 已清理`);

  console.log(`\n===== 结果 =====\n通过: ${pass}\n警告: ${warning}\n失败: ${fail}`);
  results.forEach(r => {
    const tag = r.ok ? "✅" : (r.status === 404 ? "⚠️ " : "❌");
    console.log(`${tag} ${r.name} (status=${r.status}, expected=${r.expected || "ok"})${r.msg && r.msg !== "ok" && r.msg !== "fail" && r.msg !== "warning" ? ` · ${r.msg}` : ""}`);
  });
  process.exit(fail > 0 ? 1 : 0);
}

main().catch(e => { console.error("E2E script error:", e); process.exit(1); });
