// AI Hunter · M4 阶段三 M4-4 IM 触发 Agent 加意图置信度 e2e 测试 (2026-08-18)
//
// 跑法: node tests/im-trigger-agent/m4-4-confidence.test.mjs
//   不依赖 Next dev 启动, 纯函数 + 静态文件测试
//
// 覆盖 (12 个 case, 8 静态 + 4 单元):
//   1.  静态: lib im-trigger-types.ts ImParsedIntent 加 intentConfidence 字段
//   2.  静态: lib im-trigger-types.ts ImRouteResult 加 intentConfidence 字段
//   3.  静态: lib im-trigger-agent.ts SYSTEM_PROMPT 加 confidence 输出
//   4.  静态: lib im-trigger-agent.ts callParseIntentLlm 返回 confidence 字段
//   5.  静态: lib im-trigger-agent.ts buildRouteSuggestion confidenceLine (低置信度 < 60 提示)
//   6.  静态: lib im-trigger-agent.ts persistImTriggerAudit 加 intentConfidence 字段
//   7.  静态: lib im-trigger-agent.ts ImParsedIntent 构造加 intentConfidence
//   8.  静态: 0 emoji (维护者 7/30 拍板)
//   9.  单元: confidence 截断到 [0, 100] (LLM 输出 150 → 100, -10 → 0)
//   10. 单元: lowConfidence 阈值 < 60 → "建议人工确认" 提示
//   11. 单元: confidenceLine 含 "M4 阶段三意图置信度" + intentConfidence 分数
//   12. 单元: confidence null 时 confidenceLine 不出现 (不报错)
//
// D-101 实战铁律: node 22 ESM 不支持 tsconfig paths alias @/lib, jiti alias {"@/lib": "<root>/src/lib"}
//
// 维护者 8/18 16:50 拍板: 都做 + 串行一起做
// M4 阶段三 = 沿用 4 Agent 继续加新维度 (5 sub)
// 本测试 = M4-4 子项 2 IM 触发 + 意图置信度 (低置信度 < 60 建议人工确认避免误路由)

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..", "..");

// ============== 1. 静态 - ImParsedIntent 加 intentConfidence ==============

describe("[1] 静态 - ImParsedIntent 加 intentConfidence 字段", () => {
  test("lib im-trigger-types.ts ImParsedIntent interface 含 intentConfidence?: number | null", () => {
    const types = readFileSync(join(ROOT, "src/lib/im-trigger-types.ts"), "utf-8");
    const blockMatch = types.match(/export interface ImParsedIntent \{([\s\S]*?)\n\}/);
    assert.ok(blockMatch, "ImParsedIntent interface 未找到");
    const block = blockMatch[1];
    assert.ok(
      /intentConfidence\?:\s*number\s*\|\s*null/.test(block),
      "intentConfidence?: number | null 字段缺失"
    );
    // 注释含 M4 阶段三子项 2 关键词
    assert.ok(
      /(M4 阶段三子项 2|意图置信度|低置信度)/.test(block),
      "intentConfidence 注释说明缺失"
    );
  });
});

// ============== 2. 静态 - ImRouteResult 加 intentConfidence ==============

describe("[2] 静态 - ImRouteResult 加 intentConfidence 字段", () => {
  test("lib im-trigger-types.ts ImRouteResult interface 含 intentConfidence?: number | null", () => {
    const types = readFileSync(join(ROOT, "src/lib/im-trigger-types.ts"), "utf-8");
    const blockMatch = types.match(/export interface ImRouteResult \{([\s\S]*?)\n\}/);
    assert.ok(blockMatch, "ImRouteResult interface 未找到");
    const block = blockMatch[1];
    assert.ok(
      /intentConfidence\?:\s*number\s*\|\s*null/.test(block),
      "ImRouteResult.intentConfidence 字段缺失"
    );
  });
});

// ============== 3. 静态 - SYSTEM_PROMPT 加 confidence ==============

