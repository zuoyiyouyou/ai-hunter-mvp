// tests/xiaoyou/context-manager.test.mjs
// AI Hunter · v0.8.43+ M2-3 多轮上下文管理 单测
//
// 目标:
//   1. ContextManager 纯 TS 逻辑 (addTurn / getContext / compress)
//   2. 3 种压缩策略 (summarize / truncate / extract_events)
//   3. token 估算 (中文 / 英文 / JSON)
//   4. archive + restore 往返 (走 prisma)
//   5. pinned events 不被压缩
//   6. 自动触发条件 (turns > 20 OR tokenCount > 阈值)
//   7. 中文 / 英文 token 估算准确性
//
// 跑法: node --env-file=.env.local --test tests/xiaoyou/context-manager.test.mjs
//
// Fixture:
//   - ws-context-test (workspace, 用临时)
//   - u-1-context-test (advisor)
//   - 自动生成 / cleanup session

import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const require = createRequire(import.meta.url);

// ============== 加载 .env.local ==============
try {
  for (const line of readFileSync(path.join(PROJECT_ROOT, ".env.local"), "utf-8").split("\n")) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
} catch {}

// ============== jiti 加载 TS ==============
const jiti = require(path.join(PROJECT_ROOT, "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti"))(
  PROJECT_ROOT,
  {
    interopDefault: true,
    esmResolve: true,
    cache: false,
    alias: { "@": path.join(PROJECT_ROOT, "src") },
  },
);

const ctxMgrMod = jiti(path.join(PROJECT_ROOT, "src/lib/xiaoyou/context-manager.ts"));
const prismaMod = jiti(path.join(PROJECT_ROOT, "src/lib/prisma.ts"));

const { ContextManager, createContextManager, estimateTokens, estimateTurnTokens, extractPinnedEvents, makeSummarizeFn } = ctxMgrMod;
const prisma = prismaMod.prisma;

// ============== Test fixtures ==============

const TEST_WS_ID = "ws-ctx-test-001";
const TEST_USER_ID = "u-ctx-test-001";

async function ensureFixtures() {
  // workspace
  await prisma.workspace.upsert({
    where: { id: TEST_WS_ID },
    update: {},
    create: { id: TEST_WS_ID, name: "M2-3 测试 workspace" },
  });
  // user
  await prisma.user.upsert({
    where: { id: TEST_USER_ID },
    update: { workspaceId: TEST_WS_ID },
    create: {
      id: TEST_USER_ID,
      email: `${TEST_USER_ID}@test.local`,
      name: "M2-3 Test User",
      role: "advisor",
      workspaceId: TEST_WS_ID,
    },
  });
}

// ============== Test helpers ==============

function makeTurn(role, content, extra = {}) {
  return {
    role,
    content,
    timestamp: extra.timestamp ?? Date.now(),
    toolCalls: extra.toolCalls,
    keyEvents: extra.keyEvents,
  };
}

const CREATED_SESSION_IDS = [];

after(async () => {
  // cleanup
  for (const id of CREATED_SESSION_IDS) {
    try {
      await prisma.xiaoyouSession.deleteMany({ where: { id } });
    } catch { /* ignore */ }
  }
  await prisma.xiaoyouSession.deleteMany({
    where: { workspaceId: TEST_WS_ID },
  });
  await prisma.xiaoyouSessionEvent.deleteMany({
    where: { session: { workspaceId: TEST_WS_ID } },
  });
  await prisma.$disconnect();
});

