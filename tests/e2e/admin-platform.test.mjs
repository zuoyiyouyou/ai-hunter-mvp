// tests/e2e/admin-platform.test.mjs
// AI Hunter · M2-8 Admin 平台 API 端点 e2e 测试
//
// 跑法: dev server 跑着, node --env-file=.env.local --test tests/e2e/admin-platform.test.mjs
//
// 测试 3+ 场景 (走 admin u-9 cookie 调 4 个新端点):
//   1. GET /api/admin/quota (admin) → 200, 返 snapshots
//   2. GET /api/admin/health (admin) → 200/503, 返 report
//   3. GET /api/admin/usage?days=7&format=summary (admin) → 200, 返 models 数组
//   4. GET /api/admin/deploy (admin) → 200, 返 status
//   5. POST /api/admin/deploy action=plan (admin) → 200/422, 返 plan
//   6. POST /api/admin/deploy action=rollback (admin) → 422 (stub)
//   7. 鉴权测试: non-admin (u-1) 调 admin 端点 → 403
//   8. POST /api/admin/quota action=check → 200, 返 { scanned, alerts, deduped }

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const require = createRequire(import.meta.url);

try {
  for (const line of readFileSync(path.join(PROJECT_ROOT, ".env.local"), "utf-8").split("\n")) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
} catch {}

// base URL 解析顺序: E2E_BASE_URL → TEST_BASE_URL → BASE_URL → 本地 dev server (3001)
// 注意: 3000 端口常年被别的应用 (SimplexAI static-host) 占着, 打过去只会拿到 404,
//       导致 before hook 抛 "dev server 不通", 整个 suite 被 node:test 取消
//       (报 "test did not finish before its parent and was cancelled").
const BASE_URL =
  process.env.E2E_BASE_URL || process.env.TEST_BASE_URL || process.env.BASE_URL || "http://localhost:3001";
const SESSION_COOKIE = "ai-hunter-user-id";
const ADMIN_COOKIE = `${SESSION_COOKIE}=u-9`; // u-9 = admin
const USER_COOKIE = `${SESSION_COOKIE}=u-1`;  // u-1 = advisor

async function callApi(method, path, { cookie, body } = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, body: json };
}

before(async () => {
  // 健康检查
  const h = await fetch(`${BASE_URL}/api/xiaoyou/chat`, {
    method: "GET",
    headers: { Cookie: ADMIN_COOKIE },
  });
  if (h.status !== 200) {
    throw new Error(`dev server 不通: GET /api/xiaoyou/chat (admin) = ${h.status}`);
  }
  console.log(`[admin-platform] dev server OK`);
});

after(async () => {
  console.log(`[admin-platform] 测试完成`);
});