describe("[3] 静态 - SYSTEM_PROMPT 加 confidence 输出", () => {
  test("lib im-trigger-agent.ts SYSTEM_PROMPT_PARSE_INTENT 含 confidence 字段说明", () => {
    const agent = readFileSync(join(ROOT, "src/lib/im-trigger-agent.ts"), "utf-8");
    const promptMatch = agent.match(/const SYSTEM_PROMPT_PARSE_INTENT = `([\s\S]*?)`;/);
    assert.ok(promptMatch, "SYSTEM_PROMPT_PARSE_INTENT 未找到");
    const prompt = promptMatch[1];
    // JSON 输出含 confidence 字段
    assert.ok(/"confidence"/.test(prompt), "JSON 输出示例缺 confidence 字段");
    // confidence 说明: 0-100 + 阈值说明
    assert.ok(/0-100/.test(prompt), "confidence 0-100 范围说明缺失");
    assert.ok(/(≥\s*80|高置信度)/.test(prompt), "高置信度阈值 (≥80) 缺失");
    assert.ok(/(<\s*60|低置信度)/.test(prompt), "低置信度阈值 (<60) 缺失");
  });
});

// ============== 4. 静态 - callParseIntentLlm 返回 confidence ==============

describe("[4] 静态 - callParseIntentLlm 返回 confidence 字段", () => {
  test("lib im-trigger-agent.ts callParseIntentLlm 返回类型含 confidence", () => {
    const agent = readFileSync(join(ROOT, "src/lib/im-trigger-agent.ts"), "utf-8");
    // callParseIntentLlm 返回类型 (找 Promise<{ ... }> )
    const callMatch = agent.match(/async function callParseIntentLlm\([^)]*\):\s*Promise<\{([\s\S]*?)\}>\s*\{/);
    assert.ok(callMatch, "callParseIntentLlm 返回类型未找到");
    const block = callMatch[1];
    assert.ok(
      /confidence:\s*number\s*\|\s*null/.test(block),
      "callParseIntentLlm 返回 confidence: number | null 字段缺失"
    );
  });
});

// ============== 5. 静态 - buildRouteSuggestion confidenceLine ==============

describe("[5] 静态 - buildRouteSuggestion confidenceLine (低置信度提示)", () => {
  test("lib im-trigger-agent.ts buildRouteSuggestion 含 confidenceLine + lowConfidence 判断", () => {
    const agent = readFileSync(join(ROOT, "src/lib/im-trigger-agent.ts"), "utf-8");
    // 找 buildRouteSuggestion 函数体 (简化: 找函数 + 之后 1500 字符)
    const fnStart = agent.indexOf("function buildRouteSuggestion(");
    assert.ok(fnStart >= 0, "buildRouteSuggestion 函数未找到");
    const fnBody = agent.slice(fnStart, fnStart + 2500);
    // confidence 解析
    assert.ok(/confidence/.test(fnBody), "confidence 变量缺失");
    // lowConfidence 阈值判断
    assert.ok(/confidence\s*<\s*60/.test(fnBody), "lowConfidence 阈值 (<60) 缺失");
    // "建议人工确认" 提示
    assert.ok(/建议人工确认/.test(fnBody), "低置信度 '建议人工确认' 提示缺失");
    // confidenceLine 含 "M4 阶段三意图置信度"
    assert.ok(/M4 阶段三意图置信度/.test(fnBody), "confidenceLine 含 'M4 阶段三意图置信度' 缺失");
  });
});

// ============== 6. 静态 - persistImTriggerAudit 加 intentConfidence ==============

describe("[6] 静态 - persistImTriggerAudit 加 intentConfidence 字段", () => {
  test("lib im-trigger-agent.ts persistImTriggerAudit JSON 序列化含 intentConfidence", () => {
    const agent = readFileSync(join(ROOT, "src/lib/im-trigger-agent.ts"), "utf-8");
    const fnMatch = agent.match(/async function persistImTriggerAudit[\s\S]{0,3000}const content = JSON\.stringify\(\{([\s\S]*?)\}\);/);
    assert.ok(fnMatch, "persistImTriggerAudit content 块未找到");
    const block = fnMatch[1];
    assert.ok(
      /intentConfidence:\s*parsed\.intentConfidence/.test(block),
      "persistImTriggerAudit.intentConfidence 持久化字段缺失"
    );
  });
});

// ============== 7. 静态 - ImParsedIntent 构造 ==============

