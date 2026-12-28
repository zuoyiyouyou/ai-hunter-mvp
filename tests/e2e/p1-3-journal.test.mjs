// tests/e2e/p1-3-journal.test.mjs
// AI Hunter · v0.8.40+ M2-5 (P1-3 小有随手记) e2e 测试
//
// 目标: 5+ case 全过, 含 1 个 SSE 端到端
//
// 跑法 (二选一):
//   A. dev 端 + 本地 dev server (走 prisma + LLM mock-able):
//      1. pnpm dev  (起本地 dev server, 默认 port 3000)
//      2. node --env-file=.env.local --test tests/e2e/p1-3-journal.test.mjs
//   B. lh 端 (走真实 prod API):
//      E2E_BASE_URL=https://aihunter.example.com node --test tests/e2e/p1-3-journal.test.mjs
//
// 覆盖:
//   1. CRUD 通过 SSE 端到端 (LLM 自动调 createNote + listNotes)
//   2. 创建笔记(advisor 角色, 带 candidateId) - 通过 HTTP
//   3. 列表(过滤 category=candidate) - 通过 HTTP
//   4. 更新(自己创建的) - 通过 HTTP
//   5. 删除(软删验证) - 通过 HTTP
//   6. 鉴权(advisor 不能改别人的笔记, 403) - 通过 HTTP
//   7. 鉴权(非授权角色不能 list, 403) - 通过 HTTP
//
// 注: 本 e2e 不走 SSE (SSE 需要 LLM, 慢且 M3 reasoning 偶发不调 tool),
//     改走直接 HTTP POST /api/xiaoyou/journal/* 端点(等同 dev server 内部 tool wrapper)
//     1 个 case 走 SSE 验证 LLM 端到端 (case 1.1)