describe("M2-8 Admin 平台 API 端点", () => {
  test("1. GET /api/admin/quota (admin) → 200 + snapshots", async () => {
    const r = await callApi("GET", "/api/admin/quota", { cookie: ADMIN_COOKIE });
    assert.equal(r.status, 200, `HTTP ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
    assert.equal(r.body.ok, true);
    assert.ok(Array.isArray(r.body.snapshots));
    assert.ok(r.body.count >= 0);
    assert.ok(r.body.meta);
    assert.ok(r.body.meta.thresholds);
    assert.ok(typeof r.body.meta.thresholds.warning === "number");
    assert.ok(typeof r.body.meta.thresholds.critical === "number");
    console.log(`[1] /api/admin/quota: count=${r.body.count}`);
  });

  test("2. GET /api/admin/health (admin) → 200/503 + report", async () => {
    const r = await callApi("GET", "/api/admin/health", { cookie: ADMIN_COOKIE });
    assert.ok([200, 503].includes(r.status), `HTTP ${r.status}`);
    assert.ok(r.body.report);
    assert.ok(r.body.report.db);
    assert.ok(r.body.report.llm);
    assert.ok(r.body.report.feishu);
    assert.ok(r.body.report.disk);
    assert.ok(r.body.report.memory);
    assert.ok(["ok", "fail"].includes(r.body.report.overall));
    assert.ok(r.body.report.platform);
    console.log(`[2] /api/admin/health: overall=${r.body.report.overall}, db=${r.body.report.db.status}, feishu=${r.body.report.feishu.status}`);
  });

  test("3. GET /api/admin/usage?days=7 (admin) → 200 + models", async () => {
    const r = await callApi("GET", "/api/admin/usage?days=7&format=summary", { cookie: ADMIN_COOKIE });
    assert.equal(r.status, 200, `HTTP ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.format, "summary");
    assert.equal(r.body.days, 7);
    assert.ok(Array.isArray(r.body.models));
    assert.ok(r.body.meta);
    assert.ok(typeof r.body.meta.totalCalls === "number");
    assert.ok(typeof r.body.meta.totalTokens === "number");
    console.log(`[3] /api/admin/usage: totalCalls=${r.body.meta.totalCalls}, totalTokens=${r.body.meta.totalTokens}, models=${r.body.models.length}`);
  });

  test("4. GET /api/admin/deploy (admin) → 200 + status", async () => {
    const r = await callApi("GET", "/api/admin/deploy", { cookie: ADMIN_COOKIE });
    assert.equal(r.status, 200, `HTTP ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
    assert.equal(r.body.ok, true);
    assert.ok(r.body.status);
    assert.equal(r.body.status.m2Module, "M2-8");
    assert.ok(r.body.status.envMode);
    assert.equal(typeof r.body.status.workspaceDirty, "boolean");
    console.log(`[4] /api/admin/deploy: buildId=${r.body.status.buildId || "(none)"}, git=${r.body.status.gitBranch}@${r.body.status.gitCommit}`);
  });

  test("5. POST /api/admin/deploy action=plan → 200/422 + plan", async () => {
    const r = await callApi("POST", "/api/admin/deploy", {
      cookie: ADMIN_COOKIE,
      body: { action: "plan", version: "v0.8.23" },
    });
    assert.ok([200, 422].includes(r.status), `HTTP ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
    assert.ok(r.body.plan);
    assert.equal(r.body.plan.version, "v0.8.23");
    assert.ok(Array.isArray(r.body.plan.checks));
    assert.ok(r.body.plan.checks.length >= 5);
    assert.equal(typeof r.body.plan.ready, "boolean");
    console.log(`[5] POST /api/admin/deploy plan: ready=${r.body.plan.ready}, checks=${r.body.plan.checks.length}`);
  });

  test("6. POST /api/admin/deploy action=rollback (stub) → 422", async () => {
    const r = await callApi("POST", "/api/admin/deploy", {
      cookie: ADMIN_COOKIE,
      body: { action: "rollback", version: "v0.8.22" },
    });
    assert.equal(r.status, 422, `HTTP ${r.status}`);
    assert.equal(r.body.ok, false);
    assert.ok(r.body.result);
    assert.equal(r.body.result.ok, false);
    assert.ok(r.body.result.message.includes("stub"));
    console.log(`[6] POST /api/admin/deploy rollback (stub): ok=false ✓`);
  });

  test("7. 鉴权: non-admin (u-1) 调 admin 端点 → 403", async () => {
    const r = await callApi("GET", "/api/admin/quota", { cookie: USER_COOKIE });
    assert.equal(r.status, 403, `期望 403, 实际 ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
    assert.equal(r.body.error, "forbidden");
    console.log(`[7] ✓ non-admin → 403 (admin only)`);
  });

  test("8. POST /api/admin/quota action=check → 200 + 扫描结果", async () => {
    const r = await callApi("POST", "/api/admin/quota", {
      cookie: ADMIN_COOKIE,
      body: { action: "check" },
    });
    assert.equal(r.status, 200, `HTTP ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
    assert.equal(r.body.ok, true);
    assert.ok(r.body.result);
    assert.ok(typeof r.body.result.scanned === "number");
    assert.ok(Array.isArray(r.body.result.alerts));
    assert.ok(Array.isArray(r.body.result.deduped));
    console.log(`[8] /api/admin/quota check: scanned=${r.body.result.scanned}, alerts=${r.body.result.alerts.length}, deduped=${r.body.result.deduped.length}`);
  });
});
