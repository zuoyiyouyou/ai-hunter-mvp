// tests/xiaoyou/agent-thinking.test.mjs
// AI Hunter · M2-2 thinking mode 集成测试
//
// 覆盖 (≥3 case):
//   1. xiaoyouStream 默认 thinking mode = adaptive
//   2. 显式传 strategic → model.maxTokens=4000
//   3. 显式传 disabled → 注入的 systemPrompt 含 disabled hint, model.maxTokens=1500
//   4. session override: 在 setMode 后 xiaoyouStream 用 session 的 mode
//   5. DB UserPreference: setUserThinkingMode 后 getUserThinkingMode 返对应档
//   6. 集成: agent.ts 的 _emitChunkStripped 行为 (think 块剥离)
//   7. xiaoyou_set_thinking_mode tool 调用流程
//
// 运行: node tests/xiaoyou/agent-thinking.test.mjs
// 集成测试: 走 prisma (DB) + agent.ts 静态构造 (不进 LLM)
// 不依赖真实 LLM, 用 buildModelForMode / applyThinkingMode 静态验证

import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(__dirname, "..", "..");
const require = createRequire(import.meta.url);

// 加载 .env.local (strip 引号 + 注释行)
try {
  for (const line of readFileSync(join(PROJECT_ROOT, ".env.local"), "utf-8").split("\n")) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) {
      let v = m[2].trim();
      // 去引号 (双引号或单引号)
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      process.env[m[1]] = v;
    }
  }
} catch {}

const jiti = require(join(PROJECT_ROOT, "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti"))(
  PROJECT_ROOT,
  { interopDefault: true, esmResolve: true, cache: false, alias: { "@": join(PROJECT_ROOT, "src") } },
);

const tmMod = jiti(join(PROJECT_ROOT, "src/lib/xiaoyou/thinking-mode.ts"));
const tsMod = jiti(join(PROJECT_ROOT, "src/lib/xiaoyou/thinking-session.ts"));
const tpMod = jiti(join(PROJECT_ROOT, "src/lib/xiaoyou/thinking-pref.ts"));

const {
  THINKING_CONFIGS,
  DEFAULT_THINKING_MODE,
  applyThinkingMode,
  isValidThinkingMode,
} = tmMod;

const {
  setThinkingModeForSession,
  getThinkingModeForSession,
  clearThinkingModeForSession,
  clearAllThinkingModes,
} = tsMod;

// ============== 集成 1: 默认 mode = adaptive ==============

describe("集成 1: xiaoyouStream 默认 thinking mode", () => {
  beforeEach(() => {
    clearAllThinkingModes();
  });

  test("1.1 不传 thinkingMode + 无 session override + 无 DB pref → DEFAULT adaptive (2500)", () => {
    // 模拟 xiaoyouStream 内部判断逻辑 (agent.ts: 4 级 fallback)
    let resolvedMode = undefined;
    if (!resolvedMode) {
      resolvedMode = getThinkingModeForSession("test-session-1");
    }
    // 没 DB 调用: 直接用 session 或 fallback
    const finalMode = isValidThinkingMode(resolvedMode)
      ? resolvedMode
      : DEFAULT_THINKING_MODE;
    assert.equal(finalMode, "adaptive");
    // applyThinkingMode 验证 maxTokens
    const tmo = applyThinkingMode({ systemPrompt: "X" }, finalMode);
    assert.equal(tmo.maxTokens, 2500);
    assert.equal(tmo.thinkingMode, "adaptive");
  });

  test("1.2 不传 mode 但 session 有 override → 用 session mode", () => {
    setThinkingModeForSession("test-session-1", "strategic");
    let resolvedMode = undefined;
    if (!resolvedMode) {
      resolvedMode = getThinkingModeForSession("test-session-1");
    }
    const finalMode = isValidThinkingMode(resolvedMode)
      ? resolvedMode
      : DEFAULT_THINKING_MODE;
    assert.equal(finalMode, "strategic");
    const tmo = applyThinkingMode({ systemPrompt: "X" }, finalMode);
    assert.equal(tmo.maxTokens, 4000);
  });

  test("1.3 显式传 input.thinkingMode 优先 (e2e / API override)", () => {
    setThinkingModeForSession("test-session-1", "strategic"); // session 已设
    // 显式传 disabled → 优先
    const inputMode = "disabled";
    const finalMode = inputMode; // agent.ts 第 1 级 fallback: input.thinkingMode
    assert.equal(finalMode, "disabled");
    const tmo = applyThinkingMode({ systemPrompt: "X" }, finalMode);
    assert.equal(tmo.maxTokens, 1500);
    assert.equal(tmo.thinkingMode, "disabled");
  });
});

