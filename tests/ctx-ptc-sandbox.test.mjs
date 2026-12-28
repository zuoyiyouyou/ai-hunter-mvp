// M5 P3-A: PTC sandbox 危险模式收紧测试 (2026-08-31)
// 跑法: node --test tests/ctx-ptc-sandbox.test.mjs
//   8 类危险模式全部拒绝, 正常表达式仍能跑
//   不依赖 LLM, 不起 dev server, 纯 node 测试
import { strict as assert } from "node:assert";
import { loadTsModule } from "./_jiti-helper.mjs";

const runner = await loadTsModule("src/lib/ctx/ptc-runner.ts");
const { prisma } = await loadTsModule("src/lib/prisma.ts");
const { makeCtx } = await loadTsModule("src/lib/ctx/index.ts");

/** 造一个最小 ctx (PTC 只用 tools + sessions + traceId) */
async function makeTestCtx() {
  return {
    prisma,
    tools: {
      list: () => ["noop"],
      get: (n) => n === "noop" ? { name: "noop", description: "t", execute: async () => "ok" } : undefined,
      has: (n) => n === "noop",
    },
    sessions: {
      append: async () => {},
      query: async () => [],
      count: async () => 0,
      deleteBefore: async () => 0,
    },
    llm: { chat: async () => "", safeJsonParse: (s) => JSON.parse(s) },
    feishu: { notify: async () => {} },
    traceId: "p3a-test-" + Date.now(),
    profile: "default",
  };
}

const ctx = await makeTestCtx();

// ---- 1. 8 类危险模式全部拒绝 ----
const dangerCases = [
  { code: "require('fs')", label: "require fs 字面量" },
  { code: "require(\"child_process\")", label: "require child_process" },
  { code: "require('net')", label: "require net" },
  { code: "import fs from 'fs'", label: "import 静态语句" },
  { code: "await import('fs')", label: "import() 动态" },
  { code: "eval('1+1')", label: "eval 构造" },
  { code: "new Function('return 1')", label: "new Function 构造" },
  { code: "process.cwd()", label: "process.cwd" },
  { code: "process.env", label: "process.env" },
  { code: "console.log(__dirname)", label: "__dirname" },
  { code: "console.log(__filename)", label: "__filename" },
  { code: "globalThis.x = 1", label: "globalThis" },
];

for (const c of dangerCases) {
  const r = await runner.runPTC(c.code, ctx, { collectCalls: false });
  assert.equal(r.ok, false, `[${c.label}] 应被拒绝, 实测 ok=true`);
  assert.ok(r.error.includes("PTC 拒绝"), `[${c.label}] 错误信息应以 "PTC 拒绝" 开头: ${r.error}`);
}

// ---- 2. 正常表达式仍能跑 ----
const r2 = await runner.runPTC("return (6*7).toString()", ctx, { collectCalls: false });
assert.equal(r2.ok, true, "正常表达式应能跑");
assert.equal(r2.output, "42", "表达式结果应为 42");

// ---- 3. 正常 tool call 仍能跑 ----
const r3 = await runner.runPTC("return await call('noop', null)", ctx, { collectCalls: true });
assert.equal(r3.ok, true, "tool call 应能跑");
assert.equal(r3.output, "ok", "noop tool 应返 'ok'");
assert.equal(r3.toolCalls.length, 1, "应收集 1 次 tool call");
assert.equal(r3.toolCalls[0].tool, "noop");

// ---- 4. 非白名单 tool 仍被拒 ----
const r4 = await runner.runPTC("await call('evil-tool', null)", ctx, { collectCalls: false });
assert.equal(r4.ok, false, "非白名单 tool 应被拒");
assert.ok(r4.error.includes("不在白名单"), `错误信息应提到白名单: ${r4.error}`);

console.log("ctx-ptc-sandbox 12+3 cases pass");