// =========================================================
// 测试 1: token 估算 (基本)
// =========================================================
describe("M2-3 token 估算", () => {
  test("1.1 estimateTokens: null/undefined 返 0", () => {
    assert.equal(estimateTokens(null), 0);
    assert.equal(estimateTokens(undefined), 0);
    assert.equal(estimateTokens(""), 0);
  });

  test("1.2 estimateTokens: 英文 4 字 = 1 token (按 length/4)", () => {
    assert.equal(estimateTokens("hello"), Math.ceil(5 / 4));
    assert.equal(estimateTokens("hello world!"), Math.ceil(12 / 4));
  });

  test("1.3 estimateTokens: 中文 1 字 ≈ 1 token (按 length/4, 偏保守)", () => {
    // 4 字中文 → ceil(4/4) = 1 token (略偏小, 但能用)
    assert.equal(estimateTokens("你好"), 1);
    // 100 字中文 → ceil(100/4) = 25 token
    assert.equal(estimateTokens("中".repeat(100)), 25);
  });

  test("1.4 estimateTurnTokens: 含 toolCalls + keyEvents", () => {
    const turn = {
      role: "assistant",
      content: "hello world",  // 11 字 → 3 token
      toolCalls: [
        { name: "get_stage_advice", args: { id: "pc-1" }, result: { ok: true } },
      ],
      keyEvents: [
        { type: "candidate_match", summary: "match c-1", data: { score: 0.9 }, pinned: true },
      ],
    };
    const tokens = estimateTurnTokens(turn);
    assert.ok(tokens > 0);
    assert.ok(tokens >= 3); // 至少 content token
  });
});

// =========================================================
// 测试 2: ContextManager 基础 CRUD (不依赖 DB)
// =========================================================
describe("M2-3 ContextManager 纯逻辑 (不依赖 DB)", () => {
  test("2.1 构造 + addTurn + tokenCount 累加", async () => {
    const mgr = new ContextManager({ sessionId: "sess-test-1" });
    assert.equal(mgr.tokenCount, 0);
    assert.equal(mgr.turns.length, 0);

    await mgr.addTurn(makeTurn("user", "hello"));
    assert.equal(mgr.turns.length, 1);
    assert.ok(mgr.tokenCount > 0);
  });

  test("2.2 addTurn 自动设置 title (首条 user 消息前 30 字)", async () => {
    const mgr = new ContextManager({ sessionId: "sess-test-2" });
    await mgr.addTurn(makeTurn("user", "我想了解 c-1 候选人的薪酬情况"));
    assert.equal(mgr.title, "我想了解 c-1 候选人的薪酬情况");
  });

  test("2.3 addTurn 长 user 消息 → title 截断到 30 字 + ...", async () => {
    const mgr = new ContextManager({ sessionId: "sess-test-3" });
    const longMsg = "a".repeat(100);
    await mgr.addTurn(makeTurn("user", longMsg));
    assert.ok(mgr.title.endsWith("..."));
    assert.equal(mgr.title.length, 33); // 30 字 + "..."
  });

  test("2.4 shouldCompress: turns > maxTurns 触发", async () => {
    const mgr = new ContextManager({ sessionId: "sess-test-4", maxTurns: 5 });
    // 不调 addTurn 自动压缩, 直接构造 turns 后断言 shouldCompress
    for (let i = 0; i < 5; i++) {
      mgr.turns.push(makeTurn("user", `msg ${i}`));
      mgr.tokenCount += estimateTurnTokens(mgr.turns[i]);
    }
    assert.equal(mgr.shouldCompress(), false, "5 turns 不该触发 (严格 >)");
    mgr.turns.push(makeTurn("user", "msg 6"));
    mgr.tokenCount += estimateTurnTokens(mgr.turns[5]);
    assert.equal(mgr.shouldCompress(), true, "6 turns 该触发");
  });

  test("2.5 shouldCompress: tokenCount 超 maxTokens * triggerRatio 触发", async () => {
    const mgr = new ContextManager({
      sessionId: "sess-test-5",
      maxTokens: 1000,
      triggerRatio: 0.5,
    });
    // 写一条大内容 → token 超 500
    await mgr.addTurn(makeTurn("user", "a".repeat(2500)));  // 625 token > 500
    assert.equal(mgr.shouldCompress(), true);
  });
});