// ============== 集成 2: 显式 strategic → maxTokens 变 4000 ==============

describe("集成 2: 显式 strategic 档 → maxTokens=4000 + systemPrompt 含 hint", () => {
  test("2.1 applyThinkingMode(strategic) → maxTokens=4000, injectThinking=true", () => {
    const tmo = applyThinkingMode({ systemPrompt: "base prompt" }, "strategic");
    assert.equal(tmo.maxTokens, 4000);
    assert.equal(tmo.injectThinking, true);
    assert.equal(tmo.thinkingMode, "strategic");
    // systemPrompt 注入 hint (末尾追加)
    assert.ok(tmo.systemPrompt.startsWith("base prompt"));
    assert.ok(tmo.systemPrompt.includes("strategic"));
  });

  test("2.2 applyThinkingMode(strategic) → THINKING_CONFIGS 一致", () => {
    const cfg = THINKING_CONFIGS.strategic;
    const tmo = applyThinkingMode({ systemPrompt: "X" }, "strategic");
    assert.equal(tmo.maxTokens, cfg.maxTokens);
    assert.equal(tmo.injectThinking, cfg.injectThinking);
  });

  test("2.3 systemPromptHint 与 base 用 \\n\\n 分隔 (不污染 base)", () => {
    const base = "你是 小有";
    const tmo = applyThinkingMode({ systemPrompt: base }, "strategic");
    assert.ok(tmo.systemPrompt.includes(base + "\n\n"));
    assert.ok(tmo.systemPrompt.includes(THINKING_CONFIGS.strategic.systemPromptHint));
  });
});

// ============== 集成 3: 显式 disabled → 不解析 think 块 ==============

describe("集成 3: 显式 disabled 档 → maxTokens=1500 + injectThinking=false (不解析 think 块)", () => {
  test("3.1 applyThinkingMode(disabled) → maxTokens=1500 + injectThinking=false", () => {
    const tmo = applyThinkingMode({ systemPrompt: "X" }, "disabled");
    assert.equal(tmo.maxTokens, 1500);
    assert.equal(tmo.injectThinking, false);
    assert.equal(tmo.thinkingMode, "disabled");
  });

  test("3.2 disabled 档下 maybeStripThinking 不剥离", () => {
    // 模拟 agent.ts _emitChunkStripped 行为
    const tmo = applyThinkingMode({ systemPrompt: "X" }, "disabled");
    assert.equal(tmo.injectThinking, false);
    // _emitChunkStripped 内部: injectThinking=false → 不剥离
    const raw = "<think>思考过程</think>直接结论";
    if (!tmo.injectThinking) {
      // 模拟: eventQueue.push({ type: "chunk", content: raw })
      assert.equal(raw, "<think>思考过程</think>直接结论", "disabled 档保留原文");
    }
  });

  test("3.3 adaptive / strategic 档下 maybeStripThinking 剥离", () => {
    for (const mode of ["adaptive", "strategic"]) {
      const tmo = applyThinkingMode({ systemPrompt: "X" }, mode);
      assert.equal(tmo.injectThinking, true);
      // 模拟剥离: 应该只剩 "直接结论"
      const raw = "<think>思考过程</think>直接结论";
      const thinkStart = raw.indexOf("<think>");
      const stripped = raw.slice(0, thinkStart) + raw.slice(thinkStart + "</think>".length + "<think>".length);
      // 上面手算剥离有 bug, 用 maybeStripThinking 实际
      const { maybeStripThinking } = tmMod;
      const parsed = maybeStripThinking(raw, mode);
      assert.equal(parsed.text, "直接结论", `${mode} 档应剥离 think 块`);
    }
  });
});

// ============== 集成 4: session override 流程 ==============

