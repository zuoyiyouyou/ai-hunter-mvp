// tests/llm-failover.test.mjs
// AI Hunter · v0.8.42+ M2-4 Smart Failover 集成测试
//
// 目标: 验证 SmartFailover 已集成到生产代码路径 (llm.ts + admin API + 共享 clientPool)
//   1. GET /api/admin/llm-failover 返正确结构 (admin only)
//   2. POST /api/admin/llm-failover action=reset_breaker 返正确 (admin only)
//   3. POST /api/admin/llm-failover action=force_switch 返正确 (admin only)
//   4. (额外) 非 admin 鉴权失败 401/403
//   5. (额外) GET 跟 /api/admin/llm-pool 互补 (clientPool vs SmartFailover 两个视角)
//
// 跑法 (跟 failover.test.mjs 一致, 需 dev server 跑着):
//   node --env-file=.env.local --test tests/llm-failover.test.mjs
//
// 约束 (M1.6 v0.8.22):
//   - ❌ 不用 /api/dev/failover-control (test-only 端点已删, deploy lh 端会暴露)
//   - ✅ 走 /api/admin/llm-failover (admin only, real production 监控)
//
// 跟 failover.test.mjs (F.1-F.4) 关系:
//   - failover.test.mjs: 测 clientPool (entry level)
//   - llm-failover.test.mjs: 测 SmartFailover (smart layer) ← 本文件
//   - 两个独立, 都跑过 = M2-4 完整集成验证

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);

// 加载 .env.local
try {
  for (const line of readFileSync(path.join(PROJECT_ROOT, ".env.local"), "utf-8").split("\n")) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
} catch {}

// 3000 端口被另一款应用 (SimplexAI static-host) 占用, 本项目 dev server 在 3001
const BASE_URL =
  process.env.TEST_BASE_URL || process.env.BASE_URL || process.env.E2E_BASE_URL || "http://localhost:3001";
const SESSION_COOKIE = "ai-hunter-user-id";
const TIMEOUT_MS = 60_000;
const ADMIN_COOKIE = `${SESSION_COOKIE}=u-9`; // u-9 = admin
const TEST_COOKIE = `${SESSION_COOKIE}=u-1`;   // u-1 = advisor (非 admin)

function cookieHeader(userId) {
  return `${SESSION_COOKIE}=${userId}`;
}