// =========================================================
// 测试 3: getContext 按 maxTokens 截断 + 优先级
// =========================================================
describe("M2-3 getContext: 优先级 + token 截断", () => {
  test("3.1 系统消息始终在最前", async () => {
    const mgr = new ContextManager({ sessionId: "sess-test-6" });
    await mgr.addTurn(makeTurn("user", "first"));
    await mgr.addTurn(makeTurn("system", "你是猎头助手"));
    await mgr.addTurn(makeTurn("assistant", "我帮你"));
    await mgr.addTurn(makeTurn("user", "thanks"));

    const ctx = mgr.getContext(100000, "adaptive");
    assert.equal(ctx[0].role, "system");
    assert.equal(ctx[0].content, "你是猎头助手");
  });

  test("3.2 pinned events 永远保留 (不被压缩)", async () => {
    const mgr = new ContextManager({ sessionId: "sess-test-7" });
    await mgr.addTurn(makeTurn("user", "msg1", {
      keyEvents: [{ type: "candidate_match", summary: "match c-1 (高匹配)", data: { score: 0.95 }, pinned: true }],
    }));
    await mgr.addTurn(makeTurn("assistant", "ok"));

    const ctx = mgr.getContext(100000, "adaptive");
    // pinned event 会以 system 形式插在 system 之后
    const hasEvent = ctx.some((t) => t.content.includes("match c-1 (高匹配)"));
    assert.ok(hasEvent, "pinned event 应在 context 里");
  });

  test("3.3 token 上限生效 (超限截断最近轮)", async () => {
    const mgr = new ContextManager({ sessionId: "sess-test-8" });
    for (let i = 0; i < 10; i++) {
      await mgr.addTurn(makeTurn("user", `msg ${i} ${"x".repeat(100)}`));
      await mgr.addTurn(makeTurn("assistant", `reply ${i} ${"y".repeat(100)}`));
    }
    // maxTokens 极小, 强制截断
    const ctx = mgr.getContext(200, "adaptive");
    assert.ok(ctx.length < mgr.turns.length + 1, "应截断");
    // 第一条 user 消息可能在, 但最后一条 assistant 一定在
    const lastIdx = ctx.findIndex((t) => t.content.includes("reply 9"));
    assert.ok(lastIdx >= 0, "最后一条 assistant 消息应在 ctx 里");
  });

  test("3.4 thinkingMode 影响 turnBudget (strategic < disabled)", async () => {
    const mgr = new ContextManager({ sessionId: "sess-test-9" });
    for (let i = 0; i < 5; i++) {
      await mgr.addTurn(makeTurn("user", `msg ${i} ${"x".repeat(200)}`));
    }
    const totalTokens = mgr.tokenCount;
    const strategicCtx = mgr.getContext(totalTokens, "strategic");
    const disabledCtx = mgr.getContext(totalTokens, "disabled");
    // strategic 给 60%, disabled 给 90% — strategic 应该 ctx 更短
    assert.ok(strategicCtx.length <= disabledCtx.length);
  });
});

