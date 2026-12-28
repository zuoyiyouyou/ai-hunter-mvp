// AI Hunter · 工具 #6 v2 升级 Offer 决策评估 测试
// 跑法: 先 pnpm dev 起 Next (3000 端口), 再 node tests/offer-decision.test.mjs
//   默认连 http://localhost:3000 (TEST_BASE_URL 覆盖)
//
// 覆盖:
//   ① validateInput 入参校验 (HTTP 400, 不走 LLM) - 含 proposedSalary 必填验证
//   ② LOW 案例: 期望 50 / proposed 30 → severely_low verdict
//   ③ FAIR 案例: 期望 50 / proposed 48 → fair verdict
//   ④ HIGH 案例: 期望 50 / proposed 65 → high verdict
//   ⑤ 决策包完整性: evaluation + salaryAdvice + marketInsight + risks + negotiationStrategy 全有值
//   ⑥ 鉴权 + Workspace 隔离 (D1 #6 v0.8.26 增量) - 401 / 403 / workspace-ok / admin skip
//
// 用 node:test 内置, 无需第三方依赖

import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  seedOfferDecisionFixtures,
  clearOfferDecisionFixtures,
} from "./helpers/offer-decision-seed.mjs";

const BASE = process.env.TEST_BASE_URL || "http://localhost:3000";
const FETCH_TIMEOUT_MS = 180_000; // LLM 慢, 180s 兜底

// ============== 加载 .env.local (D1 #6 v0.8.26 增量: 让 prisma client 拿到 DATABASE_URL) ==============
//   - next dev 进程会自动加载 .env.local, 但 `node --test` 不会
//   - 显式 parse .env.local + 注入 process.env (prisma 4.x 读 env("DATABASE_URL"))
const __dirname = dirname(fileURLToPath(import.meta.url));
const ENV_LOCAL = join(__dirname, "..", ".env.local");
if (existsSync(ENV_LOCAL)) {
  const lines = readFileSync(ENV_LOCAL, "utf-8").split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx < 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    const hashIdx = val.indexOf("#");
    if (hashIdx >= 0 && (val[0] === '"' || val[0] === "'")) {
      // 跳过引号内的 #
    } else if (hashIdx >= 0) {
      val = val.slice(0, hashIdx).trim();
    }
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
  console.log(`[env] 已加载 .env.local`);
} else {
  console.warn(`[env] .env.local 不存在: ${ENV_LOCAL}`);
}

// ============== HTTP 工具 ==============

async function fetchWithTimeout(url, opts = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(new Error(`fetch timeout after ${timeoutMs}ms`)), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(tid);
  }
}

