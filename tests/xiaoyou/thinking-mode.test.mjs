// tests/xiaoyou/thinking-mode.test.mjs
// AI Hunter · M2-2 thinking mode 完整版单测
//
// 覆盖:
//   A. THINKING_CONFIGS 三档配置完整性 (maxTokens / hint / injectThinking)
//   B. pickThinkingMode 启发式: 边界 + 三档触发 + 防御 (NaN / 超界)
//   C. applyThinkingMode: maxTokens / systemPrompt 注入 / 默认值 / 防御
//   D. parseThinkBlocks / maybeStripThinking: 简单 / 嵌套 / 大小写 / 空
//   E. isValidThinkingMode / THINKING_MODES 工具函数
//   F. toStreamOptions 转 SimpleStreamOptions
//
// 运行: node tests/xiaoyou/thinking-mode.test.mjs
// 不依赖 DB / LLM,纯逻辑层

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(__dirname, "..", "..");
const require = createRequire(import.meta.url);

// jiti 加载 TS
const jiti = require(join(PROJECT_ROOT, "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti"))(
  PROJECT_ROOT,
  { interopDefault: true, esmResolve: true, cache: false, alias: { "@": join(PROJECT_ROOT, "src") } },
);

const tmMod = jiti(join(PROJECT_ROOT, "src/lib/xiaoyou/thinking-mode.ts"));
const {
  THINKING_CONFIGS,
  THINKING_MODES,
  DEFAULT_THINKING_MODE,
  STRATEGIC_THRESHOLD,
  ADAPTIVE_THRESHOLD,
  pickThinkingMode,
  applyThinkingMode,
  parseThinkBlocks,
  maybeStripThinking,
  isValidThinkingMode,
  toStreamOptions,
} = tmMod;

// ============== A. THINKING_CONFIGS 完整性 ==============

describe("A. THINKING_CONFIGS 三档配置完整性", () => {
  test("A.1 THINKING_CONFIGS 含 strategic / adaptive / disabled 三档", () => {
    assert.ok(THINKING_CONFIGS.strategic, "缺 strategic 档");
    assert.ok(THINKING_CONFIGS.adaptive, "缺 adaptive 档");
    assert.ok(THINKING_CONFIGS.disabled, "缺 disabled 档");
  });

  test("A.2 strategic 档: maxTokens=4000 + injectThinking=true", () => {
    const cfg = THINKING_CONFIGS.strategic;
    assert.equal(cfg.maxTokens, 4000);
    assert.equal(cfg.injectThinking, true);
    assert.ok(cfg.systemPromptHint.includes("strategic"));
    assert.ok(cfg.systemPromptHint.includes("思考"));
  });

  test("A.3 adaptive 档: maxTokens=2500 + injectThinking=true (默认)", () => {
    const cfg = THINKING_CONFIGS.adaptive;
    assert.equal(cfg.maxTokens, 2500);
    assert.equal(cfg.injectThinking, true);
    assert.equal(DEFAULT_THINKING_MODE, "adaptive");
    assert.ok(cfg.systemPromptHint.includes("adaptive"));
  });

  test("A.4 disabled 档: maxTokens=1500 + injectThinking=false", () => {
    const cfg = THINKING_CONFIGS.disabled;
    assert.equal(cfg.maxTokens, 1500);
    assert.equal(cfg.injectThinking, false);
    assert.ok(cfg.systemPromptHint.includes("disabled"));
  });

  test("A.5 THINKING_MODES 列出三档, 顺序与设计一致", () => {
    assert.deepEqual(THINKING_MODES, ["strategic", "adaptive", "disabled"]);
  });
});

// ============== B. pickThinkingMode 启发式 ==============