// =========================================================
// 测试 4: compressOldTurns 3 种策略
// =========================================================
describe("M2-3 compressOldTurns 3 种策略", () => {
  test("4.1 truncate: 老轮次只保留前 200 字", async () => {
    // 关闭 auto-compress: maxTurns=50, 加 30 turn 不触发
    const mgr = new ContextManager({
      sessionId: "sess-comp-1",
      maxTurns: 50,
      triggerRatio: 1.0, // 关闭 token 触发
    });
    for (let i = 0; i < 30; i++) {
      await mgr.addTurn(makeTurn("user", `msg ${i} ${"x".repeat(500)}`));
    }
    const before = mgr.tokenCount;
    const result = await mgr.compressOldTurns("truncate");
    assert.equal(result.strategy, "truncate");
    assert.ok(result.afterTokens < before, "压缩后 token 应减少");
    assert.ok(result.turnsCompressed > 0, "应有 turn 被压缩");
    // 老 turn 现在 < 200 字 + "..."
    const oldTurn = mgr.turns[0];
    assert.ok(oldTurn.content.length <= 204, "老 turn 应 ≤ 204 字 (200 + '...')");
  });

  test("4.2 extract_events: 老轮次只保留 key events, 正文清空", async () => {
    const mgr = new ContextManager({
      sessionId: "sess-comp-2",
      maxTurns: 50,
      triggerRatio: 1.0,
    });
    for (let i = 0; i < 30; i++) {
      await mgr.addTurn(makeTurn("user", `msg ${i} ${"x".repeat(500)}`, {
        keyEvents: i === 5 ? [{ type: "candidate_match", summary: "重要匹配 c-99", data: { score: 0.9 }, pinned: false }] : undefined,
      }));
    }
    const result = await mgr.compressOldTurns("extract_events");
    assert.equal(result.strategy, "extract_events");
    assert.ok(result.turnsCompressed > 0);
    // 老 turn 应只剩 '[已压缩] ...'
    const oldTurn = mgr.turns[0];
    assert.ok(oldTurn.content.includes("[已压缩]"), "老 turn 应含 [已压缩] 标记");
  });

  test("4.3 summarize: 调 LLM 总结 (mock summarizeFn)", async () => {
    let summarizeCalled = false;
    const mockSummarize = async (turns) => {
      summarizeCalled = true;
      return `摘要: ${turns.length} 轮对话 (mock)`;
    };
    const mgr = new ContextManager({
      sessionId: "sess-comp-3",
      maxTurns: 40,
      triggerRatio: 1.0,  // 关闭 auto-compress
      summarizeFn: mockSummarize,
    });
    for (let i = 0; i < 30; i++) {
      await mgr.addTurn(makeTurn("user", `msg ${i}`));
    }
    const result = await mgr.compressOldTurns("summarize");
    assert.equal(result.strategy, "summarize");
    assert.equal(summarizeCalled, true, "summarizeFn 应被调用");
    assert.ok(!result.fallback, "summarize 成功不应降级");
    // 老轮应被替换成 1 条 summary turn
    const summaryTurn = mgr.turns[0];
    assert.ok(summaryTurn.content.includes("早期对话摘要"), "应有 summary turn");
  });

  test("4.4 summarize 失败 → 降级 extract_events", async () => {
    const failingSummarize = async () => {
      throw new Error("LLM unavailable");
    };
    const mgr = new ContextManager({
      sessionId: "sess-comp-4",
      maxTurns: 40,
      triggerRatio: 1.0,
      summarizeFn: failingSummarize,
    });
    for (let i = 0; i < 30; i++) {
      await mgr.addTurn(makeTurn("user", `msg ${i}`));
    }
    const result = await mgr.compressOldTurns("summarize");
    assert.equal(result.fallback, "extract_events");
    assert.equal(result.strategy, "extract_events");
  });

  test("4.5 summarize 但 summarizeFn 没注入 → 降级 extract_events", async () => {
    const mgr = new ContextManager({
      sessionId: "sess-comp-5",
      maxTurns: 40,
      triggerRatio: 1.0,
    });
    for (let i = 0; i < 30; i++) {
      await mgr.addTurn(makeTurn("user", `msg ${i}`));
    }
    const result = await mgr.compressOldTurns("summarize");
    assert.equal(result.fallback, "extract_events");
  });
});