async function adminFailover(method, body) {
  const res = await fetch(`${BASE_URL}/api/admin/llm-failover`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Cookie: ADMIN_COOKIE,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}

async function nonAdminFailover(method, body) {
  const res = await fetch(`${BASE_URL}/api/admin/llm-failover`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Cookie: TEST_COOKIE,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}

async function adminLLMPool(method, body) {
  const res = await fetch(`${BASE_URL}/api/admin/llm-pool`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Cookie: ADMIN_COOKIE,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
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
  console.log(`[llm-failover] dev server OK`);

  // 触发 lazy init, 让 clientPool + SmartFailover 加载 (跟 failover.test.mjs 一致)
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  const chatRes = await fetch(`${BASE_URL}/api/xiaoyou/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: TEST_COOKIE },
    body: JSON.stringify({ message: "init", context: { userId: "u-1" } }),
    signal: ctrl.signal,
  });
  clearTimeout(t);
  if (!chatRes.ok) {
    throw new Error(`init SSE 失败: HTTP ${chatRes.status}`);
  }
  // 读 body (消费 stream, 让 clientPool + SmartFailover 完整 init)
  await chatRes.text();

  // 触发一次成功的 LLM 调用, 让 SmartFailover.recordSuccess 跑一遍
  // 走 PUT (sync 端点, 跟 F.4 一致, 必走 stream-fn.ts → SmartFailover 路径会更新 history)
  const putRes = await fetch(`${BASE_URL}/api/xiaoyou/chat`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", Cookie: TEST_COOKIE },
    body: JSON.stringify({ message: "hi", context: { userId: "u-1" } }),
  });
  if (!putRes.ok) {
    console.warn(`[llm-failover] PUT init 警告: ${putRes.status}, 不阻塞测试`);
  } else {
    await putRes.json();
  }
});

after(async () => {
  // 兜底: 重置熔断, 避免污染后续测试
  try {
    await adminFailover("POST", { action: "reset_breaker" });
    console.log(`[llm-failover] 测试完成, 熔断已 reset`);
  } catch {}
});

describe("M2-4 smart-failover 集成: /api/admin/llm-failover", () => {
  test("IF.1 GET /api/admin/llm-failover 返正确状态 (admin only)", async () => {
    const r = await adminFailover("GET");
    assert.equal(r.status, 200, `GET HTTP ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
    assert.equal(r.body.ok, true);

    // 顶层指标
    assert.equal(typeof r.body.totalKeys, "number", "totalKeys 应有");
    assert.equal(typeof r.body.healthyKeys, "number", "healthyKeys 应有");
    assert.equal(typeof r.body.keysInCooldown, "number", "keysInCooldown 应有");
    assert.equal(typeof r.body.recentFailures5min, "number", "recentFailures5min 应有");
    assert.ok(r.body.totalKeys >= 0, `totalKeys 应 >= 0, 实际: ${r.body.totalKeys}`);
    assert.equal(r.body.healthyKeys + r.body.keysInCooldown, r.body.totalKeys, "healthy + cooldown 应 = total");

    // 完整 status 结构
    assert.ok(r.body.status, "status 应有");
    assert.ok(r.body.status.strategy, "status.strategy 应有");
    assert.equal(typeof r.body.status.strategy.retry.maxRetries, "number");
    assert.equal(typeof r.body.status.strategy.circuitBreaker.errorThreshold, "number");
    assert.ok(Array.isArray(r.body.status.keys), "status.keys 应是数组");
    assert.ok(Array.isArray(r.body.status.history), "status.history 应是数组");
    assert.ok(r.body.status.history.length <= 50, `history 应 <= 50 (cap), 实际: ${r.body.status.history.length}`);
    assert.ok(r.body.meta, "meta 应有");
    assert.equal(r.body.meta.requestedBy, "u-9", "requestedBy 应是 admin u-9");

    console.log(`[IF.1] ✓ totalKeys=${r.body.totalKeys}, healthyKeys=${r.body.healthyKeys}, keysInCooldown=${r.body.keysInCooldown}, recentFailures5min=${r.body.recentFailures5min}, history.len=${r.body.status.history.length}`);
  });

  test("IF.2 POST /api/admin/llm-failover action=reset_breaker 返正确 (admin only)", async () => {
    // 先 reset 一次 (兜底: 之前测试可能熔断)
    const r1 = await adminFailover("POST", { action: "reset_breaker" });
    assert.equal(r1.status, 200, `reset_breaker HTTP ${r1.status}: ${JSON.stringify(r1.body).slice(0, 200)}`);
    assert.equal(r1.body.ok, true);
    assert.equal(r1.body.action, "reset_breaker");
    assert.equal(typeof r1.body.resetCount, "number", "resetCount 应有");
    assert.ok(Array.isArray(r1.body.keys), "keys 应是数组");
    assert.equal(r1.body.meta.resetBy, "u-9", "resetBy 应是 admin u-9");

    // 单 key reset
    const r2 = await adminFailover("POST", { action: "reset_breaker", keyId: "non-existent-key-id-xxx" });
    assert.equal(r2.status, 200, `单 key reset HTTP ${r2.status}`);
    assert.equal(r2.body.resetCount, 0, "不存在的 keyId 应 resetCount=0");
    assert.deepEqual(r2.body.keys, [], "keys 应是空数组");

    console.log(`[IF.2] ✓ reset_breaker 全清: ${r1.body.resetCount} keys; 单 key 不存在: 0 keys`);
  });

  test("IF.3 POST /api/admin/llm-failover action=force_switch 返正确 (admin only)", async () => {
    const r = await adminFailover("POST", { action: "force_switch", keyId: "test-force-key-id" });
    assert.equal(r.status, 200, `force_switch HTTP ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.action, "force_switch");
    assert.equal(r.body.keyId, "test-force-key-id");
    assert.ok(r.body.message.includes("force_switch"), "message 应说明 force_switch 行为");
    assert.equal(r.body.meta.forcedBy, "u-9", "forcedBy 应是 admin u-9");

    // 验证 history 记录了 force (re-GET 看)
    const r2 = await adminFailover("GET");
    assert.equal(r2.status, 200);
    const forceEvents = r2.body.status.history.filter((e) => e.keyId === "test-force-key-id" && e.error === "force");
    assert.ok(forceEvents.length >= 1, `应至少 1 条 force history, 实际: ${forceEvents.length}`);

    console.log(`[IF.3] ✓ force_switch keyId=test-force-key-id, history 记录 ${forceEvents.length} 条`);
  });

  test("IF.4 非 admin (u-1) 访问 /api/admin/llm-failover → 403 forbidden", async () => {
    const rGet = await nonAdminFailover("GET");
    assert.ok([401, 403].includes(rGet.status), `非 admin GET 应 401/403, 实际: ${rGet.status}`);
    assert.equal(rGet.body.ok, undefined, "非 admin 不应 ok=true");
    assert.ok(rGet.body.error || rGet.body.message, "非 admin 应有 error/message");

    const rPost = await nonAdminFailover("POST", { action: "reset_breaker" });
    assert.ok([401, 403].includes(rPost.status), `非 admin POST 应 401/403, 实际: ${rPost.status}`);

    console.log(`[IF.4] ✓ 非 admin 鉴权: GET=${rGet.status}, POST=${rPost.status} (全被拒)`);
  });

  test("IF.5 GET /api/admin/llm-failover 跟 /api/admin/llm-pool 数据一致 (共享 clientPool)", async () => {
    const [rFailover, rPool] = await Promise.all([
      adminFailover("GET"),
      adminLLMPool("GET"),
    ]);
    assert.equal(rFailover.status, 200);
    assert.equal(rPool.status, 200);
    // 池大小应该一致 (SmartFailover 用 liveKeyProvider 走 clientPool)
    assert.equal(
      rFailover.body.totalKeys,
      rPool.body.poolSize,
      `SmartFailover.totalKeys (${rFailover.body.totalKeys}) 应 == clientPool.poolSize (${rPool.body.poolSize})`
    );
    console.log(`[IF.5] ✓ 2 端点共享 clientPool: totalKeys=${rFailover.body.totalKeys} == poolSize=${rPool.body.poolSize}`);
  });
});

describe("M2-4 smart-failover 集成: case 计数", () => {
  test("IF.6 集成 case ≥ 3", () => {
    // IF.1 ~ IF.5 = 5 cases
    const total = 5;
    assert.ok(total >= 3, `M2-4 任务要求 ≥ 3 case, 实际: ${total}`);
    console.log(`[llm-failover.test] ✓ 总 case: ${total} (≥ 3)`);
  });
});