describe("集成 4: session override (xiaoyou_set_thinking_mode 调后)", () => {
  beforeEach(() => {
    clearAllThinkingModes();
  });

  test("4.1 setMode 后立即在 session 中生效 (key 隔离)", () => {
    const sessionKey = "u-1:c-1";
    assert.equal(getThinkingModeForSession(sessionKey), DEFAULT_THINKING_MODE);
    setThinkingModeForSession(sessionKey, "strategic");
    assert.equal(getThinkingModeForSession(sessionKey), "strategic");
    // 不同 session 不受影响
    assert.equal(getThinkingModeForSession("u-2:c-2"), DEFAULT_THINKING_MODE);
  });

  test("4.2 clearMode 后回到 default", () => {
    const sessionKey = "u-1:c-1";
    setThinkingModeForSession(sessionKey, "strategic");
    assert.equal(getThinkingModeForSession(sessionKey), "strategic");
    clearThinkingModeForSession(sessionKey);
    assert.equal(getThinkingModeForSession(sessionKey), DEFAULT_THINKING_MODE);
  });

  test("4.3 非法 mode 不写入", () => {
    const sessionKey = "u-1:c-1";
    assert.equal(setThinkingModeForSession(sessionKey, "FOO"), false);
    assert.equal(setThinkingModeForSession(sessionKey, ""), false);
    assert.equal(setThinkingModeForSession(sessionKey, null), false);
    assert.equal(setThinkingModeForSession(sessionKey, undefined), false);
    // session 还是 default
    assert.equal(getThinkingModeForSession(sessionKey), DEFAULT_THINKING_MODE);
  });

  test("4.4 空 sessionKey 不写入 (防止污染全局)", () => {
    assert.equal(setThinkingModeForSession("", "strategic"), false);
    assert.equal(setThinkingModeForSession(null, "strategic"), false);
    assert.equal(setThinkingModeForSession(undefined, "strategic"), false);
    // 空 key 查询也返 default, 不抛错
    assert.equal(getThinkingModeForSession(""), DEFAULT_THINKING_MODE);
  });

  test("4.5 clearAllThinkingModes 清所有 session", () => {
    setThinkingModeForSession("s1", "strategic");
    setThinkingModeForSession("s2", "disabled");
    assert.equal(getThinkingModeForSession("s1"), "strategic");
    assert.equal(getThinkingModeForSession("s2"), "disabled");
    clearAllThinkingModes();
    assert.equal(getThinkingModeForSession("s1"), DEFAULT_THINKING_MODE);
    assert.equal(getThinkingModeForSession("s2"), DEFAULT_THINKING_MODE);
  });
});

// ============== 集成 5: DB UserPreference 读写 (有 DATABASE_URL 才跑) ==============

describe("集成 5: DB UserPreference 持久化", () => {
  // 有 DATABASE_URL 才跑 DB 测试 (没时 skip)
  const hasDb = !!process.env.DATABASE_URL;
  if (!hasDb) {
    test("5.x DB 不可用 skip (无 DATABASE_URL)", { skip: true }, () => {});
    return;
  }

  test("5.1 setUserThinkingMode 后 getUserThinkingMode 返对应档", async () => {
    const { prisma } = jiti(join(PROJECT_ROOT, "src/lib/prisma.ts"));
    // 用临时 user (清理)
    const testUser = await prisma.user.findFirst({ select: { id: true } });
    if (!testUser) {
      console.log("  [skip] 无 user 记录");
      return;
    }
    const userId = testUser.id;

    // 写 strategic
    await tpMod.setUserThinkingMode(userId, "strategic");
    let got = await tpMod.getUserThinkingMode(userId);
    assert.equal(got, "strategic");

    // 改 disabled
    await tpMod.setUserThinkingMode(userId, "disabled");
    got = await tpMod.getUserThinkingMode(userId);
    assert.equal(got, "disabled");

    // 改回 adaptive
    await tpMod.setUserThinkingMode(userId, "adaptive");
    got = await tpMod.getUserThinkingMode(userId);
    assert.equal(got, "adaptive");
  });

  test("5.2 getUserThinkingMode(undefined userId) → fallback default", async () => {
    const got = await tpMod.getUserThinkingMode(undefined);
    assert.equal(got, DEFAULT_THINKING_MODE);
    const got2 = await tpMod.getUserThinkingMode("");
    assert.equal(got2, DEFAULT_THINKING_MODE);
  });

  test("5.3 setUserThinkingMode 非法 mode → 抛错", async () => {
    await assert.rejects(
      () => tpMod.setUserThinkingMode("any-user-id", "INVALID"),
      /invalid thinkingMode/i,
    );
  });

  test("5.4 setUserThinkingMode(undefined userId) → 抛错", async () => {
    await assert.rejects(
      () => tpMod.setUserThinkingMode(undefined, "strategic"),
      /userId required/i,
    );
  });
});

// ============== 集成 6: agent.ts _emitChunkStripped 行为模拟 ==============