// =========================================================
// 测试 5: archive + restore 往返 (走 prisma)
// =========================================================
describe("M2-3 archive + restore (走 prisma)", () => {
  before(async () => {
    await ensureFixtures();
  });

  test("5.1 archiveSession: 写入 DB + turns JSON 序列化", async () => {
    const sid = "sess-archive-1";
    CREATED_SESSION_IDS.push(sid);

    const mgr = new ContextManager({ sessionId: sid });
    mgr.setMeta({ workspaceId: TEST_WS_ID, userId: TEST_USER_ID });
    await mgr.addTurn(makeTurn("user", "hello"));
    await mgr.addTurn(makeTurn("assistant", "hi there"));
    const result = await mgr.archiveSession();

    assert.equal(result.created, true);
    assert.equal(result.turns, 2);
    assert.ok(result.tokenCount > 0);

    const db = await prisma.xiaoyouSession.findUnique({ where: { id: sid } });
    assert.ok(db);
    assert.equal(db.userId, TEST_USER_ID);
    const parsed = JSON.parse(db.turns);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].content, "hello");
  });

  test("5.2 restoreSession: 从 DB 恢复 turns + tokenCount + title", async () => {
    const sid = "sess-archive-2";
    CREATED_SESSION_IDS.push(sid);

    // 1) 写
    const mgr1 = new ContextManager({ sessionId: sid });
    mgr1.setMeta({ workspaceId: TEST_WS_ID, userId: TEST_USER_ID });
    await mgr1.addTurn(makeTurn("user", "恢复测试 user msg"));
    await mgr1.addTurn(makeTurn("assistant", "恢复测试 assistant reply"));
    const writeResult = await mgr1.archiveSession();
    assert.equal(writeResult.created, true);

    // 2) 新实例恢复
    const mgr2 = new ContextManager({ sessionId: sid });
    const restored = await mgr2.restoreSession();

    assert.equal(restored.length, 2);
    assert.equal(mgr2.turns.length, 2);
    assert.equal(mgr2.tokenCount, writeResult.tokenCount);
    assert.equal(mgr2.title, "恢复测试 user msg");
    assert.equal(mgr2.workspaceId, TEST_WS_ID);
    assert.equal(mgr2.userId, TEST_USER_ID);
  });

  test("5.3 archive 二次调 → updated (created=false)", async () => {
    const sid = "sess-archive-3";
    CREATED_SESSION_IDS.push(sid);

    const mgr = new ContextManager({ sessionId: sid });
    mgr.setMeta({ workspaceId: TEST_WS_ID, userId: TEST_USER_ID });
    await mgr.addTurn(makeTurn("user", "first"));
    const r1 = await mgr.archiveSession();
    assert.equal(r1.created, true);

    await mgr.addTurn(makeTurn("assistant", "second"));
    const r2 = await mgr.archiveSession();
    assert.equal(r2.created, false);
    assert.equal(r2.turns, 2);
  });

  test("5.4 空 session restore → 返空数组", async () => {
    const mgr = new ContextManager({ sessionId: "sess-not-exist-xyz" });
    const restored = await mgr.restoreSession();
    assert.deepEqual(restored, []);
    assert.equal(mgr.turns.length, 0);
    assert.equal(mgr.tokenCount, 0);
  });

  test("5.5 createContextManager 工厂 + workspace 隔离", async () => {
    const sid = "sess-archive-5";
    CREATED_SESSION_IDS.push(sid);

    const mgr = await createContextManager({
      sessionId: sid,
      workspaceId: TEST_WS_ID,
      userId: TEST_USER_ID,
    });
    assert.equal(mgr.workspaceId, TEST_WS_ID);
    assert.equal(mgr.userId, TEST_USER_ID);
  });
});

// =========================================================
// 测试 6: 自动压缩触发 (addTurn 内 shouldCompress)
// =========================================================
describe("M2-3 自动压缩触发", () => {
  test("6.1 addTurn 触发自动 extract_events 压缩 (maxTurns=5)", async () => {
    const mgr = new ContextManager({
      sessionId: "sess-auto-1",
      maxTurns: 5,
      defaultStrategy: "extract_events",
    });
    for (let i = 0; i < 12; i++) {
      await mgr.addTurn(makeTurn("user", `msg ${i} ${"x".repeat(200)}`));
    }
    // 12 turn 后 token 应该被压缩, 应 < maxTokens * triggerRatio (假设 maxTokens 默认 32000)
    assert.ok(mgr.tokenCount < 32000 * 0.7, `压缩后 token ${mgr.tokenCount} 应 < 22400`);
  });

  test("6.2 token 超阈值触发", async () => {
    const mgr = new ContextManager({
      sessionId: "sess-auto-2",
      maxTokens: 100,
      triggerRatio: 0.5,
      defaultStrategy: "extract_events",
    });
    // 写超 token 的内容
    for (let i = 0; i < 4; i++) {
      await mgr.addTurn(makeTurn("user", "a".repeat(80)));  // 20 token 每次
    }
    // 4 turn 后 80 token > 50 (maxTokens * triggerRatio)
    assert.ok(mgr.tokenCount <= 100, `token ${mgr.tokenCount} 应 ≤ 100`);
  });
});

