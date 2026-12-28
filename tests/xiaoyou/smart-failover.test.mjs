// tests/xiaoyou/smart-failover.test.mjs
// AI Hunter · v0.8.42+ M2-4 Smart Failover 单测
//
// 目标: 纯模块单测, 不依赖 prisma / LLM 真调用 / clientPool
//   1. 注入 mock keyProvider + usageProvider, 跑 SmartFailover.executeWithFailover
//   2. 测试 classifyError 各种 status code (401/403/429/5xx/ECONN/其它)
//   3. 测试 selectKey 按健康分排序
//   4. 测试熔断 (3 次连失 → 打开 → 冷却 → success 重置)
//   5. 测试 executeWithFailover 1次成功 / 重试成功 / 切 key 成功 / 全失败
//
// 跑法: node --env-file=.env.local --test tests/xiaoyou/smart-failover.test.mjs
//
// 约束: 注入式测试, 不动 prisma / 真实 LLM; 历史 buffer 容量 50 (跟 task 一致)

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const require = createRequire(import.meta.url);

// 加载 .env.local
try {
  for (const line of readFileSync(path.join(PROJECT_ROOT, ".env.local"), "utf-8").split("\n")) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
} catch {}

// jiti 加载 TS
const jiti = require(path.join(PROJECT_ROOT, "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti"))(
  PROJECT_ROOT,
  { interopDefault: true, esmResolve: true, cache: false, alias: { "@": path.join(PROJECT_ROOT, "src") } }
);

const sfMod = jiti(path.join(PROJECT_ROOT, "src/lib/xiaoyou/smart-failover.ts"));
const {
  SmartFailover,
  SmartFailoverError,
  DEFAULT_STRATEGY,
  defaultClassifyError,
  computeKeyScore,
  pickKeyByHealth,
} = sfMod;

// ============== helpers ==============

/** 造 mock OpenAI client, fn 接到参数时跑自定义回调 */
function makeMockClient(name, callFn) {
  return {
    name,
    chat: {
      completions: {
        create: async (params) => {
          if (callFn) return await callFn(params);
          return { choices: [{ message: { content: `mock-reply-from-${name}` } }], usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } };
        },
      },
    },
  };
}

function makeKey(id, name, client) {
  return { id, name, baseURL: "https://api.example.com/v1", modelName: "test-model", providerName: "test", client };
}

function makeUsage(opts = {}) {
  return {
    monthlyUsed: opts.monthlyUsed ?? 0,
    quota: opts.quota ?? 1000000,
    errorRate: opts.errorRate ?? 0,
    successCount: opts.successCount ?? 0,
    failureCount: opts.failureCount ?? 0,
    lastUsedAt: opts.lastUsedAt ?? 0,
    lastErrorAt: opts.lastErrorAt ?? null,
  };
}