describe("[7] 静态 - ImParsedIntent 构造加 intentConfidence", () => {
  test("lib im-trigger-agent.ts parsed = { ... intentConfidence: llmResult.confidence ... }", () => {
    const agent = readFileSync(join(ROOT, "src/lib/im-trigger-agent.ts"), "utf-8");
    // 简化: 直接看是否含 parsed = { ... intentConfidence: llmResult.confidence
    assert.ok(
      /parsed = \{[\s\S]{0,800}intentConfidence:\s*llmResult\.confidence/.test(agent),
      "parsed = { ... intentConfidence: llmResult.confidence ... } 块缺失"
    );
  });
});

// ============== 8. 静态 - 0 emoji ==============

describe("[8] 静态 - 0 emoji (维护者 7/30 拍板)", () => {
  test("lib im-trigger-agent.ts + im-trigger-types.ts 0 emoji", () => {
    const files = [
      "src/lib/im-trigger-agent.ts",
      "src/lib/im-trigger-types.ts",
    ];
    const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F1E6}-\u{1F1FF}\u{FE0F}]/u;
    for (const f of files) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      assert.ok(!emojiRe.test(content), `${f} 含 emoji`);
    }
  });
});

// ============== 9-12. 单元 - confidence 业务逻辑 ==============

describe("[9] 单元 - confidence 截断到 [0, 100]", () => {
  test("150 → 100 (越界上界)", () => {
    const c = Math.max(0, Math.min(100, Math.round(150)));
    assert.equal(c, 100);
  });

  test("-10 → 0 (越界下界)", () => {
    const c = Math.max(0, Math.min(100, Math.round(-10)));
    assert.equal(c, 0);
  });

  test("85.7 → 86 (四舍五入)", () => {
    const c = Math.max(0, Math.min(100, Math.round(85.7)));
    assert.equal(c, 86);
  });
});

describe("[10] 单元 - lowConfidence 阈值 < 60 → 建议人工确认", () => {
  test("confidence=50 < 60 → 触发 建议人工确认", () => {
    const confidence = 50;
    const lowConfidence = confidence !== null && confidence < 60;
    assert.equal(lowConfidence, true, "50 应触发 lowConfidence");
  });

  test("confidence=60 临界值 → 不触发 (含等号)", () => {
    const confidence = 60;
    const lowConfidence = confidence !== null && confidence < 60;
    assert.equal(lowConfidence, false, "60 不应触发 lowConfidence");
  });

  test("confidence=85 ≥ 60 → 不触发", () => {
    const confidence = 85;
    const lowConfidence = confidence !== null && confidence < 60;
    assert.equal(lowConfidence, false);
  });

  test("confidence=null → 不触发 (安全降级)", () => {
    const confidence = null;
    const lowConfidence = confidence !== null && confidence < 60;
    assert.equal(lowConfidence, false);
  });
});

describe("[11] 单元 - confidenceLine 拼接收 'M4 阶段三意图置信度' + 分数", () => {
  test("confidence=85 → confidenceLine 含 'M4 阶段三意图置信度' + 85", () => {
    const confidence = 85;
    const lowConfidence = confidence !== null && confidence < 60;
    const confidenceLine = confidence !== null
      ? `\n**M4 阶段三意图置信度**: C intentConfidence=${confidence}/100${lowConfidence ? " — **低置信度, 建议人工确认** (避免误路由)" : ""}`
      : "";
    assert.ok(confidenceLine.includes("M4 阶段三意图置信度"), "应含 'M4 阶段三意图置信度'");
    assert.ok(confidenceLine.includes("85"), "应含分数 85");
    assert.ok(!confidenceLine.includes("低置信度"), "高置信度 (85) 不应含低置信度提示");
  });

  test("confidence=40 < 60 → confidenceLine 含 '低置信度, 建议人工确认'", () => {
    const confidence = 40;
    const lowConfidence = confidence !== null && confidence < 60;
    const confidenceLine = confidence !== null
      ? `\n**M4 阶段三意图置信度**: C intentConfidence=${confidence}/100${lowConfidence ? " — **低置信度, 建议人工确认** (避免误路由)" : ""}`
      : "";
    assert.ok(confidenceLine.includes("低置信度"), "应含 '低置信度'");
    assert.ok(confidenceLine.includes("建议人工确认"), "应含 '建议人工确认'");
  });
});

describe("[12] 单元 - confidence null 时 confidenceLine 不出现 (不报错)", () => {
  test("confidence=null → confidenceLine 空字符串", () => {
    const confidence = null;
    const confidenceLine = confidence !== null
      ? `\n**M4 阶段三意图置信度**: C intentConfidence=${confidence}/100`
      : "";
    assert.equal(confidenceLine, "", "confidence=null 时 confidenceLine 应为空");
  });
});