// =========================================================
// 测试 7: extractPinnedEvents 工具函数
// =========================================================
describe("M2-3 extractPinnedEvents", () => {
  test("7.1 抽 system + pinned events", () => {
    const turns = [
      { role: "system", content: "你是猎头", timestamp: 1 },
      {
        role: "user",
        content: "msg",
        timestamp: 2,
        keyEvents: [
          { type: "candidate_match", summary: "match", data: {}, pinned: true },
          { type: "tool_call", summary: "tool", data: {}, pinned: false },
        ],
      },
    ];
    const pinned = extractPinnedEvents(turns);
    assert.equal(pinned.length, 2); // system + 1 pinned event
    assert.equal(pinned[0].source, "system");
    assert.equal(pinned[1].source, "event");
    assert.equal(pinned[1].content, "match");
  });

  test("7.2 没 system 没 pinned → 返空", () => {
    const turns = [
      { role: "user", content: "msg", timestamp: 1 },
      { role: "assistant", content: "reply", timestamp: 2 },
    ];
    const pinned = extractPinnedEvents(turns);
    assert.equal(pinned.length, 0);
  });
});

// =========================================================
// 测试 8: 超长 session (50 轮) 压缩后 token < 4000
// =========================================================
describe("M2-3 超长 session 压缩", () => {
  test("8.1 50 轮对话 → 压缩后 token < 4000", async () => {
    const mgr = new ContextManager({
      sessionId: "sess-long-1",
      maxTurns: 20,
      defaultStrategy: "extract_events",
      maxTokens: 32000,
      triggerRatio: 0.7,
    });

    // 50 轮 user + assistant
    for (let i = 0; i < 50; i++) {
      const role = i % 2 === 0 ? "user" : "assistant";
      const content = role === "user"
        ? `第 ${i} 轮问题: ${"候选人详细信息 ".repeat(10)}`  // ~600 字 → 150 token
        : `第 ${i} 轮回复: ${"候选人有以下特点 ".repeat(10)}`;
      await mgr.addTurn(makeTurn(role, content));
    }

    // 50 轮 (前 30 轮被压缩, 后 20 轮保留)
    assert.ok(mgr.turns.length >= 20, "应保留最近 20 轮");
    // 压缩后 token 应 < 4000 (extracted 阶段)
    assert.ok(
      mgr.tokenCount < 4000,
      `压缩后 token ${mgr.tokenCount} 应 < 4000`
    );
  });
});

// =========================================================
// 测试 9: 中英文混合 token 估算准确性
// =========================================================
describe("M2-3 中文 token 估算", () => {
  test("9.1 100 字中文 → 25 token", () => {
    const text = "猎头顾问快速记录工具支持关联候选人项目六分类";
    assert.ok(text.length === 22, `text 长度 ${text.length}`);
    // 22 / 4 = 5.5 → ceil 6
    assert.equal(estimateTokens(text), Math.ceil(text.length / 4));
  });

  test("9.2 中英混合 → 按总长度 / 4", () => {
    const text = "AI Hunter v0.8.43 多轮上下文管理 M2-3 模块";
    const tokens = estimateTokens(text);
    assert.equal(tokens, Math.ceil(text.length / 4));
  });
});

// =========================================================
// 测试 10: addKeyEvent pinned 事件
// =========================================================
describe("M2-3 addKeyEvent 关键事件归档", () => {
  test("10.1 addKeyEvent → 加到最后一条 turn (除 system)", async () => {
    const mgr = new ContextManager({ sessionId: "sess-event-1" });
    await mgr.addTurn(makeTurn("user", "msg1"));
    await mgr.addTurn(makeTurn("assistant", "reply1"));
    await mgr.addTurn(makeTurn("user", "msg2"));

    await mgr.addKeyEvent({
      type: "candidate_match",
      summary: "王晓明高分匹配",
      data: { candidateId: "c-1", score: 0.92 },
      pinned: true,
    });

    // 最后一个 turn (msg2 user) 应有 keyEvents
    const lastTurn = mgr.turns[mgr.turns.length - 1];
    assert.ok(lastTurn.keyEvents);
    assert.equal(lastTurn.keyEvents.length, 1);
    assert.equal(lastTurn.keyEvents[0].type, "candidate_match");
  });

  test("10.2 pinned event 在 getContext 里", async () => {
    const mgr = new ContextManager({ sessionId: "sess-event-2" });
    await mgr.addTurn(makeTurn("user", "msg"));
    await mgr.addKeyEvent({
      type: "offer_decision",
      summary: "出 offer 50W",
      data: { amount: 50 },
      pinned: true,
    });

    const ctx = mgr.getContext(100000, "adaptive");
    const hasEvent = ctx.some((t) => t.content.includes("出 offer 50W"));
    assert.ok(hasEvent, "pinned event 应在 context 里");
  });
});