describe("B. pickThinkingMode 启发式: 三档触发 + 边界 + 防御", () => {
  test("B.1 complexity > 0.7 → strategic (0.8 / 0.95)", () => {
    assert.equal(pickThinkingMode("简历匹配", 0.8), "strategic");
    assert.equal(pickThinkingMode("offer 决策", 0.95), "strategic");
    assert.equal(pickThinkingMode("风险评估", 1.0), "strategic");
  });

  test("B.2 complexity ∈ [0.3, 0.7] → adaptive (0.3 / 0.5 / 0.7)", () => {
    assert.equal(pickThinkingMode("沟通模板", 0.3), "adaptive");
    assert.equal(pickThinkingMode("JD 解析", 0.5), "adaptive");
    assert.equal(pickThinkingMode("中等任务", 0.7), "adaptive");
  });

  test("B.3 complexity < 0.3 → disabled (0 / 0.1 / 0.29)", () => {
    assert.equal(pickThinkingMode("查日历", 0), "disabled");
    assert.equal(pickThinkingMode("发通知", 0.1), "disabled");
    assert.equal(pickThinkingMode("简单任务", 0.29), "disabled");
  });

  test("B.4 边界值精确: 0.7 → adaptive (闭区间, 不进 strategic); 0.3 → adaptive", () => {
    // 关键铁律: 0.7 必须归 adaptive, 0.3 必须归 adaptive (闭区间)
    assert.equal(pickThinkingMode("b1", 0.7), "adaptive", "0.7 归 adaptive");
    assert.equal(pickThinkingMode("b2", 0.3), "adaptive", "0.3 归 adaptive");
    assert.equal(pickThinkingMode("b3", STRATEGIC_THRESHOLD), "adaptive");
    assert.equal(pickThinkingMode("b4", ADAPTIVE_THRESHOLD), "adaptive");
  });

  test("B.5 防御: NaN / undefined / 超界 → fallback", () => {
    assert.equal(pickThinkingMode("a", NaN), DEFAULT_THINKING_MODE);
    assert.equal(pickThinkingMode("a", -0.5), DEFAULT_THINKING_MODE);
    assert.equal(pickThinkingMode("a", Infinity), "strategic"); // >1 返 strategic (保护)
    assert.equal(pickThinkingMode("a", -Infinity), DEFAULT_THINKING_MODE);
  });

  test("B.6 task 参数不影响结果 (当前未用, 预留扩展)", () => {
    // task 暂时不参与判断, 验证 task 长/短/特殊字符都不影响
    assert.equal(pickThinkingMode("", 0.5), "adaptive");
    assert.equal(pickThinkingMode("a".repeat(1000), 0.5), "adaptive");
    assert.equal(pickThinkingMode(undefined, 0.5), "adaptive");
    assert.equal(pickThinkingMode("特殊字符 !@#$%", 0.5), "adaptive");
  });
});

// ============== C. applyThinkingMode ==============

describe("C. applyThinkingMode: maxTokens + systemPrompt 注入", () => {
  test("C.1 mode=strategic → maxTokens=4000 + systemPrompt 追加 hint", () => {
    const out = applyThinkingMode({ systemPrompt: "base" }, "strategic");
    assert.equal(out.maxTokens, 4000);
    assert.equal(out.thinkingMode, "strategic");
    assert.equal(out.injectThinking, true);
    assert.ok(out.systemPrompt.startsWith("base"));
    assert.ok(out.systemPrompt.includes("strategic"));
  });

  test("C.2 mode=adaptive → maxTokens=2500", () => {
    const out = applyThinkingMode({ systemPrompt: "X" }, "adaptive");
    assert.equal(out.maxTokens, 2500);
    assert.equal(out.thinkingMode, "adaptive");
  });

  test("C.3 mode=disabled → maxTokens=1500 + injectThinking=false", () => {
    const out = applyThinkingMode({ systemPrompt: "X" }, "disabled");
    assert.equal(out.maxTokens, 1500);
    assert.equal(out.thinkingMode, "disabled");
    assert.equal(out.injectThinking, false);
  });

  test("C.4 mode 非法 (undefined / null / 'foo') → fallback 默认 adaptive", () => {
    const out1 = applyThinkingMode({ systemPrompt: "X" }, undefined);
    assert.equal(out1.thinkingMode, "adaptive");
    assert.equal(out1.maxTokens, 2500);

    const out2 = applyThinkingMode({ systemPrompt: "X" }, null);
    assert.equal(out2.thinkingMode, "adaptive");

    const out3 = applyThinkingMode({ systemPrompt: "X" }, "foo");
    assert.equal(out3.thinkingMode, "adaptive");
  });

  test("C.5 options=undefined / null → 不抛错, 用空基", () => {
    const out1 = applyThinkingMode(undefined, "strategic");
    assert.equal(out1.maxTokens, 4000);
    assert.equal(out1.thinkingMode, "strategic");
    assert.ok(out1.systemPrompt.includes("strategic"));

    const out2 = applyThinkingMode(null, "adaptive");
    assert.equal(out2.maxTokens, 2500);
  });

  test("C.6 保留 temperature 等其他字段 (透传)", () => {
    const out = applyThinkingMode(
      { temperature: 0.7, topP: 0.9, systemPrompt: "base" },
      "adaptive",
    );
    assert.equal(out.temperature, 0.7);
    assert.equal(out.topP, 0.9);
    assert.equal(out.maxTokens, 2500);
  });

  test("C.7 不修改入参 (无副作用)", () => {
    const orig = { systemPrompt: "original", maxTokens: 9999 };
    const copy = { ...orig };
    applyThinkingMode(orig, "strategic");
    assert.deepEqual(orig, copy, "入参应未被修改");
  });
});

// ============== D. parseThinkBlocks / maybeStripThinking ==============

