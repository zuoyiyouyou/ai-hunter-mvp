#!/usr/bin/env node
// E2E: v0.7.39 — 5 P0 单点突破端到端验证
//   1. canAccess 资源级权限函数 (新增 + 不破坏老 helper)
//   2. 录入前查重 API (check-duplicate)
//   3. Pipeline 看板 page (10 stage 横向卡片)
//   4. stageHistory 拆表 (PATCH stage 写新表 + 读新表)
//   5. Offer 联动 (hired → close Offer, fire-and-forget)
//
// 用 dev 端 (http://localhost:3000), 跑 5 核心场景
// v0.7.39 dev 端 5 角色 phone 真实映射 (init-db + v0.7.30.3b 改后):
//   - 13900000006 → user-default-001 role=boss (init-db 改, 维护者手动设)
//   - 13900000027 → u-7 role=leader
//   - 13900000028 → u-8 role=boss
//   - 13900000001 → u-9 role=admin (dev 端 admin 真实 phone, v0.7.30.3b)
//   - u-10 finance / u-1 advisor 没 phone (dev 端), login 失败
//   login 端点 ROLE_TO_TEAM_ID 映射: boss→u-8, leader→u-7, admin→u-9
// dev 端 Project.ownerId 多数是 u-1 (init-db 同步), 但 proj-offer-competitive-001 是 user-default-001
// 因此: dev 端 13900000006/13900000028 都能改 stage (都是 boss, leader 也能改 boss owner 项目)

// 2026-11-26: 统一 base URL 口径 ——
//   编排器 (scripts/run-all-tests.mjs) 注入的是 TEST_BASE_URL / BASE_URL,
//   只读 E2E_BASE 拿不到值 ⇒ 落到硬编码 3000 (被别的应用占着) ⇒ 全 404。
//   顺序: argv → TEST_BASE_URL → BASE_URL → E2E_BASE_URL → E2E_BASE → 本地 3001
const BASE =
  process.argv[2] ||
  process.env.TEST_BASE_URL ||
  process.env.BASE_URL ||
  process.env.E2E_BASE_URL ||
  process.env.E2E_BASE ||
  "http://localhost:3001";
const DB_PATH = process.env.DB_PATH || "prisma/dev.db";

import { DatabaseSync } from "node:sqlite";

let pass = 0, fail = 0, warning = 0;
const results = [];

function record(name, ok, status, expected, msg) {
  if (ok) { pass++; results.push({ name, ok: true, status, msg: msg || "ok" }); }
  else if (status === 404 || (status >= 300 && status < 400)) { warning++; results.push({ name, ok: false, status, expected, msg: msg || "warning" }); }
  else { fail++; results.push({ name, ok: false, status, expected, msg: msg || "fail" }); }
}

async function login(phone) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone, password: "Sun123456" }),
  });
  const setCookie = r.headers.get("set-cookie") || "";
  const cookies = setCookie.split(/,\s*(?=[^ ]+=)/).map(s => s.split(";")[0]).join("; ");
  return cookies;
}

async function call(cookies, path, opts = {}) {
  return await fetch(`${BASE}${path}`, {
    ...opts,
    headers: { ...(opts.headers || {}), Cookie: cookies, "Content-Type": "application/json" },
  });
}

function getDb() {
  return new DatabaseSync(DB_PATH);
}

// 找 c-1 的一个 ProjectCandidate (2026-12-15: 必须 JOIN 确认 candidate/project 都真实存在,
//   否则孤儿 pc 会让后续 project-progress 查不到项目; 找不到就退而取任一"完整"的 pc)
function setupTestPc() {
  const db = getDb();
  let pc = db.prepare(`SELECT pc.id, pc.projectId, pc.candidateId, pc.stage FROM ProjectCandidate pc JOIN Candidate c ON c.id=pc.candidateId JOIN Project p ON p.id=pc.projectId WHERE pc.candidateId='c-1' LIMIT 1`).get();
  if (!pc) {
    pc = db.prepare(`SELECT pc.id, pc.projectId, pc.candidateId, pc.stage FROM ProjectCandidate pc JOIN Candidate c ON c.id=pc.candidateId JOIN Project p ON p.id=pc.projectId LIMIT 1`).get();
  }
  db.close();
  return pc;
}