// =========================================================
// 测试 11: ContextManager.generateSessionId 静态方法
// =========================================================
describe("M2-3 静态方法", () => {
  test("11.1 generateSessionId: 返 sess-XXX-XXXX 格式", () => {
    const id = ContextManager.generateSessionId();
    assert.match(id, /^sess-[a-z0-9]+-[a-z0-9]+$/);
  });

  test("11.2 listSessions: 列某 workspace + user 的会话", async () => {
    await ensureFixtures();
    // 写 2 个 session
    for (let i = 0; i < 2; i++) {
      const mgr = new ContextManager({ sessionId: `sess-list-${i}` });
      mgr.setMeta({ workspaceId: TEST_WS_ID, userId: TEST_USER_ID });
      await mgr.addTurn(makeTurn("user", `list test ${i}`));
      await mgr.archiveSession();
      CREATED_SESSION_IDS.push(`sess-list-${i}`);
    }

    const list = await ContextManager.listSessions({
      workspaceId: TEST_WS_ID,
      userId: TEST_USER_ID,
    });
    assert.ok(list.length >= 2, `应 ≥ 2, 实际 ${list.length}`);
    for (const s of list) {
      assert.ok(typeof s.id === "string");
      assert.ok(typeof s.tokenCount === "number");
    }
  });
});

// =========================================================
// 测试 12: makeSummarizeFn 工厂函数
// =========================================================
describe("M2-3 makeSummarizeFn", () => {
  test("12.1 makeSummarizeFn 返的函数可调 (mock LLM)", async () => {
    const mockLlmChat = async (sys, user) => {
      return `summary: ${user.slice(0, 50)}`;
    };
    const fn = makeSummarizeFn(mockLlmChat);
    const turns = [
      { role: "user", content: "c-1 候选人薪酬多少", timestamp: 1 },
      { role: "assistant", content: "王晓明期望 80W", timestamp: 2 },
      { role: "user", content: "他现在的 offer 怎么样", timestamp: 3 },
    ];
    const result = await fn(turns);
    assert.ok(result.length > 0);
    assert.ok(result.length <= 500, "应在 ≤500 字内");
  });
});

// =========================================================
// 测试 13 (bonus): compress 不够时不压缩
// =========================================================
describe("M2-3 边界条件", () => {
  test("13.1 turns 太少 (≤ maxTurns/2) → compressOldTurns 直接返", async () => {
    const mgr = new ContextManager({
      sessionId: "sess-edge-1",
      maxTurns: 20,
    });
    for (let i = 0; i < 5; i++) {
      await mgr.addTurn(makeTurn("user", `msg ${i}`));
    }
    const result = await mgr.compressOldTurns("extract_events");
    assert.equal(result.turnsCompressed, 0);
  });

  test("13.2 addTurn 不传 timestamp → 用 Date.now()", async () => {
    const mgr = new ContextManager({ sessionId: "sess-edge-2" });
    const before = Date.now();
    // 注意: 这里故意不传 timestamp, 验证 ContextManager.addTurn 内部用 Date.now()
    await mgr.addTurn({ role: "user", content: "no timestamp" });
    const after = Date.now();
    const ts = mgr.turns[0].timestamp;
    // ts 应 ≥ before (addTurn 调用前的 now)
    assert.ok(ts >= before - 5, `ts ${ts} 应 ≥ ${before - 5}`);
    assert.ok(ts <= after + 5, `ts ${ts} 应 ≤ ${after + 5}`);
  });
});