describe("D. parseThinkBlocks / maybeStripThinking: 解析 <think>...</think> 块", () => {
  test("D.1 简单 think 块: 剥离后只剩正文", () => {
    const r = parseThinkBlocks("<think>这是思考过程</think>这是正文");
    assert.equal(r.text, "这是正文");
    assert.equal(r.thinking, "这是思考过程");
  });

  test("D.2 多行 think 块: 跨行匹配", () => {
    const raw = "<think>\n第一步\n第二步\n第三步\n</think>\n答案";
    const r = parseThinkBlocks(raw);
    assert.equal(r.text, "答案");
    assert.ok(r.thinking.includes("第一步"));
    assert.ok(r.thinking.includes("第三步"));
  });

  test("D.3 无 think 块: 原文透传", () => {
    const raw = "纯文本, 没 think 块";
    const r = parseThinkBlocks(raw);
    assert.equal(r.text, raw);
    assert.equal(r.thinking, undefined);
  });

  test("D.4 空输入: 返空字符串", () => {
    assert.equal(parseThinkBlocks("").text, "");
    assert.equal(parseThinkBlocks("").thinking, undefined);
    assert.equal(parseThinkBlocks(null).text, "");
    assert.equal(parseThinkBlocks(undefined).text, "");
  });

  test("D.5 大小写兼容: 大写 THINK 也能解析", () => {
    const r = parseThinkBlocks("<THINK>big think</THINK>正文");
    assert.equal(r.text, "正文");
    assert.ok(r.thinking?.toLowerCase().includes("big"));
  });

  test("D.6 maybeStripThinking: disabled 档不剥离", () => {
    const raw = "<think>思考</think>正文";
    const r = maybeStripThinking(raw, "disabled");
    assert.equal(r.text, raw, "disabled 档应不剥离");
    assert.equal(r.thinking, undefined);
  });

  test("D.7 maybeStripThinking: adaptive / strategic 档剥离", () => {
    const raw = "<think>思考</think>正文";
    assert.equal(maybeStripThinking(raw, "adaptive").text, "正文");
    assert.equal(maybeStripThinking(raw, "strategic").text, "正文");
  });

  test("D.8 maybeStripThinking: 非法 mode → fallback 默认 adaptive (剥离)", () => {
    const raw = "<think>思考</think>正文";
    const r = maybeStripThinking(raw, "foo");
    assert.equal(r.text, "正文", "非法 mode 应 fallback 到 adaptive, 走剥离逻辑");
  });
});

// ============== E. isValidThinkingMode ==============

describe("E. isValidThinkingMode 校验", () => {
  test("E.1 三档合法", () => {
    assert.equal(isValidThinkingMode("strategic"), true);
    assert.equal(isValidThinkingMode("adaptive"), true);
    assert.equal(isValidThinkingMode("disabled"), true);
  });

  test("E.2 非法档位返 false", () => {
    assert.equal(isValidThinkingMode("STRATEGIC"), false); // 大小写敏感
    assert.equal(isValidThinkingMode("foo"), false);
    assert.equal(isValidThinkingMode(""), false);
    assert.equal(isValidThinkingMode(null), false);
    assert.equal(isValidThinkingMode(undefined), false);
    assert.equal(isValidThinkingMode(123), false);
    assert.equal(isValidThinkingMode({}), false);
    assert.equal(isValidThinkingMode([]), false);
  });
});

// ============== F. toStreamOptions ==============

describe("F. toStreamOptions 转 SimpleStreamOptions", () => {
  test("F.1 透传 maxTokens / temperature, 忽略其他字段", () => {
    const out = toStreamOptions({
      maxTokens: 4000,
      temperature: 0.5,
      thinkingMode: "strategic",
      injectThinking: true,
      foo: "bar",
    });
    assert.equal(out.maxTokens, 4000);
    assert.equal(out.temperature, 0.5);
    assert.equal(out.thinkingMode, undefined, "thinkingMode 应被忽略 (不是 SimpleStreamOptions 字段)");
    assert.equal(out.foo, undefined);
  });

  test("F.2 undefined 字段不写入 (避免 maxTokens=undefined 覆盖默认)", () => {
    const out = toStreamOptions({});
    assert.equal(out.maxTokens, undefined);
    assert.equal(out.temperature, undefined);
  });
});

// ============== G. 集成校验: applyThinkingMode + parseThinkBlocks ==============

describe("G. 集成: applyThinkingMode 输出 + parseThinkBlocks 一致性", () => {
  test("G.1 strategic 档的 maxTokens + 解析 think 块组合: end-to-end", () => {
    // 模拟 llm 返 raw 输出 (含 think 块)
    const rawLlmOutput = "<think>\n分析候选人背景\n评估匹配度\n</think>\n建议: 推 interview, 置信度 0.85";
    const tmo = applyThinkingMode({ systemPrompt: "X" }, "strategic");
    assert.equal(tmo.maxTokens, 4000);
    assert.equal(tmo.injectThinking, true);
    // 用 maybeStripThinking 按 mode 剥离
    const parsed = maybeStripThinking(rawLlmOutput, tmo.thinkingMode);
    assert.equal(parsed.text, "建议: 推 interview, 置信度 0.85");
    assert.ok(parsed.thinking?.includes("匹配度"));
  });

  test("G.2 disabled 档: applyThinkingMode 配 maybeStripThinking (不剥离)", () => {
    const tmo = applyThinkingMode({ systemPrompt: "X" }, "disabled");
    assert.equal(tmo.maxTokens, 1500);
    assert.equal(tmo.injectThinking, false);
    // disabled 模式保留原文 (模型应不输出 think)
    const raw = "直接结论, 没 think 块";
    const parsed = maybeStripThinking(raw, tmo.thinkingMode);
    assert.equal(parsed.text, raw);
  });
});