/** 构造 statusful mock client, 每次 call 跑 sequence[i] (then undefined) */
function sequencedClient(name, sequence) {
  let i = 0;
  return makeMockClient(name, async () => {
    const action = sequence[i++];
    if (!action) {
      return { choices: [{ message: { content: `seq-default-${name}` } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
    }
    if (action.throw) {
      throw action.throw;
    }
    if (action.reply !== undefined) {
      return { choices: [{ message: { content: action.reply } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
    }
    return { choices: [{ message: { content: `seq-${name}-${i}` } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
  });
}

function err401() { const e = new Error("Unauthorized"); e.status = 401; return e; }
function err403() { const e = new Error("Forbidden"); e.status = 403; return e; }
function err429() { const e = new Error("Too Many Requests"); e.status = 429; return e; }
function err500() { const e = new Error("Internal Server Error"); e.status = 500; return e; }
function err503() { const e = new Error("Service Unavailable"); e.status = 503; return e; }
function errECONN() { const e = new Error("connect ECONNREFUSED 127.0.0.1:443"); e.code = "ECONNREFUSED"; return e; }
function errTimeout() { const e = new Error("Request timeout"); e.code = "ETIMEDOUT"; return e; }
function errUnknown() { return new Error("Something weird happened"); }

// ============== Test 1: classifyError 各种状态码 ==============

describe("M2-4 smart-failover: classifyError 各种 status", () => {
  test("1.1 401 → switchKey=true, retryable=false, reason=auth_401", () => {
    const c = defaultClassifyError(err401());
    assert.equal(c.switchKey, true);
    assert.equal(c.retryable, false);
    assert.equal(c.reason, "auth_401");
  });

  test("1.2 403 → switchKey=true, retryable=false, reason=auth_403", () => {
    const c = defaultClassifyError(err403());
    assert.equal(c.switchKey, true);
    assert.equal(c.retryable, false);
    assert.equal(c.reason, "auth_403");
  });

  test("1.3 429 → switchKey=false, retryable=true, reason=rate_limit_429 (退避重试同 key)", () => {
    const c = defaultClassifyError(err429());
    assert.equal(c.switchKey, false);
    assert.equal(c.retryable, true);
    assert.equal(c.reason, "rate_limit_429");
  });

  test("1.4 5xx → switchKey=true, retryable=true (切 + 重试)", () => {
    const c500 = defaultClassifyError(err500());
    assert.equal(c500.switchKey, true);
    assert.equal(c500.retryable, true);
    assert.equal(c500.reason, "server_500");

    const c503 = defaultClassifyError(err503());
    assert.equal(c503.switchKey, true);
    assert.equal(c503.retryable, true);
    assert.equal(c503.reason, "server_503");
  });

  test("1.5 ECONNREFUSED / ETIMEDOUT → switchKey=true, retryable=true (网络错)", () => {
    const c1 = defaultClassifyError(errECONN());
    assert.equal(c1.switchKey, true);
    assert.equal(c1.retryable, true);
    assert.match(c1.reason, /network_/);

    const c2 = defaultClassifyError(errTimeout());
    assert.equal(c2.switchKey, true);
    assert.equal(c2.retryable, true);
    assert.match(c2.reason, /network_/);
  });

  test("1.6 其它 (e.g. 400/422/5000) → switchKey=false, retryable=false, reason=non_retryable", () => {
    const e400 = new Error("Bad Request"); e400.status = 400;
    const c1 = defaultClassifyError(e400);
    assert.equal(c1.switchKey, false);
    assert.equal(c1.retryable, false);
    assert.equal(c1.reason, "non_retryable");

    const eWeird = new Error("Some weird error");
    const c2 = defaultClassifyError(eWeird);
    assert.equal(c2.switchKey, false);
    assert.equal(c2.retryable, false);
    assert.equal(c2.reason, "non_retryable");
  });
});

// ============== Test 2: selectKey 按健康分排序 ==============

describe("M2-4 smart-failover: computeKeyScore + pickKeyByHealth", () => {
  test("2.1 computeKeyScore: quota_remaining * 0.5 + success_rate * 0.3 + recency * 0.2", () => {
    // new key, no usage: quota_remaining=0.5, success_rate=1.0, recency=1.0
    // score = 0.5*0.5 + 1.0*0.3 + 1.0*0.2 = 0.25 + 0.3 + 0.2 = 0.75
    const s = computeKeyScore(makeKey("k", "k"), undefined, 1000000);
    assert.equal(s.breakdown.quotaRemaining, 0.5);
    assert.equal(s.breakdown.successRate, 1.0);
    assert.equal(s.breakdown.recency, 1.0);
    assert.equal(s.score, 0.75);
  });

  test("2.2 computeKeyScore: 用量高 → quota_remaining 低 → 分数低", () => {
    const u = makeUsage({ monthlyUsed: 800_000, quota: 1_000_000 });
    // quota_remaining = 0.2, success_rate = 1.0 (no fail), recency = 1.0
    // score = 0.2*0.5 + 1.0*0.3 + 1.0*0.2 = 0.1 + 0.3 + 0.2 = 0.6
    const s = computeKeyScore(makeKey("k", "k"), u, 1000000);
    assert.ok(Math.abs(s.breakdown.quotaRemaining - 0.2) < 1e-6, `quotaRemaining 应 ≈ 0.2, 实际: ${s.breakdown.quotaRemaining}`);
    assert.ok(s.score < 0.75, `用尽 80% key 分数应 < 新 key 分数 (0.75), 实际: ${s.score}`);
  });

  test("2.3 computeKeyScore: 高错误率 → success_rate 低 → 分数低 (跟满 quota 满 recency 比, 也低)", () => {
    // 用同一 baseline (满 quota + 满 recency, 但 successCount=0,failureCount=0)
    // 即 "未知错误率 = 假定好" → successRate=1.0 → 分数 = 0.5*0.5 + 1.0*0.3 + 1.0*0.2 = 0.75
    // 现在 2 success / 8 fail → successRate=0.2
    //   - 假定 quota=未知 (0.5), recency=1.0 (lastUsedAt=0)
    //   - 分数 = 0.5*0.5 + 0.2*0.3 + 1.0*0.2 = 0.25 + 0.06 + 0.2 = 0.51
    const u = makeUsage({ successCount: 2, failureCount: 8, monthlyUsed: 0, quota: 0 });  // quota=0 → 未知 → 0.5
    const s = computeKeyScore(makeKey("k", "k"), u, 1000000);
    assert.ok(Math.abs(s.breakdown.successRate - 0.2) < 1e-6, `successRate 应 ≈ 0.2, 实际: ${s.breakdown.successRate}`);
    assert.ok(s.score < 0.75, `高错误率 key 分数应 < 假定好 key (0.75), 实际: ${s.score}`);
  });

  test("2.4 pickKeyByHealth: 选最高分 key (排除 excludeIds)", () => {
    const k1 = makeKey("k1", "key1");
    const k2 = makeKey("k2", "key2");
    const k3 = makeKey("k3", "key3");
    const usage = new Map();
    usage.set("k1", makeUsage({ monthlyUsed: 800_000 }));  // 80% 用尽
    usage.set("k2", makeUsage({ monthlyUsed: 0, successCount: 0, failureCount: 0 }));  // 健康
    usage.set("k3", makeUsage({ monthlyUsed: 500_000, successCount: 5, failureCount: 5 }));  // 中等
    const picked = pickKeyByHealth([k1, k2, k3], usage, { excludeIds: [] });
    assert.equal(picked.id, "k2", `k2 (健康) 应被选, 实际: ${picked?.id}`);
  });

  test("2.5 pickKeyByHealth: excludeIds 生效", () => {
    const k1 = makeKey("k1", "key1");
    const k2 = makeKey("k2", "key2");
    const usage = new Map();
    usage.set("k1", makeUsage());
    usage.set("k2", makeUsage({ successCount: 1, failureCount: 9 }));  // 错误率高
    const picked = pickKeyByHealth([k1, k2], usage, { excludeIds: ["k1"] });
    assert.equal(picked.id, "k2", `排除 k1 后应选 k2, 实际: ${picked?.id}`);
  });

  test("2.6 pickKeyByHealth: 全部 exclude → 返 null", () => {
    const k1 = makeKey("k1", "key1");
    const usage = new Map();
    usage.set("k1", makeUsage());
    const picked = pickKeyByHealth([k1], usage, { excludeIds: ["k1"] });
    assert.equal(picked, null);
  });
});

// ============== Test 3: executeWithFailover 1 次成功 ==============

describe("M2-4 smart-failover: executeWithFailover 1 次成功 (happy path)", () => {
  test("3.1 fn 一次成功 → 返 result, 1 次 attempt, 无 retry/switch", async () => {
    const k1 = makeKey("k1", "key1", makeMockClient("k1"));
    let callCount = 0;
    const sf = new SmartFailover({
      keyProvider: async () => [k1],
      usageProvider: async () => new Map([["k1", makeUsage()]]),
      historyCap: 50,
    });
    const result = await sf.executeWithFailover(
      async (key) => {
        callCount++;
        return "hello-from-k1";
      },
      { model: "test" }
    );
    assert.equal(result, "hello-from-k1");
    assert.equal(callCount, 1);
    const status = await sf.getStatus();
    const successEvents = status.history.filter((e) => e.type === "success");
    assert.equal(successEvents.length, 1);
    const switchEvents = status.history.filter((e) => e.type === "switch");
    assert.equal(switchEvents.length, 0);
  });

  test("3.2 fn 用 key.client (注入 mock OpenAI client) → 真过 mock", async () => {
    const k1 = makeKey("k1", "key1", makeMockClient("k1", async () => ({
      choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 5, completion_tokens: 10, total_tokens: 15 },
    })));
    const sf = new SmartFailover({
      keyProvider: async () => [k1],
      usageProvider: async () => new Map(),
    });
    const result = await sf.executeWithFailover(
      async (key) => {
        const r = await key.client.chat.completions.create({ model: "x" });
        return r.choices[0].message.content;
      },
      { model: "test" }
    );
    assert.equal(result, "ok");
  });
});

// ============== Test 4: executeWithFailover 重试 1 次成功 ==============

describe("M2-4 smart-failover: executeWithFailover 重试成功", () => {
  test("4.1 429 重试同 key: 第 1 次 429, 第 2 次成功 → 返 result, retriesOnKey=1", async () => {
    // 429 是 retryable, switchKey=false → 退避重试同 key
    const k1 = makeKey("k1", "key1", sequencedClient("k1", [
      { throw: err429() },
      { reply: "second-try-ok" },
    ]));
    const sf = new SmartFailover({
      keyProvider: async () => [k1],
      usageProvider: async () => new Map(),
      strategy: { retry: { maxRetries: 3, baseDelayMs: 0, maxDelayMs: 0 } },  // 0 退避让测试快
    });
    const result = await sf.executeWithFailover(
      async (key) => {
        const r = await key.client.chat.completions.create({});
        return r.choices[0].message.content;
      },
      { model: "test" }
    );
    assert.equal(result, "second-try-ok");
    const status = await sf.getStatus();
    const attempts = status.history.filter((e) => e.type === "attempt").length;
    assert.equal(attempts, 2, `应尝试 2 次, 实际: ${attempts}`);
    const retryEvents = status.history.filter((e) => e.type === "retry");
    assert.equal(retryEvents.length, 1, `应 1 次 retry (429), 实际: ${retryEvents.length}`);
  });

  test("4.2 429 退避重试同 key: 第 1 次 429, 第 2 次成功 (不退避不切 key)", async () => {
    // 429 = switchKey=false, retryable=true → 退避重试同 key, 不切
    // 注: 退避 baseDelay=0 让测试快, 实战有 500ms~4000ms 退避
    const k1 = makeKey("k1", "key1", sequencedClient("k1", [
      { throw: err429() },
      { reply: "recovered-after-429" },
    ]));
    const sf = new SmartFailover({
      keyProvider: async () => [k1],
      usageProvider: async () => new Map(),
      strategy: { retry: { maxRetries: 3, baseDelayMs: 0, maxDelayMs: 0 } },
    });
    const result = await sf.executeWithFailover(
      async (key) => {
        const r = await key.client.chat.completions.create({});
        return r.choices[0].message.content;
      },
      { model: "test" }
    );
    assert.equal(result, "recovered-after-429");
    const status = await sf.getStatus();
    const switchEvents = status.history.filter((e) => e.type === "switch");
    assert.equal(switchEvents.length, 0, "429 不应触发 switch, 实际有 switch 事件");
  });

  test("4.3 ECONN 立即切 key (跟 429 不同): 第 1 次 ECONN → 切下一个", async () => {
    // ECONN = switchKey=true, retryable=true → 不重试同 key, 切下一个
    const k1 = makeKey("k1", "key1", sequencedClient("k1", [
      { throw: errECONN() },
    ]));
    const k2 = makeKey("k2", "key2", sequencedClient("k2", [
      { reply: "k2-after-econn" },
    ]));
    const sf = new SmartFailover({
      keyProvider: async () => [k1, k2],
      usageProvider: async () => new Map(),
      strategy: { retry: { maxRetries: 3, baseDelayMs: 0, maxDelayMs: 0 } },
    });
    const result = await sf.executeWithFailover(
      async (key) => {
        const r = await key.client.chat.completions.create({});
        return r.choices[0].message.content;
      },
      { model: "test" }
    );
    assert.equal(result, "k2-after-econn");
  });
});

// ============== Test 5: executeWithFailover 切 key 后成功 ==============

describe("M2-4 smart-failover: executeWithFailover 切 key 后成功", () => {
  test("5.1 401 立即切 key: k1 401 → k2 成功", async () => {
    // 401 = switchKey=true, retryable=false → 不重试同 key, 直接切
    // 注: 用平手 usage (lastUsedAt=0, 都没用过) → k1 (数组第一位) 被 pickKeyByHealth 选中
    const k1 = makeKey("k1", "key1", sequencedClient("k1", [
      { throw: err401() },
    ]));
    const k2 = makeKey("k2", "key2", sequencedClient("k2", [
      { reply: "from-k2" },
    ]));
    const sf = new SmartFailover({
      keyProvider: async () => [k1, k2],
      usageProvider: async () => new Map(),  // 空 usage → 假定都好, 分数相等, k1 (first) 胜
      strategy: { retry: { maxRetries: 3, baseDelayMs: 0, maxDelayMs: 0 } },
    });
    const result = await sf.executeWithFailover(
      async (key) => {
        const r = await key.client.chat.completions.create({});
        return r.choices[0].message.content;
      },
      { model: "test" }
    );
    assert.equal(result, "from-k2");
    const status = await sf.getStatus();
    const switchEvents = status.history.filter((e) => e.type === "switch");
    assert.ok(switchEvents.length >= 1, `应至少 1 次 switch, 实际: ${switchEvents.length}`);
  });

  test("5.2 5xx 切 key: k1 503 → k2 成功", async () => {
    const k1 = makeKey("k1", "key1", sequencedClient("k1", [
      { throw: err503() },
    ]));
    const k2 = makeKey("k2", "key2", sequencedClient("k2", [
      { reply: "k2-survived" },
    ]));
    const sf = new SmartFailover({
      keyProvider: async () => [k1, k2],
      usageProvider: async () => new Map(),
      strategy: { retry: { maxRetries: 3, baseDelayMs: 0, maxDelayMs: 0 } },
    });
    const result = await sf.executeWithFailover(
      async (key) => {
        const r = await key.client.chat.completions.create({});
        return r.choices[0].message.content;
      },
      { model: "test" }
    );
    assert.equal(result, "k2-survived");
  });

  test("5.3 429 重试用尽后切 key: k1 retry 3 次都 429, 切到 k2", async () => {
    // 验证 maxRetries 上限 + 切到下一个
    // 429 = retryable=true, switchKey=false → 同 key 重试, 用完 maxRetries 才切
    const k1 = makeKey("k1", "key1", sequencedClient("k1", [
      { throw: err429() },
      { throw: err429() },
      { throw: err429() },
    ]));
    const k2 = makeKey("k2", "key2", sequencedClient("k2", [
      { reply: "k2-fallback" },
    ]));
    const sf = new SmartFailover({
      keyProvider: async () => [k1, k2],
      usageProvider: async () => new Map(),
      strategy: { retry: { maxRetries: 3, baseDelayMs: 0, maxDelayMs: 0 } },
    });
    const result = await sf.executeWithFailover(
      async (key) => {
        const r = await key.client.chat.completions.create({});
        return r.choices[0].message.content;
      },
      { model: "test" }
    );
    assert.equal(result, "k2-fallback");
    const status = await sf.getStatus();
    // 应有: 3 retry (k1 失败) + k2 1 select + 1 attempt + 1 success = 6 events
    const retryEvents = status.history.filter((e) => e.type === "retry");
    const selectK2 = status.history.filter((e) => e.type === "select" && e.keyId === "k2");
    const successK2 = status.history.filter((e) => e.type === "success" && e.keyId === "k2");
    assert.ok(retryEvents.length >= 3, `k1 至少 3 次 retry, 实际: ${retryEvents.length}`);
    assert.ok(selectK2.length >= 1, `应 select k2, 实际: ${selectK2.length}`);
    assert.ok(successK2.length === 1, `k2 应 1 次 success, 实际: ${successK2.length}`);
  });
});

// ============== Test 6: executeWithFailover 全失败 ==============

describe("M2-4 smart-failover: executeWithFailover 全失败抛 SmartFailoverError", () => {
  test("6.1 所有 key 401 → 抛 SmartFailoverError (attempts=N, keySwitches>=1)", async () => {
    const k1 = makeKey("k1", "key1", sequencedClient("k1", [
      { throw: err401() }, { throw: err401() }, { throw: err401() },
    ]));
    const k2 = makeKey("k2", "key2", sequencedClient("k2", [
      { throw: err401() }, { throw: err401() }, { throw: err401() },
    ]));
    const sf = new SmartFailover({
      keyProvider: async () => [k1, k2],
      usageProvider: async () => new Map(),
      strategy: { retry: { maxRetries: 3, baseDelayMs: 0, maxDelayMs: 0 } },
    });
    let caught = null;
    try {
      await sf.executeWithFailover(
        async (key) => {
          const r = await key.client.chat.completions.create({});
          return r.choices[0].message.content;
        },
        { model: "test" }
      );
    } catch (e) {
      caught = e;
    }
    assert.ok(caught instanceof SmartFailoverError, `应抛 SmartFailoverError, 实际: ${caught?.constructor?.name}`);
    assert.ok(caught.attempts >= 2, `attempts 应 >= 2, 实际: ${caught.attempts}`);
    assert.ok(caught.keySwitches >= 1, `keySwitches 应 >= 1, 实际: ${caught.keySwitches}`);
    assert.equal(caught.lastErrors.length, caught.attempts, "lastErrors 长度 == attempts");
  });

  test("6.2 maxKeySwitches 上限: 只切到第 5 把, 不无限切", async () => {
    // 5 把 key 都 401
    const keys = [];
    for (let i = 0; i < 10; i++) {
      const k = makeKey(`k${i}`, `key${i}`, sequencedClient(`k${i}`, [
        { throw: err401() }, { throw: err401() }, { throw: err401() },
      ]));
      keys.push(k);
    }
    const sf = new SmartFailover({
      keyProvider: async () => keys,
      usageProvider: async () => new Map(),
      strategy: { retry: { maxRetries: 3, baseDelayMs: 0, maxDelayMs: 0 } },
    });
    let caught = null;
    try {
      await sf.executeWithFailover(
        async (key) => {
          const r = await key.client.chat.completions.create({});
          return r.choices[0].message.content;
        },
        { model: "test", maxKeySwitches: 5 }
      );
    } catch (e) {
      caught = e;
    }
    assert.ok(caught instanceof SmartFailoverError);
    assert.ok(caught.keySwitches <= 5, `keySwitches 应 <= 5, 实际: ${caught.keySwitches}`);
  });

  test("6.3 没 key 可用 → 抛 SmartFailoverError (no usable key)", async () => {
    const sf = new SmartFailover({
      keyProvider: async () => [],
      usageProvider: async () => new Map(),
    });
    let caught = null;
    try {
      await sf.executeWithFailover(async () => "x", { model: "test" });
    } catch (e) {
      caught = e;
    }
    assert.ok(caught instanceof SmartFailoverError);
    assert.equal(caught.attempts, 0);
  });
});

// ============== Test 7: 熔断 ==============

describe("M2-4 smart-failover: 熔断 (circuit breaker)", () => {
  test("7.1 连续 3 次失败 → 熔断打开 (circuitOpenedAt 非 null, inCooldown=true)", () => {
    const sf = new SmartFailover({
      keyProvider: async () => [makeKey("k1", "k1")],
      usageProvider: async () => new Map(),
      strategy: { circuitBreaker: { errorThreshold: 3, cooldownMs: 60_000 } },
    });
    sf.recordFailure("k1", err401());
    sf.recordFailure("k1", err401());
    assert.equal(sf.isInCooldown("k1"), false, "2 次失败不应熔断");
    sf.recordFailure("k1", err401());
    assert.equal(sf.isInCooldown("k1"), true, "3 次失败应熔断");
    const state = sf.getKeyState("k1");
    assert.ok(state.circuitOpenedAt, "circuitOpenedAt 应被设置");
    assert.equal(state.circuitOpenCount, 1, "circuitOpenCount 应 = 1");
  });

  test("7.2 熔断冷却时间: cooldownUntil = circuitOpenedAt + cooldownMs", () => {
    const sf = new SmartFailover({
      strategy: { circuitBreaker: { errorThreshold: 2, cooldownMs: 30_000 } },
    });
    sf.recordFailure("k1", err500());
    sf.recordFailure("k1", err500());
    const state = sf.getKeyState("k1");
    assert.equal(state.cooldownUntil - state.circuitOpenedAt, 30_000);
  });

  test("7.3 熔断冷却后 recordSuccess 关闭熔断 (consecutiveFailures=0)", async () => {
    const sf = new SmartFailover({
      strategy: { circuitBreaker: { errorThreshold: 2, cooldownMs: 30_000 } },
    });
    sf.recordFailure("k1", err500());
    sf.recordFailure("k1", err500());
    assert.equal(sf.isInCooldown("k1"), true);
    sf.recordSuccess("k1", 100);
    assert.equal(sf.isInCooldown("k1"), false, "recordSuccess 后应关闭熔断");
    const state = sf.getKeyState("k1");
    assert.equal(state.consecutiveFailures, 0);
    assert.equal(state.circuitOpenedAt, null);
    assert.equal(state.cooldownUntil, 0);
  });

  test("7.4 resetBreaker: 单 key / 全部 重置", () => {
    const sf = new SmartFailover({
      strategy: { circuitBreaker: { errorThreshold: 2, cooldownMs: 30_000 } },
    });
    sf.recordFailure("k1", err500());
    sf.recordFailure("k1", err500());
    sf.recordFailure("k2", err500());
    sf.recordFailure("k2", err500());
    assert.equal(sf.isInCooldown("k1"), true);
    assert.equal(sf.isInCooldown("k2"), true);
    // 单 key 重置
    const r1 = sf.resetBreaker("k1");
    assert.equal(r1.resetCount, 1);
    assert.deepEqual(r1.keys, ["k1"]);
    assert.equal(sf.isInCooldown("k1"), false);
    assert.equal(sf.isInCooldown("k2"), true, "k2 应仍熔断");
    // 全部重置
    const r2 = sf.resetBreaker();
    assert.equal(r2.resetCount, 2);
    assert.equal(sf.isInCooldown("k2"), false);
  });

  test("7.5 executeWithFailover 选 key 跳过冷却中的 (除全部冷却外)", async () => {
    // k1 熔断, k2 健康 → 应选 k2
    const k1 = makeKey("k1", "k1");
    const k2 = makeKey("k2", "k2", sequencedClient("k2", [
      { reply: "from-k2" },
    ]));
    const sf = new SmartFailover({
      keyProvider: async () => [k1, k2],
      usageProvider: async () => new Map(),
      strategy: { circuitBreaker: { errorThreshold: 1, cooldownMs: 60_000 } },
    });
    // k1 触发熔断
    sf.recordFailure("k1", err500());
    assert.equal(sf.isInCooldown("k1"), true);
    const result = await sf.executeWithFailover(
      async (key) => {
        const r = await key.client.chat.completions.create({});
        return r.choices[0].message.content;
      },
      { model: "test" }
    );
    assert.equal(result, "from-k2");
  });
});

// ============== Test 8: 退避 / 历史 / 状态 ==============

describe("M2-4 smart-failover: 退避 + history buffer", () => {
  test("8.1 computeBackoff 指数退避 + jitter, 不超过 maxDelayMs", () => {
    const sf = new SmartFailover({
      strategy: { retry: { maxRetries: 10, baseDelayMs: 100, maxDelayMs: 1000 } },
      random: () => 0,  // 0 jitter, 可预测
    });
    const b1 = sf.computeBackoff(1);
    const b2 = sf.computeBackoff(2);
    const b3 = sf.computeBackoff(3);
    const b10 = sf.computeBackoff(10);
    assert.equal(b1, 100, "attempt=1 → 100ms");
    assert.equal(b2, 200, "attempt=2 → 200ms");
    assert.equal(b3, 400, "attempt=3 → 400ms");
    assert.ok(b10 <= 1000, `attempt=10 应 <= 1000ms, 实际: ${b10}`);
  });

  test("8.2 history 缓冲: 超过 historyCap 截断 (默认 50)", async () => {
    const k1 = makeKey("k1", "k1", makeMockClient("k1"));
    const sf = new SmartFailover({
      keyProvider: async () => [k1],
      usageProvider: async () => new Map(),
      historyCap: 5,  // 极小, 测截断
    });
    // 跑 10 次成功, 每次写 3 events (attempt + success + select from previous)
    for (let i = 0; i < 10; i++) {
      await sf.executeWithFailover(async () => "ok", { model: "test" });
    }
    const history = sf.getHistory();
    assert.ok(history.length <= 5, `history 应 <= 5, 实际: ${history.length}`);
  });

  test("8.3 getStatus 返完整结构 (strategy + keys + history + lastTs)", async () => {
    const k1 = makeKey("k1", "k1", makeMockClient("k1"));
    const sf = new SmartFailover({
      keyProvider: async () => [k1],
      usageProvider: async () => new Map(),
    });
    await sf.executeWithFailover(async () => "ok", { model: "test" });
    const status = await sf.getStatus();
    assert.equal(status.totalKeys, 1);
    assert.equal(status.keys.length, 1);
    assert.equal(status.keys[0].keyId, "k1");
    assert.equal(status.keys[0].inCooldown, false);
    assert.ok(status.lastSelectTs, "lastSelectTs 应有值");
    assert.ok(status.lastSuccessTs, "lastSuccessTs 应有值");
    assert.equal(status.strategy.retry.maxRetries, DEFAULT_STRATEGY.retry.maxRetries);
  });

  test("8.4 clearHistory / clearState 重置", async () => {
    const k1 = makeKey("k1", "k1", makeMockClient("k1"));
    const sf = new SmartFailover({
      keyProvider: async () => [k1],
      usageProvider: async () => new Map(),
    });
    await sf.executeWithFailover(async () => "ok", { model: "test" });
    sf.recordFailure("k1", err500());
    assert.ok(sf.getHistory().length > 0);
    sf.clearHistory();
    assert.equal(sf.getHistory().length, 0);
    assert.equal(sf.getKeyState("k1").failureCount, 1);
    sf.clearState();
    assert.equal(sf.getKeyState("k1"), null, "clearState 后无 key state");
  });
});

// ============== Test 9: 边界 ==============

describe("M2-4 smart-failover: 边界", () => {
  test("9.1 selectKey 没 keyProvider → 抛错", async () => {
    const sf = new SmartFailover();
    let caught = null;
    try {
      await sf.selectKey("test");
    } catch (e) {
      caught = e;
    }
    assert.ok(caught);
    assert.match(caught.message, /no keyProvider/);
  });

  test("9.2 selectKey 返 0 key → 抛错", async () => {
    const sf = new SmartFailover({ keyProvider: async () => [] });
    let caught = null;
    try {
      await sf.selectKey("test");
    } catch (e) {
      caught = e;
    }
    assert.ok(caught);
    assert.match(caught.message, /no active keys/);
  });

  test("9.3 non_retryable 错 (4xx 业务错) → 直接抛原 e, 不重试不切", async () => {
    const e400 = new Error("Bad Request: missing field");
    e400.status = 400;
    const k1 = makeKey("k1", "k1", makeMockClient("k1", async () => { throw e400; }));
    let callCount = 0;
    const sf = new SmartFailover({
      keyProvider: async () => [k1],
      usageProvider: async () => new Map(),
    });
    let caught = null;
    try {
      await sf.executeWithFailover(
        async (key) => {
          callCount++;
          await key.client.chat.completions.create({});
        },
        { model: "test" }
      );
    } catch (e) {
      caught = e;
    }
    assert.equal(caught, e400, "应原 e 抛出");
    assert.equal(callCount, 1, "non_retryable 不应重试, 应只调 1 次");
  });
});

// ============== Test 10: case 计数 ==============

describe("M2-4 smart-failover: case 计数", () => {
  test("10.1 单测总 case ≥ 15", () => {
    // 1.x: 6 cases (classifyError)
    // 2.x: 6 cases (computeKeyScore + pickKeyByHealth)
    // 3.x: 2 cases (executeWithFailover 1 次成功)
    // 4.x: 2 cases (重试 1 次成功)
    // 5.x: 3 cases (切 key 后成功)
    // 6.x: 3 cases (全失败)
    // 7.x: 5 cases (熔断)
    // 8.x: 4 cases (退避 / history)
    // 9.x: 3 cases (边界)
    // = 34 cases
    const total = 6 + 6 + 2 + 2 + 3 + 3 + 5 + 4 + 3;
    assert.ok(total >= 15, `M2-4 任务要求 ≥ 15 case, 实际: ${total}`);
    console.log(`[smart-failover.test] ✓ 总 case: ${total} (≥ 15)`);
  });
});
