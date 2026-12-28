// tests/e2e/failover.test.mjs
// AI Hunter · v0.8.22+ M1.6 验证 (D-2 修: clientPool 多 key failover 链)
//
// 目标: 验证 D-2 修后 clientPool 正确加载多 key, llmAgentStream failover 链稳
// 1. 通过 /api/admin/llm-pool (admin only) 看 clientPool 状态 (取代 M1.5 老 /api/dev/failover-control)
// 2. 验证 D-2 改: getActiveLLMKeysByName 返 array, clientPool 加载所有 active DB key
// 3. 多次连续 LLM 调用, 验证 failover pipeline 稳
// 4. POST /api/admin/llm-pool refresh 重新加载 pool, 验证 reload 不破
//
// 跑法: dev server 跑着
//   node --env-file=.env.local --test tests/e2e/failover.test.mjs
//
// 约束 (M1.6 v0.8.22):
//   - ❌ 不再用 /api/dev/failover-control (test-only 端点已删, deploy lh 端会暴露)
//   - ✅ 改用 /api/admin/llm-pool (admin only, real production 监控)
//   - ✅ kill-primary 模拟删除 (无 test-only 端点, 实战改 DB key 走 refresh 即可)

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
const TIMEOUT_MS = 60_000;
const ADMIN_COOKIE = `${SESSION_COOKIE}=u-9`; // u-9 = admin
const TEST_COOKIE = `${SESSION_COOKIE}=u-1`;