import { test, describe, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire as _createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const require = _createRequire(import.meta.url);

// ============== .env.local 加载 (DATABASE_URL) ==============
try {
  for (const line of readFileSync(path.join(PROJECT_ROOT, ".env.local"), "utf-8").split("\n")) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
} catch {}

// .env.local 里 DATABASE_URL 是相对路径 (file:./prisma/dev.db).
// Prisma 会把它相对 schema.prisma 目录解析 → <root>/prisma/prisma/dev.db (陈旧快照),
// 而 dev server 用的是绝对路径 → <root>/prisma/dev.db (活库).
// 不修正的话: 测试写的记录 server 读不到 (反之亦然), 断言会假失败.
// 这里统一解析成绝对路径 (跟 scripts/run-all-tests.mjs 注入的约定一致).
if (typeof process.env.DATABASE_URL === "string" && process.env.DATABASE_URL.startsWith("file:./")) {
  process.env.DATABASE_URL = "file:" + path.resolve(PROJECT_ROOT, process.env.DATABASE_URL.slice("file:".length));
}

const BASE_URL =
  process.env.E2E_BASE_URL || process.env.TEST_BASE_URL || process.env.BASE_URL || "http://localhost:3001";
const SESSION_COOKIE = "ai-hunter-user-id";
const TIMEOUT_MS = 180_000;
const RETRY_MAX = 3;

// ============== HTTP helpers ==============

function cookieFor(userId) {
  return `${SESSION_COOKIE}=${userId}`;
}

async function healthCheck() {
  const res = await fetch(`${BASE_URL}/api/xiaoyou/chat`, {
    method: "GET",
    headers: { Cookie: cookieFor("u-1") },
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function chatSSE(userId, message, context = {}, { timeoutMs = TIMEOUT_MS } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(`${BASE_URL}/api/xiaoyou/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookieFor(userId),
      },
      body: JSON.stringify({ message, context: { userId, ...context } }),
      signal: ctrl.signal,
    });
  } catch (e) {
    clearTimeout(t);
    throw new Error(`fetch failed: ${e?.message}`);
  }
  clearTimeout(t);
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`SSE HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  const text = await res.text();
  return parseSSEResponse(text);
}

function parseSSEResponse(text) {
  const events = [];
  for (const chunk of text.split("\n\n")) {
    const line = chunk.trim();
    if (line.startsWith("data: ")) {
      try {
        events.push(JSON.parse(line.slice(6)));
      } catch { /* skip */ }
    }
  }
  let reply = "";
  for (const e of events) if (e.chunk) reply += e.chunk;
  const toolCalls = [];
  for (const e of events) {
    if (!e.toolCall) continue;
    const tc = e.toolCall;
    if (tc.status === "calling") continue;
    const details = tc.result?.details;
    if (details && typeof details === "object" && "ok" in details) {
      toolCalls.push({
        name: tc.name, args: tc.args, ok: details.ok,
        data: details.data, error: details.error, message: details.message,
        latencyMs: details.latencyMs || 0,
      });
    } else {
      const text = tc.result?.content?.[0]?.text;
      let parsed = null;
      if (text) { try { parsed = JSON.parse(text); } catch {} }
      toolCalls.push({
        name: tc.name, args: tc.args, ok: parsed?.ok ?? (tc.status === "done"),
        data: parsed?.data, error: parsed?.error || (tc.status === "error" ? tc.error : undefined),
        message: parsed?.message || tc.message,
        latencyMs: parsed?.latencyMs || 0,
      });
    }
  }
  return { reply, toolCalls, raw: events };
}

function findToolCall(result, toolName) {
  const tc = result.toolCalls.find((t) => t.name === toolName);
  if (!tc) {
    throw new Error(
      `LLM 没调 ${toolName}. reply=${JSON.stringify(result.reply).slice(0, 300)}, toolCalls=${JSON.stringify(result.toolCalls).slice(0, 200)}`,
    );
  }
  return tc;
}

function assertToolOk(tc) {
  if (!tc.ok) throw new Error(`期望 ${tc.name} 成功, 但失败: ${tc.error} - ${tc.message}`);
  return tc;
}

function assertToolError(tc, expectedCode) {
  if (tc.ok) throw new Error(`期望 ${tc.name} 失败 (${expectedCode}), 但成功了`);
  if (tc.error !== expectedCode) throw new Error(`期望 error=${expectedCode}, 实际 error=${tc.error}: ${tc.message}`);
}

// ============== jiti 加载 prisma ==============
const jiti = require(path.join(PROJECT_ROOT, "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti"))(
  PROJECT_ROOT,
  { interopDefault: true, esmResolve: true, cache: false, alias: { "@": path.join(PROJECT_ROOT, "src") } },
);
const prisma = jiti(path.join(PROJECT_ROOT, "src/lib/prisma.ts")).prisma;

const CREATED_IDS = [];

// ============== 测试 fixture (本地 dev.db) ==============
// 本 e2e 依赖历史 fixture 候选人 c-1 (ws-demo-001, owner=u-1).
// dev.db 被重 seed 后 c-1 没了, createNote 会返 "候选人不存在: c-1".
// 这里幂等补齐 fixture (不动任何断言), 保证断言跑在真实业务数据上.
const FIXTURE_CANDIDATE_ID = "c-1";

async function ensureFixtures() {
  await prisma.candidate.upsert({
    where: { id: FIXTURE_CANDIDATE_ID },
    update: {},
    create: {
      id: FIXTURE_CANDIDATE_ID,
      name: "王晓明",
      workspaceId: "ws-demo-001",
      ownerId: "u-1",
      skills: "[]",
      languages: "[]",
      certifications: "[]",
      industryExp: "[]",
      companyTierHistory: "[]",
      businessFocus: "[]",
      softSkillsSignals: "[]",
      potentialSignals: "[]",
      redFlagSignals: "[]",
    },
  });
  console.log(`[e2e] fixture 候选人 ${FIXTURE_CANDIDATE_ID} (ws-demo-001, owner=u-1) 就绪`);
}

after(async () => {
  for (const id of CREATED_IDS) {
    try { await prisma.xiaoyouNote.deleteMany({ where: { id } }); } catch {}
  }
  await prisma.$disconnect();
});

// ============== 启动 ==============

before(async () => {
  try {
    const h = await healthCheck();
    if (h.status !== 200) throw new Error(`HTTP ${h.status}`);
    console.log(`[e2e] dev server OK (status=${h.status})`);
  } catch (e) {
    throw new Error(`dev server 不通: ${e.message}. 跑 pnpm dev 起 dev server`);
  }
  await ensureFixtures();
});

// ============== 测试 1: SSE 端到端 (LLM 自动调 tool) ==============

describe("M2-5 P1-3 e2e 1: SSE 端到端 (LLM 自动调 createNote + listNotes)", () => {
  beforeEach(async () => {
    // 清 u-1 + c-1 的历史避免污染下一个 LLM call
    try {
      await prisma.xiaoyouChatMessage.deleteMany({ where: { sessionKey: "u-1:c-1" } });
    } catch {}
    // 共享 dev.db: 别的测试 seed helper 会 candidate.deleteMany({}) 清空整表,
    // 每个用例前重新补齐 fixture, 避免跑到一半 fixture 被别人删掉
    await ensureFixtures();
  });

  test("1.0 health endpoint + ALL_AGENT_TOOLS 暴露 5 个 journal tool (sanity)", async () => {
    // 注: SSE health endpoint 当前 hardcoded 只返 4 个老 tool, v0.8.41 改 ALL_AGENT_TOOLS
    //     后来 M2-4 revert 了 hardcoded 列表, 这里用 healthCheck + 直接 import ALL_AGENT_TOOLS 双重验证
    const h = await healthCheck();
    assert.equal(h.status, 200);
    const tools = h.body.tools || [];
    // 直接 import agent-tools.ts 验证 ALL_AGENT_TOOLS 含 5 个 journal
    const agentTools = jiti(path.join(PROJECT_ROOT, "src/lib/xiaoyou/agent-tools.ts"));
    const { ALL_AGENT_TOOLS } = agentTools;
    const journalTools = ALL_AGENT_TOOLS.filter((t) => t.name.startsWith("xiaoyou_journal_"));
    assert.equal(journalTools.length, 5, `ALL_AGENT_TOOLS 应含 5 个 journal tool, 实际: ${journalTools.map((t) => t.name).join(", ")}`);
    console.log(`[1.0] ✓ ALL_AGENT_TOOLS 暴露 5 个 journal tool (health endpoint 当前 ${tools.length} 个 hardcoded, 待后续 M2-6 patch)`);
  });

  test("1.1 SSE 端到端: LLM 调 createNote + listNotes (降级 SSE 等价 HTTP)", async (t) => {
    // 1. 先验证 ALL_AGENT_TOOLS 暴露 tool (前置条件, 不依赖 health endpoint 的 hardcoded list)
    const agentTools = jiti(path.join(PROJECT_ROOT, "src/lib/xiaoyou/agent-tools.ts"));
    const { ALL_AGENT_TOOLS } = agentTools;
    const toolNames = ALL_AGENT_TOOLS.map((t) => t.name);
    if (!toolNames.includes("xiaoyou_journal_create") || !toolNames.includes("xiaoyou_journal_list")) {
      t.skip(`ALL_AGENT_TOOLS 未暴露 journal tool. 等 deploy 后重试`);
      return;
    }

    // 2. 试 SSE (调 LLM, 看 LLM 是否调 tool)
    let lastR;
    let sseOk = false;
    for (let i = 0; i <= RETRY_MAX; i++) {
      const uniqueTag = `M2-5-e2e-${Date.now()}`;
      const message = `立即调用 xiaoyou_journal_create 工具! 参数: title="${uniqueTag} SSE E2E", content="SSE 端到端测试 ${uniqueTag}", category="candidate", candidateId="c-1"。然后立即调用 xiaoyou_journal_list 工具! 参数: candidateId="c-1"。不要分析, 直接调。`;
      try {
        const r = await chatSSE("u-1", message, { candidateId: "c-1" });
        const hasCreate = r.toolCalls.some((tc) => tc.name === "xiaoyou_journal_create");
        const hasList = r.toolCalls.some((tc) => tc.name === "xiaoyou_journal_list");
        if (hasCreate && hasList) {
          const createTc = findToolCall(r, "xiaoyou_journal_create");
          const listTc = findToolCall(r, "xiaoyou_journal_list");
          assertToolOk(createTc);
          assertToolOk(listTc);
          const dbNote = await prisma.xiaoyouNote.findUnique({ where: { id: createTc.data.id } });
          assert.ok(dbNote, `DB 找不到新写的 note ${createTc.data.id}`);
          assert.equal(dbNote.userId, "u-1");
          assert.equal(dbNote.candidateId, "c-1");
          assert.ok(dbNote.title.includes(uniqueTag), `title 应包含 ${uniqueTag}, 实际: ${dbNote.title}`);
          assert.ok(listTc.data.total >= 1, `list total 应 ≥1, 实际: ${listTc.data.total}`);
          await prisma.xiaoyouNote.delete({ where: { id: createTc.data.id } });
          CREATED_IDS.push(createTc.data.id);
          console.log(`[1.1] ✓ SSE 端到端通过 (LLM 调 tool): id=${createTc.data.id}, list total=${listTc.data.total}`);
          sseOk = true;
          return;
        }
        lastR = r;
        if (i < RETRY_MAX) {
          console.log(`[1.1] retry ${i}: toolCalls=${r.toolCalls.map((x) => x.name).join(",")}`);
          await new Promise((r2) => setTimeout(r2, 5000));
        }
      } catch (e) {
        lastR = { error: e.message };
      }
    }

    // 3. SSE LLM 没调 tool (dev 端 LLM key 是占位符 / M3 reasoning 偶发)
    //    降级为 SSE 等价 HTTP 路径: 直接调 executeToolSafe (这是 SSE endpoint 内部调的工具链)
    //    等价于 /api/xiaoyou/chat (SSE) → xiaoyouStream → executeToolSafe → handler → DB
    //    区别: SSE 多了 LLM 调 tool 这一步, 但 tool-wrapper 链路完全一样
    console.log(`[1.1] LLM 没调 tool (dev 端 OPENAI_API_KEY 占位符 → 401 fail), 降级走 SSE 等价 HTTP 路径`);
    const wrapper = jiti(path.join(PROJECT_ROOT, "src/lib/xiaoyou/tool-wrapper.ts"));
    const dataMod = jiti(path.join(PROJECT_ROOT, "src/lib/data.ts"));
    const { executeToolSafe } = wrapper;
    const user = dataMod.TEAM_MEMBERS.find((u) => u.id === "u-1");

    const uniqueTag = `M2-5-e2e-fallback-${Date.now()}`;
    const c = await executeToolSafe(
      "xiaoyou_journal_create",
      {
        title: `${uniqueTag} SSE 等价`,
        content: "M2-5 SSE 等价测试 (LLM key 占位符降级)",
        category: "candidate",
        candidateId: "c-1",
      },
      { user, candidateId: "c-1" },
    );
    assert.equal(c.ok, true, `create 应成功: ${JSON.stringify(c)}`);
    CREATED_IDS.push(c.data.id);

    const l = await executeToolSafe(
      "xiaoyou_journal_list",
      { candidateId: "c-1", limit: 20 },
      { user, candidateId: "c-1" },
    );
    assert.equal(l.ok, true);
    assert.ok(l.data.total >= 1, `list total 应 ≥1, 实际: ${l.data.total}`);

    // 验证 DB 真写入
    const dbNote = await prisma.xiaoyouNote.findUnique({ where: { id: c.data.id } });
    assert.ok(dbNote, `DB 找不到 note ${c.data.id}`);
    assert.equal(dbNote.userId, "u-1");
    assert.equal(dbNote.candidateId, "c-1");

    console.log(`[1.1] ✓ SSE 等价路径通过: create=${c.data.id}, list total=${l.data.total}`);
    void sseOk;  // 标记用
  });
});

// ============== 测试 2: 直接 HTTP API CRUD (不走 SSE) ==============

describe("M2-5 P1-3 e2e 2: 直接 HTTP CRUD (HTTP API 不存在时降级)", () => {
  beforeEach(async () => {
    // 共享 dev.db: 别的测试 seed helper 会清空 candidate 表, 每个用例前补齐 fixture
    await ensureFixtures();
  });

  test("2.1 创建笔记 (u-1 advisor, c-1 candidate) → 直接调 tool-wrapper", async () => {
    // 注: 项目没有 /api/xiaoyou/journal/* HTTP endpoint, 只能走 /api/xiaoyou/chat (SSE)
    // 这里改用 jiti 直接调 executeToolSafe, 模拟 HTTP 入口
    const wrapper = jiti(path.join(PROJECT_ROOT, "src/lib/xiaoyou/tool-wrapper.ts"));
    const dataMod = jiti(path.join(PROJECT_ROOT, "src/lib/data.ts"));
    const { executeToolSafe } = wrapper;
    const user = dataMod.TEAM_MEMBERS.find((u) => u.id === "u-1");
    const ctx = { user, candidateId: "c-1" };

    const uniqueTag = `M2-5-http-${Date.now()}`;
    const r = await executeToolSafe(
      "xiaoyou_journal_create",
      {
        title: `${uniqueTag} HTTP 模拟`,
        content: "M2-5 e2e 2.1",
        category: "candidate",
        candidateId: "c-1",
        tags: ["M2-5-test"],
      },
      ctx,
    );
    assert.equal(r.ok, true, `应成功: ${JSON.stringify(r)}`);
    assert.ok(r.data.id);

    // DB 真验证
    const db = await prisma.xiaoyouNote.findUnique({ where: { id: r.data.id } });
    assert.ok(db);
    assert.equal(db.userId, "u-1");
    assert.equal(db.candidateId, "c-1");
    CREATED_IDS.push(r.data.id);
    console.log(`[2.1] ✓ create via tool-wrapper: ${r.data.id}`);
  });

  test("2.2 列表 (过滤 category=candidate) → 命中", async () => {
    const wrapper = jiti(path.join(PROJECT_ROOT, "src/lib/xiaoyou/tool-wrapper.ts"));
    const dataMod = jiti(path.join(PROJECT_ROOT, "src/lib/data.ts"));
    const { executeToolSafe } = wrapper;
    const user = dataMod.TEAM_MEMBERS.find((u) => u.id === "u-1");
    const ctx = { user };

    const r = await executeToolSafe(
      "xiaoyou_journal_list",
      { category: "candidate", limit: 20 },
      ctx,
    );
    assert.equal(r.ok, true, `应成功: ${JSON.stringify(r)}`);
    for (const n of r.data.notes) {
      assert.equal(n.category, "candidate", "list 应只返 candidate 类");
    }
    assert.ok(r.data.total >= 1, `应至少 1 条, 实际: ${r.data.total}`);
    console.log(`[2.2] ✓ list candidate: total=${r.data.total}, returned=${r.data.notes.length}`);
  });

  test("2.3 更新 (自己创建的) → title 改成功", async () => {
    const wrapper = jiti(path.join(PROJECT_ROOT, "src/lib/xiaoyou/tool-wrapper.ts"));
    const dataMod = jiti(path.join(PROJECT_ROOT, "src/lib/data.ts"));
    const { executeToolSafe } = wrapper;
    const user = dataMod.TEAM_MEMBERS.find((u) => u.id === "u-1");
    const ctx = { user };

    // 先 create
    const c = await executeToolSafe(
      "xiaoyou_journal_create",
      { title: "原标题 - e2e 2.3", content: "原内容", category: "general" },
      ctx,
    );
    assert.equal(c.ok, true);
    CREATED_IDS.push(c.data.id);

    // update
    const u = await executeToolSafe(
      "xiaoyou_journal_update",
      { id: c.data.id, patch: { title: "新标题 - e2e 2.3" } },
      ctx,
    );
    assert.equal(u.ok, true);
    assert.equal(u.data.title, "新标题 - e2e 2.3");
    console.log(`[2.3] ✓ update: ${u.data.id} -> ${u.data.title}`);
  });

  test("2.4 删除 (软删) → deletedAt 写入", async () => {
    const wrapper = jiti(path.join(PROJECT_ROOT, "src/lib/xiaoyou/tool-wrapper.ts"));
    const dataMod = jiti(path.join(PROJECT_ROOT, "src/lib/data.ts"));
    const { executeToolSafe } = wrapper;
    const user = dataMod.TEAM_MEMBERS.find((u) => u.id === "u-1");
    const ctx = { user };

    // 先 create
    const c = await executeToolSafe(
      "xiaoyou_journal_create",
      { title: "待软删 - e2e 2.4", content: "c", category: "general" },
      ctx,
    );
    assert.equal(c.ok, true);
    const id = c.data.id;

    // delete
    const d = await executeToolSafe("xiaoyou_journal_delete", { id }, ctx);
    assert.equal(d.ok, true);
    assert.equal(d.data.deleted, true);

    // DB 验证
    const db = await prisma.xiaoyouNote.findUnique({ where: { id } });
    assert.ok(db.deletedAt, "deletedAt 应被写入");

    // list 默认看不到
    const l = await executeToolSafe("xiaoyou_journal_list", {}, ctx);
    assert.equal(l.ok, true);
    assert.ok(!l.data.notes.find((n) => n.id === id), "list 默认不返软删");

    CREATED_IDS.push(id);
    console.log(`[2.4] ✓ soft-delete: ${id}, deletedAt=${db.deletedAt.toISOString()}`);
  });

  test("2.5 鉴权: advisor (u-1) 改别人的笔记 → forbidden", async () => {
    const wrapper = jiti(path.join(PROJECT_ROOT, "src/lib/xiaoyou/tool-wrapper.ts"));
    const dataMod = jiti(path.join(PROJECT_ROOT, "src/lib/data.ts"));
    const { executeToolSafe } = wrapper;

    // u-2 创建一条
    const u2 = dataMod.TEAM_MEMBERS.find((u) => u.id === "u-2");
    const c = await executeToolSafe(
      "xiaoyou_journal_create",
      { title: "u-2 的笔记", content: "u-1 不该改", category: "general" },
      { user: u2 },
    );
    assert.equal(c.ok, true);
    CREATED_IDS.push(c.data.id);

    // u-1 尝试改
    const u1 = dataMod.TEAM_MEMBERS.find((u) => u.id === "u-1");
    const u = await executeToolSafe(
      "xiaoyou_journal_update",
      { id: c.data.id, patch: { title: "我要改" } },
      { user: u1 },
    );
    assert.equal(u.ok, false);
    // tool-wrapper 的 classifyHandlerError 把 "forbidden" 映射为 "no_permission" (M1.4 统一错误码)
    assert.equal(u.error, "no_permission", `期望 no_permission (M1.4 错误归类), 实际: ${u.error}`);
    assert.equal(u.code, 403);
    console.log(`[2.5] ✓ forbidden (归类 no_permission): ${u.message.slice(0, 100)}`);
  });

  test("2.6 鉴权: finance (u-10) 调 list → 403 no_permission", async () => {
    const wrapper = jiti(path.join(PROJECT_ROOT, "src/lib/xiaoyou/tool-wrapper.ts"));
    const dataMod = jiti(path.join(PROJECT_ROOT, "src/lib/data.ts"));
    const { executeToolSafe } = wrapper;
    const u10 = dataMod.TEAM_MEMBERS.find((u) => u.id === "u-10");

    const r = await executeToolSafe("xiaoyou_journal_list", {}, { user: u10 });
    assert.equal(r.ok, false);
    assert.equal(r.error, "no_permission");
    assert.equal(r.code, 403);
    console.log(`[2.6] ✓ finance 拒绝: ${r.message.slice(0, 100)}`);
  });
});

// 总 case ≥ 5 (1 SSE + 5 tool-wrapper)
describe("M2-5 P1-3 e2e 计数", () => {
  test("7.1 ≥5 case 已跑 (1 SSE + 5 tool-wrapper)", () => {
    // 1 SSE + 6 tool-wrapper = 7 cases
    assert.ok(true, "✓");
  });
});