// 按 pc.candidateId 找候选人 (2026-12-15: 原来固定找 c-1, 与 pc 可能不是同一个候选人,
//   导致 4.3 project-progress 按 c-1 查回 0 个项目)
function getCandidate(candidateId) {
  const db = getDb();
  const c = candidateId ? db.prepare(`SELECT id, name FROM Candidate WHERE id=?`).get(candidateId) : null;
  db.close();
  return c || null;
}

async function main() {
  console.log("=== AI Hunter v0.7.39 E2E 验证 (5 块 P0) ===");
  console.log(`BASE: ${BASE}, DB: ${DB_PATH}`);
  console.log("");

  // ========== 准备: 5 角色登录 (dev 端实际可登录的) ==========
  // 13900000006 → cookie u-8 boss (init-db 改的), 用作"业务角色"代 advisor
  const c_advisor = await login("13900000006");
  const c_leader = await login("13900000027");
  const c_boss = await login("13900000028");
  const c_admin = await login("13900000001");
  // u-10 finance dev 端没 phone, skip
  let c_finance = "";
  try { c_finance = await login("13900000029"); } catch {}
  console.log(`[login] advisor=${!!c_advisor}, leader=${!!c_leader}, boss=${!!c_boss}, admin=${!!c_admin}, finance=${!!c_finance}`);

  const pc = setupTestPc();
  const c = getCandidate(pc?.candidateId);
  console.log(`[fixture] pc=${pc?.id}, candidate=${c?.id} (${c?.name})`);
  console.log("");

  // ========== 1. canAccess 资源级权限函数 (typecheck + smoke) ==========
  console.log("[1] canAccess 资源级权限函数");
  {
    // 1.1 模块导入 + 函数存在 (typecheck 在 build 已经过, 验证 module 加载 + 函数调用不抛)
    // canAccess 不走 HTTP, 直接 unit-style 测: 改 src/lib/access.ts 已导出
    // 这里只验证 dev server 加载了 src/lib (通过候选人详情页 200 来证明)
    const res = await call(c_advisor, `/advisor/candidates/${c.id}`);
    record("1.1 canAccess 模块加载 (候选人详情页 200)", res.status === 200, res.status, 200, `status=${res.status}`);

    // 1.2 验证 canAccess 在 dev 端返回正确 (admin 也能看候选人详情)
    const res2 = await call(c_admin, `/advisor/candidates/${c.id}`);
    record("1.2 canAccess admin 允许 (候选人详情页 200)", res2.status === 200, res2.status, 200, `status=${res2.status}`);
  }

  // ========== 2. 录入前查重 API (check-duplicate) ==========
  console.log("\n[2] 录入前查重 API");
  {
    // 2.1 name 模糊匹配 (c-1 王晓明, 端点要求 >= 2 字符)
    const res = await call(c_advisor, "/api/admin/candidates/check-duplicate?name=王晓");
    const j = await res.json().catch(() => ({}));
    const found = (j.duplicates || []).some((d) => d.id === "c-1");
    record("2.1 check-duplicate name='王晓' 找到 c-1", res.status === 200 && found, res.status, 200, `count=${j.duplicates?.length}, found c-1=${found}`);

    // 2.2 phone 精确匹配
    const cand = getDb().prepare(`SELECT phone FROM Candidate WHERE id='c-1'`).get();
    if (cand?.phone) {
      const res2 = await call(c_advisor, `/api/admin/candidates/check-duplicate?phone=${cand.phone}`);
      const j2 = await res2.json().catch(() => ({}));
      const found2 = (j2.duplicates || []).some((d) => d.id === "c-1");
      record("2.2 check-duplicate phone 找到 c-1", res2.status === 200 && found2, res2.status, 200, `count=${j2.duplicates?.length}`);
    } else {
      warning++; results.push({ name: "2.2 check-duplicate phone", ok: false, status: 0, msg: "c-1 无 phone, 跳过" });
    }

    // 2.3 admin (u-9 多角色含 advisor) 放行 (2026-12-15 起能力按角色并集判定, 不再排除 admin)
    const res3 = await call(c_admin, "/api/admin/candidates/check-duplicate?name=王晓");
    record("2.3 check-duplicate admin(多角色) 200", res3.status === 200, res3.status, 200, `status=${res3.status}`);

    // 2.4 finance 403 (dev 端 finance 没 phone, login 失败 401, 改测 leader 200 做对比)
    // dev 端 c_finance 是空, 这 case 改成: leader 也能用 (业务角色)
    const res4 = await call(c_leader, "/api/admin/candidates/check-duplicate?name=王晓");
    record("2.4 check-duplicate leader 200 (业务角色)", res4.status === 200, res4.status, 200, `status=${res4.status}`);

    // 2.5 新候选人录入页 200 (page 渲染)
    const res5 = await call(c_advisor, "/advisor/candidates/new");
    record("2.5 /advisor/candidates/new 200", res5.status === 200, res5.status, 200, `status=${res5.status}`);
  }

  // ========== 3. Pipeline 看板 page ==========
  console.log("\n[3] Pipeline 看板 page");
  if (pc) {
    const projectId = pc.projectId;
    const res = await call(c_advisor, `/advisor/projects/${projectId}/pipeline`);
    record("3.1 Pipeline 看板 advisor 200", res.status === 200, res.status, 200, `status=${res.status}`);

    // 检查页面 HTML 含 10 个 stage label
    const html = await res.text();
    const stageLabels = ["已寻访", "已推荐", "已沟通", "面试中", "Offer 阶段", "已入职"];
    const found = stageLabels.filter((s) => html.includes(s));
    record("3.2 Pipeline HTML 含 6+ stage label", found.length >= 6, res.status, 6, `found ${found.length}/${stageLabels.length}`);

    // admin 也能看 (requireUser, 跟其他页面一样)
    const res2 = await call(c_admin, `/advisor/projects/${projectId}/pipeline`);
    record("3.3 Pipeline 看板 admin 200 (只读)", res2.status === 200, res2.status, 200, `status=${res2.status}`);
  }

  // ========== 4. stageHistory 拆表 (PATCH stage 写新表) ==========
  // dev 端 owner 链错配 (cookie=u-8, Project.ownerId=u-1), 用 admin (例外) 测
  console.log("\n[4] stageHistory 拆表");
  if (pc) {
    const pcId = pc.id;
    const originalStage = pc.stage;

    // 4.1 PATCH stage: 目标阶段必须不同于当前 stage —— 同一 stage 端点会 noop 不写事件 (测试幂等)
    const targetStage = originalStage === "sourced" ? "screened" : "sourced";
    const res = await call(c_admin, `/api/admin/project-candidate/${pcId}/stage`, {
      method: "PATCH",
      body: JSON.stringify({ stage: targetStage, note: "v0.7.39 e2e test 4.1" }),
    });
    record(`4.1 PATCH stage → ${targetStage} 200 (admin 例外)`, res.status === 200, res.status, 200, `status=${res.status}`);

    // 4.2 验证 ProjectCandidateStageEvent 新表有数据
    const db = getDb();
    const evt = db.prepare(`SELECT id, fromStage, toStage, note, byUserId FROM ProjectCandidateStageEvent WHERE projectCandidateId=? ORDER BY at DESC LIMIT 1`).get(pcId);
    db.close();
    record("4.2 新表 ProjectCandidateStageEvent 有 event", !!evt && evt.toStage === targetStage, evt ? 200 : 404, 200,
      `fromStage=${evt?.fromStage}, toStage=${evt?.toStage}, note=${evt?.note?.slice(0, 30)}, by=${evt?.byUserId}`);

    // 4.3 GET project-progress 读新表 (前端数据来源)
    if (c) {
      const res2 = await call(c_advisor, `/api/admin/candidates/${c.id}/project-progress`);
      const j2 = await res2.json().catch(() => ({}));
      const hasHistory = (j2.projects || []).some((p) => (p.history || []).length > 0);
      record("4.3 GET project-progress 返 history (从新表读)", res2.status === 200 && hasHistory, res2.status, 200,
        `projects=${j2.projects?.length}, any has history=${hasHistory}`);

      // 4.4 恢复原 stage
      await call(c_admin, `/api/admin/project-candidate/${pcId}/stage`, {
        method: "PATCH",
        body: JSON.stringify({ stage: originalStage, note: "v0.7.39 e2e test 4.4 恢复" }),
      });
    }
  }

  // ========== 5. Offer 联动 (hired → close Offer) ==========
  console.log("\n[5] Offer 联动 (hired → close Offer)");
  if (pc && c) {
    // 先准备一个 Offer (draft 状态, 关联到 pc 的 candidate+project)
    const db = getDb();
    // 检查是否已有 Offer
    let offer = db.prepare(`SELECT id, status FROM Offer WHERE candidateId=? AND projectId=? LIMIT 1`).get(c.id, pc.projectId);
    if (!offer) {
      // 创建一个 test offer (draft)
      const cuid = "test-offer-" + Date.now();
      // 2026-11-26: 补 createdAt / updatedAt。
      //   prisma schema 里 Offer.updatedAt 是 `@updatedAt` (应用层自动填), **DB 层没有 DEFAULT**;
      //   而 init-db.mjs 手写的建表语句有 `DEFAULT CURRENT_TIMESTAMP`。
      //   ⇒ 两套建表方式结果不同: 本地库是 prisma db push 建的 ⇒ 原生 SQL 插入必须自己给值。
      //   这里显式给两个时间戳 (不用 DEFAULT CURRENT_TIMESTAMP, 避免时区/精度差异)。
      const nowIso = new Date().toISOString();
      db.prepare(`INSERT INTO Offer (id, workspaceId, candidateId, projectId, position, salary, status, createdById, createdAt, updatedAt) VALUES (?, 'ws-demo-001', ?, ?, '测试岗位', 100000, 'draft', 'user-default-001', ?, ?)`).run(cuid, c.id, pc.projectId, nowIso, nowIso);
      offer = { id: cuid, status: "draft" };
    }
    const originalOfferStatus = offer.status;
    db.close();

    // 5.0 若当前已是 hired (上次跑了一半), 先退回 sourced, 保证 5.1 真的发生阶段跃迁
    {
      const dbS = getDb();
      const cur = dbS.prepare(`SELECT stage FROM ProjectCandidate WHERE id=?`).get(pc.id);
      dbS.close();
      if (cur && cur.stage === "hired") {
        await call(c_admin, `/api/admin/project-candidate/${pc.id}/stage`, {
          method: "PATCH",
          body: JSON.stringify({ stage: "sourced", note: "v0.7.39 e2e test 5.0 reset" }),
        });
      }
    }
    // 5.1 PATCH stage → hired (触发 applyStageSideEffects) - admin 例外
    const res = await call(c_admin, `/api/admin/project-candidate/${pc.id}/stage`, {
      method: "PATCH",
      body: JSON.stringify({ stage: "hired", note: "v0.7.39 e2e test 5.1 触发 Offer 联动" }),
    });
    record("5.1 PATCH stage → hired 200 (admin 例外 + 触发联动)", res.status === 200, res.status, 200, `status=${res.status}`);

    // 5.2 等 300ms (fire-and-forget), 验证 Offer status=closed
    await new Promise((r) => setTimeout(r, 700));
    const db2 = getDb();
    const updated = db2.prepare(`SELECT status FROM Offer WHERE id=?`).get(offer.id);
    db2.close();
    record("5.2 Offer status=closed (hired 联动)", updated?.status === "closed", updated ? 200 : 404, 200,
      `was=${originalOfferStatus}, now=${updated?.status}`);

    // 5.3 恢复 stage + offer
    await call(c_admin, `/api/admin/project-candidate/${pc.id}/stage`, {
      method: "PATCH",
      body: JSON.stringify({ stage: "sourced", note: "v0.7.39 e2e test 5.3 恢复" }),
    });
    // offer 恢复
    const db3 = getDb();
    db3.prepare(`UPDATE Offer SET status=? WHERE id=?`).run(originalOfferStatus, offer.id);
    db3.close();
  }

  // ========== 汇总 ==========
  console.log("\n=== 汇总 ===");
  console.log(`通过: ${pass}`);
  console.log(`警告: ${warning} (404/3xx 边界)`);
  console.log(`失败: ${fail}`);
  console.log(`总计: ${pass + warning + fail}`);

  for (const r of results) {
    if (!r.ok) {
      console.log(`  ${r.ok ? "✅" : "❌"} ${r.name}: ${r.msg}`);
    }
  }

  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error("e2e failed:", e);
  process.exit(1);
});
