// M5 Day 1: 验证 agent-registry 正确注册 3 个 agent
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";

const ROOT = process.cwd();
const __require = createRequire(import.meta.url);
const jitiFactory = __require(`${ROOT}/node_modules/.pnpm/jiti@1.21.7/node_modules/jiti/lib/index.js`);
const jiti = jitiFactory(import.meta.url, {
  interopDefault: true,
  esmResolve: true,
  cache: false,
  alias: { "@/lib": join(ROOT, "src/lib") },
});

describe("agent-registry smoke", () => {
  test("3 个 agent 全部注册成功", async () => {
    const { listAgents } = jiti(`${ROOT}/src/lib/agent-registry.ts`);
    jiti(`${ROOT}/src/lib/agents/source.ts`);
    jiti(`${ROOT}/src/lib/agents/greet.ts`);
    jiti(`${ROOT}/src/lib/agents/followup.ts`);
    await new Promise(r => setTimeout(r, 100));

    const list = listAgents();
    const names = list.map(a => a.name).sort();
    console.log("  registered:", names.join(", "));
    assert.deepEqual(names, ["followup", "greet", "source"]);
  });

  test("每个 agent maxDurationSec = 180", async () => {
    const { getAgent } = jiti(`${ROOT}/src/lib/agent-registry.ts`);
    for (const name of ["source", "greet", "followup"]) {
      const a = getAgent(name);
      assert.equal(a.maxDurationSec, 180, `${name} maxDuration`);
    }
  });

  test("重复 register 幂等覆盖, 不抛错 (2026-11-26 修正)", async () => {
    const { registerAgent, getAgent, listAgents } = jiti(`${ROOT}/src/lib/agent-registry.ts`);
    const before = getAgent("source");
    assert.ok(before, "source 应已注册");

    // 原行为是「重复注册抛错」。但 Next dev 的 HMR 会让 agent 模块二次求值,
    // 而 registry 挂在 globalThis 上跨求值存活 ⇒ 同一个 agent 二次注册是正常现象,
    // 抛错会让 /api/agent/{source,greet,followup,im-trigger} 4 个 GET 全 500
    // (dev 日志实测累计 182 次 already registered)。
    // 现行为: 幂等覆盖 + warn, 同名只保留一份, 以最后一次注册为准。
    assert.doesNotThrow(() =>
      registerAgent({
        name: "source",
        description: "dup",
        inputSchema: { parse: () => ({ success: true }) },
        maxDurationSec: 1,
        errors: [],
        run: () => Promise.resolve({}),
      })
    );
    const names = listAgents().map((a) => a.name);
    assert.equal(
      names.filter((n) => n === "source").length,
      1,
      "同名 agent 在 registry 里只应有一份"
    );
    assert.equal(getAgent("source").description, "dup", "应以最后一次注册为准");

    // 还原, 避免污染同进程后续断言
    registerAgent(before);
    assert.equal(getAgent("source").description, before.description, "应可还原为原 agent");
  });
});