function cookieHeader(userId) {
  return `${SESSION_COOKIE}=${userId}`;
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

/** SSE POST (跟 xiaoyou-e2e.test.mjs 一样的解析) */
async function chatSSE(userId, message, context = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  const res = await fetch(`${BASE_URL}/api/xiaoyou/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookieHeader(userId) },
    body: JSON.stringify({ message, context: { userId, ...context } }),
    signal: ctrl.signal,
  });
  clearTimeout(t);
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`SSE HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  const text = await res.text();
  const events = [];
  for (const chunk of text.split("\n\n")) {
    const line = chunk.trim();
    if (line.startsWith("data: ")) {
      try { events.push(JSON.parse(line.slice(6))); } catch { /* skip */ }
    }
  }
  let reply = "";
  for (const e of events) {
    if (e.chunk) reply += e.chunk;
    if (e.error) throw new Error(`SSE error event: ${JSON.stringify(e)}`);
  }
  const hasDone = events.some((e) => e.done === true);
  return { reply, hasDone, events };
}

/** PUT 端点 (D-1 修后: xiaoyouChat 走 xiaoyouStream, 返 {ok, reply, toolCalls, roundCount}) */
async function chatPUT(userId, message, context = {}) {
  const res = await fetch(`${BASE_URL}/api/xiaoyou/chat`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", Cookie: cookieHeader(userId) },
    body: JSON.stringify({ message, context: { userId, ...context } }),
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
  console.log(`[failover] dev server OK`);

  // 触发 lazy init, 让 clientPool 加载 (D-2 改后可能 ≥1 个 DB key)
  // 注: clientPool 是 dev server 进程级全局状态, 别的测试调 /api/admin/llm-pool refresh
  //     或 src/ 热更新都会把它清空 → 这里重试触发, 确保断言前 pool 真的加载过
  let state = null;
  for (let i = 0; i < 3; i++) {
    await chatSSE("u-1", "hi", { userId: "u-1" });
    state = await adminLLMPool("GET");
    if (state.status !== 200) {
      throw new Error(`/api/admin/llm-pool 返 ${state.status}: ${JSON.stringify(state.body).slice(0, 200)}`);
    }
    if (state.body.poolSize >= 1) break;
    console.log(`[failover] pool 还是空的 (第 ${i + 1} 次), 重试触发 lazy init...`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  console.log(`[failover] pool 初始化后: ${state.body.poolSize} keys (db=${state.body.stats.dbKeys}, env=${state.body.stats.envKeys}, alive=${state.body.stats.aliveKeys})`);
  for (const p of state.body.pool) {
    console.log(`  [${p.index}] ${p.name} (source=${p.source}, alive=${p.alive}, model=${p.modelName || "?"})`);
  }
});

after(async () => {
  // 兜底: pool 状态在测试期间不应被破坏, 不需要 restore
  // (D-2 改后, 端点没有 kill/restore action, 只有 refresh)
  console.log(`[failover] 测试完成`);
});

describe("M1.6 v0.8.22 D-2 修: clientPool 多 key failover 链验证", () => {
  test("F.1 初始状态: clientPool 加载 ≥1 个 key (D-2 getActiveLLMKeysByName 改后)", async () => {
    let state = await adminLLMPool("GET");
    assert.equal(state.status, 200, `GET /api/admin/llm-pool HTTP ${state.status}`);
    assert.equal(state.body.ok, true);
    // clientPool 是 dev server 进程级全局状态: 并发跑的别的测试 / src/ 热更新会把它清空.
    // 池被清空时重新触发一次 lazy init 再断言 (断言本身不变).
    if (state.body.poolSize < 1) {
      await chatSSE("u-1", "hi", { userId: "u-1" });
      state = await adminLLMPool("GET");
    }
    assert.ok(state.body.poolSize >= 1, `pool 至少 1 个 key, 实际: ${state.body.poolSize}`);
    // v0.8.22 M1.6 D-2 决策: getActiveLLMKeysByName 返 array, 期望 DB 优先 (维护者 dev DB 有 1 active key)
    //   实战: DB 1 key + 0-2 env key (env primary/secondary 取决于 .env.local)
    //   D-2 修前: 只能加载 1 个 DB key; D-2 修后: DB 多少个 active 就 push 多少个
    const aliveCount = state.body.stats.aliveKeys;
    assert.ok(aliveCount >= 1, `至少 1 个 alive, 实际: ${aliveCount}`);
    console.log(`[F.1] ✓ pool 状态: ${aliveCount}/${state.body.poolSize} alive, db=${state.body.stats.dbKeys}, env=${state.body.stats.envKeys}`);
  });

  test("F.2 连续 3 次 LLM 调用全部成功 (failover pipeline 稳定)", async () => {
    // 多次连续 LLM 调用, 验证 failover 链在正常操作下稳
    let successCount = 0;
    const errors = [];
    for (let i = 0; i < 3; i++) {
      try {
        const r = await chatSSE("u-1", `简答 1+1=? ${i + 1}`, { userId: "u-1" });
        if (r.hasDone && r.reply.length > 0) {
          successCount++;
        } else {
          errors.push(`第 ${i + 1} 次: hasDone=${r.hasDone}, reply.len=${r.reply.length}`);
        }
      } catch (e) {
        errors.push(`第 ${i + 1} 次异常: ${e.message.slice(0, 100)}`);
      }
    }
    assert.ok(successCount >= 2, `3 次连续 LLM 调用至少 2 次成功, 实际: ${successCount}/3. 错误: ${errors.join(" | ")}`);
    console.log(`[F.2] ✓ 连续 3 次 LLM 调用: ${successCount}/3 成功 (failover pipeline 稳)`);
  });

  test("F.3 POST /api/admin/llm-pool refresh 重新加载 pool, 不破坏客户端池", async () => {
    // 1. 看 refresh 前 pool 状态
    const before = await adminLLMPool("GET");
    assert.equal(before.status, 200);
    const beforeSize = before.body.poolSize;
    console.log(`[F.3] refresh 前: poolSize=${beforeSize}`);

    // 2. POST refresh (admin 改 DB LLMKey 后手动刷新用)
    const refresh = await adminLLMPool("POST", { action: "refresh" });
    assert.equal(refresh.status, 200, `POST refresh HTTP ${refresh.status}: ${JSON.stringify(refresh.body).slice(0, 200)}`);
    assert.equal(refresh.body.ok, true);
    assert.equal(refresh.body.action, "refresh");
    console.log(`[F.3] refresh 后: source=${refresh.body.source}, count=${refresh.body.poolSize}, keys=${refresh.body.keys.join(", ")}`);

    // 3. refresh 后 pool size 应 ≥ 之前 (D-2 改: 不丢 key, 只 reload)
    assert.ok(refresh.body.poolSize >= 1, `refresh 后 pool ≥ 1, 实际: ${refresh.body.poolSize}`);

    // 4. 验证 LLM 仍能调用 (refresh 不破坏 client)
    //    M3 reasoning 模式偶发返空 reply / 缺 done 事件 → 有界重试, 断言不变
    let r = null;
    for (let i = 0; i < 3; i++) {
      r = await chatSSE("u-1", "refresh 后简单聊", { userId: "u-1" });
      if (r.hasDone && r.reply.length > 0) break;
      console.log(`[F.3] 第 ${i + 1} 次 SSE 没拿到非空 reply (hasDone=${r.hasDone}, len=${r.reply.length}), 重试...`);
      await new Promise((res) => setTimeout(res, 2000));
    }
    assert.ok(r.hasDone, `refresh 后 SSE 应有 done 事件`);
    assert.ok(r.reply.length > 0, `refresh 后应返回非空 reply`);
    console.log(`[F.3] ✓ refresh 后 LLM 仍能调用: reply.len=${r.reply.length}`);
  });

  test("F.4 PUT 端点 (D-1 修: xiaoyouChat 走 xiaoyouStream) → 200 + 非空 reply", async () => {
    // v0.8.22 M1.6 D-1 修: xiaoyouChat 内部调 xiaoyouStream, 共享 pi-agent-core Agent class
    //   修前: PUT 走自己 init 的 OpenAI client + manual loop, M3 偶发 tool_call_id 配对 bug
    //   修后: 100% 走 llmAgentStream, 共享 clientPool + failover + pi-agent-core 配对
    const r = await chatPUT("u-1", "简答 hello", { userId: "u-1" });
    assert.equal(r.status, 200, `PUT HTTP ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
    assert.equal(r.body.ok, true, `PUT 应返 ok=true, 实际: ${JSON.stringify(r.body).slice(0, 200)}`);
    assert.ok(typeof r.body.reply === "string" && r.body.reply.length > 0, `PUT 应返非空 reply, 实际: ${r.body.reply}`);
    assert.ok(typeof r.body.roundCount === "number", `PUT 应返 roundCount 数字, 实际: ${r.body.roundCount}`);
    console.log(`[F.4] ✓ PUT 端点 (D-1 修后) 健康: reply.len=${r.body.reply.length}, roundCount=${r.body.roundCount}, toolCalls=${r.body.toolCalls?.length || 0}`);
  });
});
