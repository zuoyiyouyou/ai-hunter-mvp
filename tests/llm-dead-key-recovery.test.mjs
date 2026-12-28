// LLM dead key 自动复活 —— 回归测试 (2026-11-26)
//
// 背景 (真实生产缺陷, 可从代码直接证明):
//   1. 硬错误 (401/403/429) → 调用点写 `entry.alive = false`
//   2. initClientsAsync() 首行 `if (clientPool.length > 0) return;`
//      ⇒ 池非空 ⇒ 永不重新初始化 ⇒ dead key 永不复活
//   3. MiniMax Token Plan 的 429 在生产是高频事件 ⇒ 一次限流把整池打死,
//      该进程内后续所有 LLM 调用都落到 "All LLM keys failed" 分支
//
// 修法:
//   - markEntryDead(): 统一标记 + 记 deadAt
//   - reviveExpiredKeys(): 冷却期满 (默认 60s) 自动复活; DB key 同时复位 isDead
//   - ensureInit(): 每次调用顺带做一次复活检查 (纯内存, 无 IO)
//
// 覆盖:
//   [1] markEntryDead 记 deadAt 并置 alive=false
//   [2] 冷却期内不复活, 冷却期满复活
//   [3] 非硬错误标记 (无 deadAt) 不自动复活
//   [4] ensureInit 在 initTried=true 后仍会复活 (旧代码这里直接 return)
//   [5] env key 标记 dead 不碰 DB (生产走 .env fallback, DB 供给池是空的)
//   [6] 整池全 dead 时不会卡死在"永不复活"

import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { loadTsModule } from "./_jiti-helper.mjs";

// 冷却期调短, 让测试不用等 60s
process.env.LLM_DEAD_COOLDOWN_MS = "1000";

const pool = await loadTsModule("src/lib/llm-pool.ts");
const {
  clientPool,
  markEntryDead,
  reviveExpiredKeys,
  ensureInit,
  DEAD_COOLDOWN_MS,
} = pool;

// 造一个不真发请求的假 entry
const mkEntry = (name, source = "env") => ({
  name,
  key: "fake-key",
  baseURL: "https://example.invalid/v1",
  client: null,
  alive: true,
  source,
});

before(() => {
  clientPool.length = 0;
});

after(() => {
  clientPool.length = 0;
});

describe("[1] markEntryDead 统一标记", () => {
  test("置 alive=false 且记 deadAt", () => {
    const e = mkEntry("env:primary");
    clientPool.length = 0;
    clientPool.push(e);

    const before = Date.now();
    markEntryDead(e, new Error("429 rate limited"));
    const after = Date.now();

    assert.equal(e.alive, false, "必须置 alive=false");
    assert.equal(typeof e.deadAt, "number", "必须记 deadAt");
    assert.ok(e.deadAt >= before && e.deadAt <= after, "deadAt 应是标记时刻");
  });
});

describe("[2] 冷却期与复活", () => {
  test("冷却期内不复活", () => {
    const e = mkEntry("env:primary");
    clientPool.length = 0;
    clientPool.push(e);
    markEntryDead(e, new Error("429"));

    const revived = reviveExpiredKeys(Date.now());
    assert.equal(revived, 0, "冷却期内不应复活");
    assert.equal(e.alive, false, "冷却期内仍应 dead");
  });

  test("冷却期满后自动复活", () => {
    const e = mkEntry("env:primary");
    clientPool.length = 0;
    clientPool.push(e);
    markEntryDead(e, new Error("429"));

    // 模拟冷却期满
    const revived = reviveExpiredKeys(Date.now() + DEAD_COOLDOWN_MS + 1);
    assert.equal(revived, 1, "冷却期满应复活 1 个");
    assert.equal(e.alive, true, "复活后 alive 应为 true");
    assert.equal(e.deadAt, undefined, "复活后应清掉 deadAt");
  });

  test("已活着的 key 不受影响", () => {
    const alive = mkEntry("env:secondary");
    clientPool.length = 0;
    clientPool.push(alive);

    const revived = reviveExpiredKeys(Date.now() + DEAD_COOLDOWN_MS * 10);
    assert.equal(revived, 0);
    assert.equal(alive.alive, true);
    assert.equal(alive.deadAt, undefined);
  });
});

describe("[3] 非硬错误标记不自动复活", () => {
  test("没有 deadAt 的 dead entry 不会被自动复活", () => {
    const e = mkEntry("env:primary");
    clientPool.length = 0;
    clientPool.push(e);
    e.alive = false; // 模拟 refreshLLMClients 之外的其它置位路径

    const revived = reviveExpiredKeys(Date.now() + DEAD_COOLDOWN_MS * 100);
    assert.equal(revived, 0, "无 deadAt 的不应自动复活");
    assert.equal(e.alive, false);
  });
});

describe("[4] ensureInit 在 initTried 后仍做复活检查", () => {
  test("ensureInit 不会因为 initTried=true 而跳过复活", async () => {
    const e = mkEntry("env:primary");
    clientPool.length = 0;
    clientPool.push(e);
    markEntryDead(e, new Error("429"));

    // 让 deadAt 看起来已经过了冷却期
    e.deadAt = Date.now() - DEAD_COOLDOWN_MS - 1;

    await ensureInit();
    assert.equal(e.alive, true, "ensureInit 应触发复活 —— 旧实现在 initTried=true 时直接 return");
  });
});

describe("[5] env key 不碰 DB", () => {
  test("标记 env key dead 不会抛错 (生产 DB 供给池为空, 不能依赖 DB)", () => {
    const e = mkEntry("env:primary", "env");
    clientPool.length = 0;
    clientPool.push(e);
    assert.doesNotThrow(() => markEntryDead(e, new Error("401 unauthorized")));
    assert.equal(e.alive, false);
  });
});

describe("[6] 整池全 dead 不会卡死", () => {
  test("全部 key dead 后, 冷却期满能整体恢复", async () => {
    const entries = [mkEntry("env:primary"), mkEntry("env:secondary")];
    clientPool.length = 0;
    clientPool.push(...entries);
    for (const e of entries) markEntryDead(e, new Error("429"));

    assert.equal(
      entries.filter((e) => e.alive).length,
      0,
      "此刻应全部 dead",
    );

    // 冷却期满后再走一次正常调用入口 (ensureInit)
    for (const e of entries) e.deadAt = Date.now() - DEAD_COOLDOWN_MS - 1;
    await ensureInit();

    assert.equal(
      entries.filter((e) => e.alive).length,
      2,
      "冷却期满后应整体恢复 —— 否则进程内 LLM 永久失效",
    );
  });
});