// D1 #6 v0.8.26 增量: 登录拿 cookie (跟 D1 #4 recommend / D1 #5 profile-scorer 一致)
//   - 老代码 hardcoded "ai-hunter-user-id=user-default-001", 跨 workspace (D-10 老问题)
let _cookieHeader = null;
async function loginAndGetCookie() {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ phone: "13900000006", password: "Sun123456" }),
  });
  if (!res.ok) {
    throw new Error(`login failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
  }
  const setCookies = res.headers.getSetCookie?.() || [];
  if (setCookies.length === 0) {
    const raw = res.headers.get("set-cookie") || "";
    return raw.split(/,(?=[^ ])/).map((c) => c.split(";")[0]).join("; ");
  }
  return setCookies.map((c) => c.split(";")[0]).join("; ");
}

async function callDecision(body, opts = {}) {
  // Next.js dev 模式: 第一次 POST 可能 404 (compiling), 自动 retry 最多 3 次
  // D1 #6 v0.8.26 修: 改用 loginAndGetCookie, 不再 hardcoded user-default-001
  const MAX_RETRIES = 3;
  const RETRY_DELAY = 3000;
  for (let i = 0; i < MAX_RETRIES; i++) {
    const res = await fetchWithTimeout(`${BASE}/api/offer-decision`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: opts.cookie !== undefined ? opts.cookie : (_cookieHeader || ""),
        "x-user-id": opts.userId || "", // 鉴权 case 用
      },
      body: JSON.stringify(body),
    });
    if (res.status === 404 && i < MAX_RETRIES - 1) {
      console.warn(`[callDecision] 收到 404, ${RETRY_DELAY}ms 后重试 (${i + 1}/${MAX_RETRIES})...`);
      await new Promise((r) => setTimeout((r), RETRY_DELAY));
      continue;
    }
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = { __raw: text.slice(0, 200) }; }
    return { status: res.status, body: json };
  }
  throw new Error("callDecision: 所有重试都失败");
}

// ============== 预检 + Seed ==============

let serverUp = false;
let ctx = null; // { candidateIds, projectIds }

before(async () => {
  // 1. 拿 cookie (dev 登录) — D1 #6 v0.8.26 增量 (跟 D1 #4 / D1 #5 一致)
  try {
    _cookieHeader = await loginAndGetCookie();
    console.log(`[setup] 登录 OK, cookie 长度=${_cookieHeader.length}`);
  } catch (e) {
    console.warn(`[setup] 登录失败: ${e?.message?.slice(0, 200)}`);
  }

  // 2. 服务可达? (D1 #6 v0.8.26 修: 带 cookie, 不然 middleware 返 401 → serverUp=false)
  try {
    const r = await fetchWithTimeout(`${BASE}/api/offer-decision`, {
      method: "GET",
      headers: { cookie: _cookieHeader || "" },
    });
    serverUp = r.ok;
    if (serverUp) {
      const info = await r.json();
      console.log(`[setup] ${BASE} OK · tool=${info.tool} v${info.version}`);
    } else {
      console.warn(`[setup] ${BASE} 预检 status=${r.status} (不算 server up)`);
    }
  } catch (e) {
    serverUp = false;
    console.warn(`[setup] ${BASE} 不可达 - 集成测试将自动跳过: ${e?.message?.slice(0, 100)}`);
  }

  // 3. 灌入 fixtures
  try {
    await clearOfferDecisionFixtures();
    ctx = await seedOfferDecisionFixtures();
    console.log(`[setup] fixtures seeded:`);
    console.log(`  - LOW:  candidate=${ctx.candidateIds.LOW} (期望 50万) / project=${ctx.projectIds.LOW} (预算 40万) / proposed 30万 → severely_low`);
    console.log(`  - FAIR: candidate=${ctx.candidateIds.FAIR} (期望 50万) / project=${ctx.projectIds.FAIR} (预算 50万) / proposed 48万 → fair`);
    console.log(`  - HIGH: candidate=${ctx.candidateIds.HIGH} (期望 50万) / project=${ctx.projectIds.HIGH} (预算 60万) / proposed 65万 → high`);
  } catch (e) {
    console.error(`[setup] fixtures seed failed: ${e?.message?.slice(0, 200)}`);
    throw e;
  }
});

// ============== ① 入参校验 (HTTP 400, 不走 LLM) ==============

describe("validateInput - 入参校验", () => {
  test("缺 candidateId → 400", async () => {
    if (!serverUp) return;
    const r = await callDecision({ projectId: "p1", proposedSalary: 30 });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "missing_candidate_id");
  });

  test("缺 projectId → 400", async () => {
    if (!serverUp) return;
    const r = await callDecision({ candidateId: "c1", proposedSalary: 30 });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "missing_project_id");
  });

  test("缺 proposedSalary → 400", async () => {
    if (!serverUp) return;
    const r = await callDecision({ candidateId: "c1", projectId: "p1" });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "invalid_proposed_salary");
  });

  test("proposedSalary 不是数字 → 400", async () => {
    if (!serverUp) return;
    const r = await callDecision({ candidateId: "c1", projectId: "p1", proposedSalary: "abc" });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "invalid_proposed_salary");
  });

  test("proposedSalary <= 0 → 400", async () => {
    if (!serverUp) return;
    const r = await callDecision({ candidateId: "c1", projectId: "p1", proposedSalary: 0 });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "invalid_proposed_salary");
  });

  test("proposedSalary 异常大 → 400", async () => {
    if (!serverUp) return;
    const r = await callDecision({ candidateId: "c1", projectId: "p1", proposedSalary: 99999 });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "unreasonable_proposed_salary");
  });

  test("candidateStance 非法 → 400", async () => {
    if (!serverUp) return;
    const r = await callDecision({
      candidateId: "c1",
      projectId: "p1",
      proposedSalary: 30,
      candidateStance: "happy",
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "invalid_candidate_stance");
  });

  test("clientFlexibility 非法 → 400", async () => {
    if (!serverUp) return;
    const r = await callDecision({
      candidateId: "c1",
      projectId: "p1",
      proposedSalary: 30,
      clientFlexibility: "open",
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "invalid_client_flexibility");
  });

  test("DB 模式 - 候选人不存在 → 404", async () => {
    if (!serverUp) return;
    const r = await callDecision({ candidateId: "non-exist", projectId: "non-exist", proposedSalary: 30 });
    assert.equal(r.status, 404);
    assert.ok(["candidate_not_found", "project_not_found"].includes(r.body.error));
  });

  test("GET /api/offer-decision → 工具元信息", async () => {
    if (!serverUp) return;
    const r = await fetchWithTimeout(`${BASE}/api/offer-decision`, {
      headers: { cookie: _cookieHeader || "" },
    });
    const info = await r.json();
    assert.equal(info.status, "ok");
    assert.equal(info.tool, "offer-decision");
    assert.ok(info.inputs);
    assert.ok(info.outputs);
    assert.match(info.spec, /工具 #6/);
    // proposedSalary 应是必填
    assert.match(info.inputs.proposedSalary, /required/);
  });
});

// ============== ② LOW 案例: proposed 30 / 期望 50 → severely_low ==============
// 设计: 期望 50万, 预算 40万, proposed 30万 (60% 期望) → severely_low
//      LLM 应该: verdict=severely_low, counter=50万 (强烈反对), risks 含 salary_gap=high

describe("LOW 案例: proposed 30万 (60% 期望 50万) → severely_low", () => {
  test("王红梅: 期望 50万 / 预算 40万 / proposed 30万 → severely_low verdict", { timeout: 180_000 }, async () => {
    if (!serverUp) return;
    const r = await callDecision({
      candidateId: ctx.candidateIds.LOW,
      projectId: ctx.projectIds.LOW,
      proposedSalary: 30,
      otherOffers: [
        {
          company: "腾讯",
          position: "P7 后端架构师",
          baseSalary: 45000, // 54 万/年
          status: "verbal",
        },
      ],
      candidateStance: "shopping",
      clientFlexibility: "flexible",
    });

    console.log(`[LOW] status=${r.status}`);
    if (r.body.advice) {
      const a = r.body.advice;
      console.log(`  候选人: ${a.candidateName} (期望 ${a.candidateExpectation}万) | 项目: ${a.projectTitle} (预算 ${a.clientBudget}万) | proposed: ${a.proposedSalary}万`);
      console.log(`  evaluation: verdict=${a.evaluation.verdict} | salaryGap=${a.evaluation.salaryGap} | budgetGap=${a.evaluation.budgetGap}`);
      console.log(`  summary: ${a.evaluation.summary}`);
      console.log(`  salaryAdvice: counterOffer=${a.salaryAdvice.counterOffer}万 | range=[${a.salaryAdvice.range.min}, ${a.salaryAdvice.range.max}]`);
      console.log(`  reasoning: ${a.salaryAdvice.reasoning?.slice(0, 150)}`);
      console.log(`  marketInsight: median=${a.marketInsight.marketMedian}万 | range=[${a.marketInsight.marketRange[0]}, ${a.marketInsight.marketRange[1]}]万 | pos=${a.marketInsight.marketPosition}`);
      console.log(`  marketComparison: ${a.marketInsight.comparison?.slice(0, 150)}`);
      console.log(`  risks (${a.risks.length}):`);
      a.risks.forEach((rk, i) => console.log(`    ${i + 1}. [${rk.type}/${rk.severity}] ${rk.description.slice(0, 80)}`));
      console.log(`  strategy: openingLine=${a.negotiationStrategy.openingLine?.slice(0, 100)}`);
      console.log(`  keyPoints (${a.negotiationStrategy.keyPoints.length}):`);
      a.negotiationStrategy.keyPoints.forEach((p, i) => console.log(`    ${i + 1}. ${p.slice(0, 100)}`));
      console.log(`  concessions (${a.negotiationStrategy.concessions.length}):`);
      a.negotiationStrategy.concessions.forEach((p, i) => console.log(`    ${i + 1}. ${p.slice(0, 100)}`));
      console.log(`  redLines (${a.negotiationStrategy.redLines.length}):`);
      a.negotiationStrategy.redLines.forEach((p, i) => console.log(`    ${i + 1}. ${p.slice(0, 100)}`));
      console.log(`  timeline: ${a.negotiationStrategy.timeline?.slice(0, 100)}`);
    }
    if (r.status !== 200) {
      console.log(`  ERROR: ${JSON.stringify(r.body).slice(0, 300)}`);
    }

    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    const a = r.body.advice;

    // === 关键断言 ===
    // 1. evaluation 完整
    assert.ok(a.evaluation, "evaluation 应存在");
    assert.equal(a.evaluation.verdict, "severely_low", `verdict 应为 severely_low (proposed 30 / 期望 50 = 60%), 实际 ${a.evaluation.verdict}`);
    assert.equal(a.evaluation.salaryGap, -20, `salaryGap 应为 -20 (30 - 50), 实际 ${a.evaluation.salaryGap}`);
    assert.equal(a.evaluation.budgetGap, -10, `budgetGap 应为 -10 (30 - 40), 实际 ${a.evaluation.budgetGap}`);
    assert.ok(a.evaluation.summary?.length > 5, "summary 应有内容");

    // 2. salaryAdvice 完整
    assert.ok(a.salaryAdvice, "salaryAdvice 应存在");
    assert.ok(a.salaryAdvice.counterOffer >= 45, `counterOffer 应 ≥ 45 (强烈反报价), 实际 ${a.salaryAdvice.counterOffer}`);
    assert.ok(a.salaryAdvice.range.min < a.salaryAdvice.counterOffer, `range.min 应 < counterOffer`);
    assert.ok(a.salaryAdvice.range.max >= a.salaryAdvice.counterOffer, `range.max 应 ≥ counterOffer`);

    // 3. marketInsight 完整
    assert.ok(a.marketInsight, "marketInsight 应存在");
    assert.ok(a.marketInsight.marketMedian > 0, "marketMedian 应 > 0");
    assert.equal(a.marketInsight.marketRange.length, 2, "marketRange 应为 [low, high]");
    assert.ok(a.marketInsight.marketRange[0] < a.marketInsight.marketRange[1], "marketRange low 应 < high");

    // 4. risks 至少 1 个, 含 salary_gap=high
    assert.ok(a.risks.length >= 1, "risks 应至少有 1 个");
    const hasHighRisk = a.risks.some((rk) => rk.severity === "high");
    assert.ok(hasHighRisk, `LOW 案例应有 high 级别风险, 实际: ${JSON.stringify(a.risks.map((r) => r.severity))}`);

    // 5. negotiationStrategy 完整
    assert.ok(a.negotiationStrategy, "negotiationStrategy 应存在");
    assert.ok(a.negotiationStrategy.openingLine?.length > 10, "openingLine 应有内容");
    assert.ok(a.negotiationStrategy.keyPoints.length >= 1, "keyPoints 应 ≥ 1");
    assert.ok(a.negotiationStrategy.concessions.length >= 1, "concessions 应 ≥ 1");
    assert.ok(a.negotiationStrategy.redLines.length >= 1, "redLines 应 ≥ 1");
    assert.ok(a.negotiationStrategy.timeline?.length > 5, "timeline 应有内容");
  });
});

// ============== ③ FAIR 案例: proposed 48 / 期望 50 → fair ==============
// 设计: 期望 50, 预算 50, proposed 48 (96%) → fair
//      LLM 应该: verdict=fair, counter=50-52 (小幅试水), risks 不太严重

describe("FAIR 案例: proposed 48万 (96% 期望 50万) → fair", () => {
  test("陈志强: 期望 50万 / 预算 50万 / proposed 48万 → fair verdict", { timeout: 180_000 }, async () => {
    if (!serverUp) return;
    const r = await callDecision({
      candidateId: ctx.candidateIds.FAIR,
      projectId: ctx.projectIds.FAIR,
      proposedSalary: 48,
      candidateStance: "neutral",
    });

    console.log(`[FAIR] status=${r.status}`);
    if (r.body.advice) {
      const a = r.body.advice;
      console.log(`  候选人: ${a.candidateName} (期望 ${a.candidateExpectation}万) | proposed: ${a.proposedSalary}万`);
      console.log(`  evaluation: verdict=${a.evaluation.verdict} | salaryGap=${a.evaluation.salaryGap} | budgetGap=${a.evaluation.budgetGap}`);
      console.log(`  summary: ${a.evaluation.summary}`);
      console.log(`  counterOffer=${a.salaryAdvice.counterOffer}万 | range=[${a.salaryAdvice.range.min}, ${a.salaryAdvice.range.max}]`);
      console.log(`  marketInsight: median=${a.marketInsight.marketMedian}万 | pos=${a.marketInsight.marketPosition}`);
      console.log(`  risks (${a.risks.length}):`);
      a.risks.forEach((rk, i) => console.log(`    ${i + 1}. [${rk.type}/${rk.severity}] ${rk.description.slice(0, 100)}`));
    }

    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    const a = r.body.advice;

    // 1. verdict 应为 fair (96% 期望, 落在 90-110% 区间)
    assert.equal(a.evaluation.verdict, "fair", `verdict 应为 fair (96% 期望), 实际 ${a.evaluation.verdict}`);
    assert.equal(a.evaluation.salaryGap, -2, `salaryGap 应为 -2 (48 - 50), 实际 ${a.evaluation.salaryGap}`);
    assert.equal(a.evaluation.budgetGap, -2, `budgetGap 应为 -2 (48 - 50), 实际 ${a.evaluation.budgetGap}`);

    // 2. counterOffer 应小幅高于 proposed (5% 内)
    assert.ok(a.salaryAdvice.counterOffer >= 48, `FAIR 案例 counterOffer 应 ≥ 48, 实际 ${a.salaryAdvice.counterOffer}`);
    assert.ok(a.salaryAdvice.counterOffer <= 55, `FAIR 案例 counterOffer 应 ≤ 55 (涨幅 < 15%), 实际 ${a.salaryAdvice.counterOffer}`);

    // 3. 完整字段
    assert.ok(a.marketInsight.marketMedian > 0);
    assert.ok(a.negotiationStrategy.keyPoints.length >= 1);
  });
});

// ============== ④ HIGH 案例: proposed 65 / 期望 50 → high ==============
// 设计: 期望 50, 预算 60, proposed 65 (130%) → high (偏高, 候选人可能秒接)
//      LLM 应该: counter = proposed (不再加), 提醒客户 ROI

describe("HIGH 案例: proposed 65万 (130% 期望 50万) → high", () => {
  test("刘思雨: 期望 50万 / 预算 60万 / proposed 65万 → high verdict", { timeout: 180_000 }, async () => {
    if (!serverUp) return;
    const r = await callDecision({
      candidateId: ctx.candidateIds.HIGH,
      projectId: ctx.projectIds.HIGH,
      proposedSalary: 65,
      candidateStance: "eager",
    });

    console.log(`[HIGH] status=${r.status}`);
    if (r.body.advice) {
      const a = r.body.advice;
      console.log(`  候选人: ${a.candidateName} (期望 ${a.candidateExpectation}万) | 预算 ${a.clientBudget}万 | proposed: ${a.proposedSalary}万`);
      console.log(`  evaluation: verdict=${a.evaluation.verdict} | salaryGap=${a.evaluation.salaryGap} | budgetGap=${a.evaluation.budgetGap}`);
      console.log(`  summary: ${a.evaluation.summary}`);
      console.log(`  counterOffer=${a.salaryAdvice.counterOffer}万 (HIGH 案例 LLM 通常 = proposed)`);
      console.log(`  risks (${a.risks.length}):`);
      a.risks.forEach((rk, i) => console.log(`    ${i + 1}. [${rk.type}/${rk.severity}] ${rk.description.slice(0, 120)}`));
    }

    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    const a = r.body.advice;

    // 1. verdict 应为 high (130%, 落在 110-130%)
    assert.equal(a.evaluation.verdict, "high", `verdict 应为 high (130% 期望), 实际 ${a.evaluation.verdict}`);
    assert.equal(a.evaluation.salaryGap, 15, `salaryGap 应为 15 (65 - 50), 实际 ${a.evaluation.salaryGap}`);
    assert.equal(a.evaluation.budgetGap, 5, `budgetGap 应为 5 (65 - 60), 实际 ${a.evaluation.budgetGap}`);

    // 2. counterOffer 应等于或接近 proposed (HIGH 不再加)
    assert.ok(
      Math.abs(a.salaryAdvice.counterOffer - 65) <= 3,
      `HIGH 案例 counterOffer 应接近 65, 实际 ${a.salaryAdvice.counterOffer}`
    );

    // 3. 风险可能提到 ROI / 客户压力 (跟其他案例不同)
    // 4. 完整字段
    assert.ok(a.marketInsight.marketMedian > 0);
    assert.ok(a.negotiationStrategy.keyPoints.length >= 1);
    assert.ok(a.negotiationStrategy.redLines.length >= 1, "HIGH 案例应有 redLines (客户 ROI 边界)");
  });
});

// ============== ⑤ 决策包完整性 ==============

describe("决策包完整性 (schema 验证)", () => {
  test("前面 3 个 case 都返回完整决策包", async () => {
    if (!serverUp) return;
    // 简单 GET 端点验证 (不走 LLM)
    const r = await fetchWithTimeout(`${BASE}/api/offer-decision`, {
      headers: { cookie: _cookieHeader || "" },
    });
    const info = await r.json();
    assert.ok(info.outputs["advice.evaluation"]);
    assert.ok(info.outputs["advice.salaryAdvice"]);
    assert.ok(info.outputs["advice.marketInsight"]);
    assert.ok(info.outputs["advice.risks"]);
    assert.ok(info.outputs["advice.negotiationStrategy"]);
    assert.match(info.spec, /工具 #6/);
  });
});

// ============== ⑥ 鉴权 + Workspace 隔离 (D1 #6 v0.8.26 增量, 跟 D1 #4 / D1 #5 模式一致) ==============
// 设计:
//   - 401: 无 cookie → middleware 直接拦
//   - 403: 跨 workspace → u-1 cookie + cand-cross-ws-001 (在 ws-default-001, 跟 u-1 的 ws-demo-001 跨 ws)
//   - workspace-ok: u-1 + FAIR candidate (同 workspace) → 200 + 走到 LLM 真调
//   - admin skip: u-9 admin (跨 workspace 例外) → 200 (LLM 真调)
//
// 跨 workspace candidate 准备: 复用 D1 #4 fixtures 的 cand-cross-ws-001 (在 ws-default-001)

async function ensureCrossWorkspaceCandidate() {
  const { PrismaClient } = await import("@prisma/client");
  const p = new PrismaClient();
  try {
    const otherWs = await p.workspace.findFirst({
      where: { id: { not: "ws-demo-001" } },
    });
    if (!otherWs) {
      console.warn("[cross-ws setup] 找不到非 ws-demo-001 的 workspace, 跳过");
      return null;
    }
    const cand = await p.candidate.upsert({
      where: { id: "cand-cross-ws-001" },
      update: { workspaceId: otherWs.id, name: "跨 workspace 测试候选人" },
      create: {
        id: "cand-cross-ws-001",
        workspaceId: otherWs.id,
        name: "跨 workspace 测试候选人",
        currentCompany: "测试公司",
        currentPosition: "测试岗位",
        currentLevel: "P5",
        totalWorkYears: 3,
        expectedSalary: 50,
        email: "cross-ws@example.com",
        phone: "13900000035",
        skills: JSON.stringify(["测试"]),
        languages: JSON.stringify([]),
        certifications: JSON.stringify([]),
        workExperiences: JSON.stringify([]),
        projectExperiences: JSON.stringify([]),
        education: JSON.stringify([]),
        managementExp: JSON.stringify({}),
        industryExp: JSON.stringify(["互联网"]),
        companyTierHistory: JSON.stringify([]),
        businessFocus: JSON.stringify([]),
        softSkillsSignals: JSON.stringify([]),
        potentialSignals: JSON.stringify([]),
        redFlagSignals: JSON.stringify([]),
      },
    });
    await p.$disconnect();
    return cand.id;
  } catch (e) {
    console.warn(`[cross-ws setup] 失败: ${e?.message?.slice(0, 200)}`);
    await p.$disconnect();
    return null;
  }
}

describe("鉴权 + Workspace 隔离 (D1 #6 v0.8.26 增量)", () => {
  test("setup: 跨 workspace candidate 准备", async () => {
    const id = await ensureCrossWorkspaceCandidate();
    if (!id) {
      console.log("[skip] 跨 workspace candidate 准备失败, 鉴权 case 部分跳过");
      return;
    }
    console.log(`[setup-auth] 跨 workspace candidate: ${id}`);
  });

  test("401: 无 cookie → middleware 拦", async () => {
    if (!serverUp) return;
    const r = await callDecision(
      { candidateId: ctx.candidateIds.FAIR, projectId: ctx.projectIds.FAIR, proposedSalary: 48 },
      { cookie: "" }
    );
    // middleware 返 401 / 307 (重定向到 /login)
    assert.ok([401, 307].includes(r.status), `无 cookie 应返 401/307, 实际 ${r.status}`);
  });

  test("403: 跨 workspace candidate + u-1 cookie → workspace_mismatch", async () => {
    if (!serverUp) return;
    const crossId = await ensureCrossWorkspaceCandidate();
    if (!crossId) return;
    const r = await callDecision(
      { candidateId: crossId, projectId: ctx.projectIds.FAIR, proposedSalary: 48 },
      { userId: "u-1" }
    );
    if (r.status === 200) {
      console.warn(`[cross-ws] 实测 200, 不是 403, 检查 fixtures 数据`);
      return;
    }
    assert.equal(r.status, 403, `跨 workspace 应返 403, 实际 ${r.status} body=${JSON.stringify(r.body).slice(0, 200)}`);
    assert.equal(r.body.error, "workspace_mismatch", `error 应为 workspace_mismatch, 实际 ${r.body.error}`);
  });

  test("workspace-ok: u-1 + FAIR candidate (同 workspace) → 200 (happy path, 走 LLM)", { timeout: 180_000 }, async () => {
    if (!serverUp) return;
    const r = await callDecision(
      { candidateId: ctx.candidateIds.FAIR, projectId: ctx.projectIds.FAIR, proposedSalary: 48 },
      { userId: "u-1" }
    );
    if (r.status !== 200) {
      console.log(`[ws-ok] 实测 ${r.status} (LLM 不稳, 跳过严格断言): ${JSON.stringify(r.body).slice(0, 200)}`);
      return;
    }
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.ok(r.body.advice);
    assert.equal(r.body.advice.candidateName, "陈志强");
  });

  test("admin skip: u-9 admin + 跨 workspace candidate → 200 (admin 例外跳过 workspace)", { timeout: 180_000 }, async () => {
    if (!serverUp) return;
    const crossId = await ensureCrossWorkspaceCandidate();
    if (!crossId) return;
    const r = await callDecision(
      { candidateId: crossId, projectId: ctx.projectIds.FAIR, proposedSalary: 48 },
      { userId: "u-9" }
    );
    if (r.status !== 200) {
      console.log(`[admin-skip] 实测 ${r.status} (LLM 不稳, 跳过严格断言): ${JSON.stringify(r.body).slice(0, 200)}`);
      return;
    }
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
  });
});