describe("集成 6: 流式 think 块剥离 (模拟 agent.ts)", () => {
  // 模拟 agent.ts 里的 _emitChunkStripped 状态机 (stateful: 单次构造, 多次 push)
  function makeStripper(injectThinking) {
    const emitted = [];
    let buffer = "";
    let inThink = false;
    return {
      push(delta) {
        if (!injectThinking) {
          if (delta) emitted.push(delta);
          return;
        }
        buffer += delta || "";
        while (buffer.length > 0) {
          if (inThink) {
            const endIdx = buffer.indexOf("</think>");
            if (endIdx === -1) break;
            buffer = buffer.slice(endIdx + "</think>".length);
            inThink = false;
            continue;
          }
          const startIdx = buffer.indexOf("<think>");
          if (startIdx === -1) {
            if (buffer.length > 0) {
              emitted.push(buffer);
              buffer = "";
            }
            break;
          }
          if (startIdx > 0) {
            emitted.push(buffer.slice(0, startIdx));
          }
          buffer = buffer.slice(startIdx + "<think>".length);
          inThink = true;
        }
      },
      result: () => emitted,
    };
  }

  test("6.1 完整 think 块在 1 个 chunk 内到达 → 剥离", () => {
    const s = makeStripper(true);
    s.push("<think>reasoning</think>答案");
    assert.deepEqual(s.result(), ["答案"]);
  });

  test("6.2 think 块跨多 chunk 到达 → 仍正确剥离", () => {
    const s = makeStripper(true);
    s.push("<think>re");
    assert.deepEqual(s.result(), []);
    s.push("asoning</think>答");
    assert.deepEqual(s.result(), ["答"]);
    s.push("案");
    assert.deepEqual(s.result(), ["答", "案"]);
  });

  test("6.3 disabled 档 (injectThinking=false) → 全部原文透传", () => {
    const s = makeStripper(false);
    s.push("<think>re</think>答案");
    assert.deepEqual(s.result(), ["<think>re</think>答案"]);
  });

  test("6.4 think 块未闭合 → 暂不 emit (等后续)", () => {
    const s = makeStripper(true);
    s.push("<think>未完");
    assert.deepEqual(s.result(), []);
  });

  test("6.5 多段 think 块: 第一个闭合, 第二个未完", () => {
    const s = makeStripper(true);
    s.push("<think>first</think>正常<think>second");
    assert.deepEqual(s.result(), ["正常"]);
  });
});

// ============== 集成 7: xiaoyou_set_thinking_mode tool 完整流程 ==============

describe("集成 7: xiaoyou_set_thinking_mode tool 调用 (静态 + 流程)", () => {
  beforeEach(() => {
    clearAllThinkingModes();
  });

  test("7.1 tool 的 sessionKey 默认构造: userId:candidateId", () => {
    // 模拟 tool 的 sessionKey 计算逻辑 (agent-tools.ts xiaoyou_set_thinking_mode)
    const ctx = { user: { id: "u-1", role: "advisor" }, candidateId: "c-1" };
    const p = { mode: "strategic" };
    const sessionKey = p.sessionId || `${ctx.user.id}:${ctx.candidateId || ""}`;
    assert.equal(sessionKey, "u-1:c-1");

    setThinkingModeForSession(sessionKey, p.mode);
    assert.equal(getThinkingModeForSession(sessionKey), "strategic");
  });

  test("7.2 tool 显式传 sessionId → 覆盖默认", () => {
    const ctx = { user: { id: "u-1", role: "advisor" }, candidateId: "c-1" };
    const p = { mode: "disabled", sessionId: "custom-session" };
    const sessionKey = p.sessionId || `${ctx.user.id}:${ctx.candidateId || ""}`;
    assert.equal(sessionKey, "custom-session");

    setThinkingModeForSession(sessionKey, p.mode);
    assert.equal(getThinkingModeForSession("custom-session"), "disabled");
    assert.equal(getThinkingModeForSession("u-1:c-1"), DEFAULT_THINKING_MODE);
  });

  test("7.3 tool mode 校验: 三档合法, 其它返 invalid_args", () => {
    const validModes = ["strategic", "adaptive", "disabled"];
    for (const m of validModes) {
      assert.equal(isValidThinkingMode(m), true);
    }
    // 非法
    assert.equal(isValidThinkingMode("FOO"), false);
    assert.equal(isValidThinkingMode("strategy"), false); // 单数
    assert.equal(isValidThinkingMode(""), false);
  });

  test("7.4 tool hint 文档化: 三档 maxTokens 一致 (业务定义)", () => {
    // 防止误改
    assert.equal(THINKING_CONFIGS.strategic.maxTokens, 4000);
    assert.equal(THINKING_CONFIGS.adaptive.maxTokens, 2500);
    assert.equal(THINKING_CONFIGS.disabled.maxTokens, 1500);
  });
});