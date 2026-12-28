// AI Hunter · M4 阶段三 M4-2 打招呼 Agent 加离职风险 e2e 测试 (2026-08-18)
//
// 跑法: node tests/greet-agent/m4-2-resignation-risk.test.mjs
//   不依赖 Next dev 启动, 纯函数 + 静态文件测试
//
// 覆盖 (22 个 case, 8 静态 + 14 jiti 函数实测):
//   1.  静态: lib greet-types.ts GreetAiResult 加 resignationRisk + resignationRiskLevel 字段
//   2.  静态: lib greet-types.ts GreetAuditLog 加 resignationRisk + resignationRiskLevel 字段
//   3.  静态: lib greet-agent.ts MatchSignals type 加 resignationRisk + resignationRiskLevel
//   4.  静态: lib greet-agent.ts import calculateResignationRisk
//   5.  静态: lib greet-agent.ts 4.6 步加 calculateResignationRisk
//   6.  静态: lib greet-agent.ts return GreetAiResult 含 resignationRisk + resignationRiskLevel
//   7.  静态: lib resignation-risk.ts 文件存在 + export calculateResignationRisk
//   8.  静态: 0 emoji (维护者 7/30 拍板)
//   9.  jiti: calculateResignationRisk(null input) → 0.5 中性 (失败降级)
//   10. jiti: tenure 0-6 月 → 0.8 high/extreme
//   11. jiti: tenure 6-18 月 → 0.4 low/medium
//   12. jiti: tenure 18-36 月 → 0.6 medium/high
//   13. jiti: tenure 36+ 月 → 0.5 medium
//   14. jiti: 互联网 industry → +0.1 调整
//   15. jiti: 金融 industry → -0.1 调整
//   16. jiti: age 25-30 → +0.1 调整
//   17. jiti: age 35+ → -0.1 调整
//   18. jiti: 越界 tenure=-5 → 0.5 中性
//   19. jiti: 越界 age=NaN → 0 调整
//   20. jiti: reason 字段非空
//   21. jiti: breakdown 字段含 tenureScore/industryAdjustment/ageAdjustment
//   22. jiti: 4 档阈值 (extreme ≥ 0.7 / high 0.55-0.7 / medium 0.4-0.55 / low < 0.4)
//
// D-101 实战铁律: node 22 ESM 不支持 tsconfig paths alias @/lib, jiti alias {"@/lib": "<root>/src/lib"}
//   - 静态 case 1-8: readFileSync + 正则
//   - jiti case 9-22: 用 _jiti-loader 调 calculateResignationRisk 真跑 (纯函数, 无副作用)
//
// 维护者 8/18 16:50 拍板: 都做 + 串行一起做
// M4 阶段三 = 沿用 4 Agent 继续加新维度 (5 sub)
// 本测试 = M4-2 子项 2 打招呼 + 离职风险 (算法版 v1, 0 LLM, v0.4 升级 LLM 版)

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// 加载 jiti (调 calculateResignationRisk 真跑, D-101 风格)
import { createRequire } from "node:module";
const __require = createRequire(import.meta.url);
const __jitiPath = join(process.cwd(), "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti/lib/index.js");
const jitiFactory = __require(__jitiPath);

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..", "..");

const jiti = jitiFactory(import.meta.url, {
  interopDefault: true,
  esmResolve: true,
  cache: false,
  alias: { "@/lib": join(ROOT, "src/lib") },
});

// 加载 resignation-risk.ts (纯函数, 无副作用)
const riskMod = jiti(join(ROOT, "src/lib/resignation-risk.ts"));

// ============== 1. 静态 - GreetAiResult 加 resignationRisk ==============

describe("[1] 静态 - GreetAiResult 加 resignationRisk + resignationRiskLevel 字段", () => {
  test("lib greet-types.ts GreetAiResult interface 含 2 新字段", () => {
    const types = readFileSync(join(ROOT, "src/lib/greet-types.ts"), "utf-8");
    // 找 GreetAiResult 块
    const blockMatch = types.match(/export interface GreetAiResult \{([\s\S]*?)\n\}/);
    assert.ok(blockMatch, "GreetAiResult interface 未找到");
    const block = blockMatch[1];
    // resignationRisk?: number | null
    assert.ok(
      /resignationRisk\?:\s*number\s*\|\s*null/.test(block),
      "resignationRisk?: number | null 字段缺失"
    );
    // resignationRiskLevel?: "low" | "medium" | "high" | "extreme" | null
    assert.ok(
      /resignationRiskLevel\?:\s*"low"\s*\|\s*"medium"\s*\|\s*"high"\s*\|\s*"extreme"\s*\|\s*null/.test(block),
      "resignationRiskLevel 字段缺失 (low/medium/high/extreme/null)"
    );
    // 注释含 M4 阶段三子项 2 关键词
    assert.ok(
      /(M4 阶段三子项 2|离职风险|算法版)/.test(block),
      "resignationRisk 注释说明缺失"
    );
  });
});

// ============== 2. 静态 - GreetAuditLog 加 resignationRisk ==============

describe("[2] 静态 - GreetAuditLog 加 resignationRisk + resignationRiskLevel 字段", () => {
  test("lib greet-types.ts GreetAuditLog interface 含 2 新字段", () => {
    const types = readFileSync(join(ROOT, "src/lib/greet-types.ts"), "utf-8");
    const blockMatch = types.match(/export interface GreetAuditLog \{([\s\S]*?)\n\}/);
    assert.ok(blockMatch, "GreetAuditLog interface 未找到");
    const block = blockMatch[1];
    assert.ok(
      /resignationRisk\?:\s*number\s*\|\s*null/.test(block),
      "GreetAuditLog.resignationRisk 字段缺失"
    );
    assert.ok(
      /resignationRiskLevel\?:\s*"low"\s*\|\s*"medium"\s*\|\s*"high"\s*\|\s*"extreme"\s*\|\s*null/.test(block),
      "GreetAuditLog.resignationRiskLevel 字段缺失"
    );
  });
});

// ============== 3. 静态 - MatchSignals type ==============

describe("[3] 静态 - MatchSignals type 加 resignationRisk + resignationRiskLevel", () => {
  test("lib greet-agent.ts type MatchSignals 含 2 新字段", () => {
    const agent = readFileSync(join(ROOT, "src/lib/greet-agent.ts"), "utf-8");
    const msMatch = agent.match(/type MatchSignals\s*=\s*\{([\s\S]*?)\n\}/);
    assert.ok(msMatch, "MatchSignals type 未找到");
    const block = msMatch[1];
    assert.ok(
      /resignationRisk:\s*number\s*\|\s*null/.test(block),
      "MatchSignals.resignationRisk 字段缺失"
    );
    assert.ok(
      /resignationRiskLevel:\s*"low"\s*\|\s*"medium"\s*\|\s*"high"\s*\|\s*"extreme"\s*\|\s*null/.test(block),
      "MatchSignals.resignationRiskLevel 字段缺失"
    );
  });
});

// ============== 4. 静态 - import calculateResignationRisk ==============

describe("[4] 静态 - greet-agent.ts import calculateResignationRisk", () => {
  test("lib greet-agent.ts 含动态 import calculateResignationRisk (避免循环依赖, 跟 M4-1 一致)", () => {
    const agent = readFileSync(join(ROOT, "src/lib/greet-agent.ts"), "utf-8");
    assert.ok(
      /await import\("\.\/resignation-risk"\)/.test(agent),
      "动态 import('./resignation-risk') 缺失 (避免循环依赖)"
    );
    assert.ok(
      /calculateResignationRisk\(/.test(agent),
      "calculateResignationRisk 调用缺失"
    );
  });
});

// ============== 5. 静态 - 4.6 步 ==============

describe("[5] 静态 - 4.6 步加 calculateResignationRisk", () => {
  test("lib greet-agent.ts 4.6 步注释 + calculateResignationRisk 调用", () => {
    const agent = readFileSync(join(ROOT, "src/lib/greet-agent.ts"), "utf-8");
    // 4.6 步注释 (M4 阶段三子项 2 关键词)
    assert.ok(
      /4\.6\)\s*v0\.8\.50\s*M4\s*阶段三\s*子项\s*2/.test(agent),
      "4.6) v0.8.50 M4 阶段三 子项 2 步骤注释缺失"
    );
    // 注释说算法版 v1, 0 LLM
    assert.ok(
      /(算法版\s*v1|0\s*LLM|纯函数)/.test(agent),
      "注释 '算法版 v1, 0 LLM, 纯函数' 缺失"
    );
  });
});

// ============== 6. 静态 - return GreetAiResult ==============

describe("[6] 静态 - return GreetAiResult 含 2 新字段", () => {
  test("lib greet-agent.ts 成功 return { ... resignationRisk, resignationRiskLevel, ... }", () => {
    const agent = readFileSync(join(ROOT, "src/lib/greet-agent.ts"), "utf-8");
    // 找成功 return 块 (跟 offerProbability 同一处)
    const returnMatch = agent.match(/return \{[\s\S]{0,2000}resignationRisk:\s*matchSignals\.resignationRisk,[\s\S]{0,200}resignationRiskLevel:\s*matchSignals\.resignationRiskLevel,?\s*\}/);
    assert.ok(returnMatch, "return { ... resignationRisk, resignationRiskLevel ... } 块缺失");
  });
});

// ============== 7. 静态 - resignation-risk.ts 文件 ==============

describe("[7] 静态 - resignation-risk.ts 文件 + export", () => {
  test("lib resignation-risk.ts 文件存在 + export calculateResignationRisk + export RESIGNATION_RISK_THRESHOLDS", () => {
    const fp = join(ROOT, "src/lib/resignation-risk.ts");
    assert.ok(existsSync(fp), "resignation-risk.ts 文件不存在");
    const content = readFileSync(fp, "utf-8");
    assert.ok(
      /export\s+function\s+calculateResignationRisk\s*\(/.test(content),
      "export function calculateResignationRisk 缺失"
    );
    assert.ok(
      /export\s+const\s+RESIGNATION_RISK_THRESHOLDS/.test(content),
      "export const RESIGNATION_RISK_THRESHOLDS 缺失"
    );
  });
});

// ============== 8. 静态 - 0 emoji ==============

describe("[8] 静态 - 0 emoji (维护者 7/30 拍板)", () => {
  test("lib greet-agent.ts + greet-types.ts + resignation-risk.ts 0 emoji", () => {
    const files = [
      "src/lib/greet-agent.ts",
      "src/lib/greet-types.ts",
      "src/lib/resignation-risk.ts",
    ];
    const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F1E6}-\u{1F1FF}\u{FE0F}]/u;
    for (const f of files) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      assert.ok(!emojiRe.test(content), `${f} 含 emoji`);
    }
  });
});

// ============== 9. jiti - 失败降级 ==============

describe("[9] jiti - calculateResignationRisk(null) → 0.5 中性 (失败降级)", () => {
  test("input = null → 0.5 中性 + reason 含 '无 tenure/industry/age 数据'", () => {
    const got = riskMod.calculateResignationRisk(null);
    assert.equal(got.risk, 0.5, `期望 0.5, 实际 ${got.risk}`);
    assert.equal(got.level, "medium", `期望 medium, 实际 ${got.level}`);
    assert.ok(/无 tenure\/industry\/age/.test(got.reason), "reason 应含 '无 tenure/industry/age 数据'");
    // breakdown 应是 0.5 + 0 + 0
    assert.equal(got.breakdown.tenureScore, 0.5);
    assert.equal(got.breakdown.industryAdjustment, 0);
    assert.equal(got.breakdown.ageAdjustment, 0);
  });

  test("input = undefined → 0.5 中性", () => {
    const got = riskMod.calculateResignationRisk(undefined);
    assert.equal(got.risk, 0.5);
    assert.equal(got.level, "medium");
  });

  test("input = {} (空对象, 全部字段 undefined) → 0.5 中性", () => {
    const got = riskMod.calculateResignationRisk({});
    // tenureScore 0.5 + industry 0 + age 0 = 0.5
    assert.equal(got.risk, 0.5);
    assert.equal(got.level, "medium");
  });
});

// ============== 10-13. jiti - 4 个 tenure 区间 ==============

describe("[10] jiti - tenure 0-6 月 → 0.8 high/extreme", () => {
  test("tenureMonths=3 + industry=undefined + age=undefined → 0.8 high", () => {
    const got = riskMod.calculateResignationRisk({ tenureMonths: 3 });
    assert.equal(got.risk, 0.8, `期望 0.8, 实际 ${got.risk}`);
    assert.equal(got.breakdown.tenureScore, 0.8);
    // 0.8 → high (0.55-0.7 范围) → 不对, 0.8 ≥ 0.7 → extreme
    assert.equal(got.level, "extreme", `期望 extreme, 实际 ${got.level}`);
  });

  test("tenureMonths=6 临界值 → 0.8 (含等号)", () => {
    const got = riskMod.calculateResignationRisk({ tenureMonths: 6 });
    assert.equal(got.risk, 0.8);
    assert.equal(got.level, "extreme");
  });
});

describe("[11] jiti - tenure 6-18 月 → 0.4 low/medium", () => {
  test("tenureMonths=12 → 0.4 medium", () => {
    const got = riskMod.calculateResignationRisk({ tenureMonths: 12 });
    assert.equal(got.risk, 0.4, `期望 0.4, 实际 ${got.risk}`);
    // 0.4 → medium (0.4-0.55 区间下界, 含等号)
    assert.equal(got.level, "medium", `期望 medium, 实际 ${got.level}`);
  });

  test("tenureMonths=18 临界值 → 0.4 medium", () => {
    const got = riskMod.calculateResignationRisk({ tenureMonths: 18 });
    assert.equal(got.risk, 0.4);
    assert.equal(got.level, "medium");
  });
});

describe("[12] jiti - tenure 18-36 月 → 0.6 high", () => {
  test("tenureMonths=24 → 0.6 high", () => {
    const got = riskMod.calculateResignationRisk({ tenureMonths: 24 });
    assert.equal(got.risk, 0.6, `期望 0.6, 实际 ${got.risk}`);
    // 0.6 → high (0.55-0.7 区间)
    assert.equal(got.level, "high", `期望 high, 实际 ${got.level}`);
  });

  test("tenureMonths=36 临界值 → 0.6 high", () => {
    const got = riskMod.calculateResignationRisk({ tenureMonths: 36 });
    assert.equal(got.risk, 0.6);
    assert.equal(got.level, "high");
  });
});

describe("[13] jiti - tenure 36+ 月 → 0.5 medium", () => {
  test("tenureMonths=48 → 0.5 medium", () => {
    const got = riskMod.calculateResignationRisk({ tenureMonths: 48 });
    assert.equal(got.risk, 0.5, `期望 0.5, 实际 ${got.risk}`);
    // 0.5 → medium
    assert.equal(got.level, "medium", `期望 medium, 实际 ${got.level}`);
  });

  test("tenureMonths=120 (10 年) → 0.5 medium", () => {
    const got = riskMod.calculateResignationRisk({ tenureMonths: 120 });
    assert.equal(got.risk, 0.5);
  });
});

// ============== 14-15. jiti - 行业调整 ==============

describe("[14] jiti - 互联网 industry → +0.1 调整", () => {
  test("tenure=12 + 互联网 → 0.4 + 0.1 = 0.5 medium", () => {
    const got = riskMod.calculateResignationRisk({ tenureMonths: 12, industry: "互联网" });
    assert.equal(got.risk, 0.5, `期望 0.5, 实际 ${got.risk}`);
    assert.equal(got.breakdown.industryAdjustment, 0.1);
  });

  test("tenure=3 + 互联网 → 0.8 + 0.1 = 0.9 extreme", () => {
    const got = riskMod.calculateResignationRisk({ tenureMonths: 3, industry: "互联网" });
    assert.equal(got.risk, 0.9, `期望 0.9, 实际 ${got.risk}`);
    assert.equal(got.level, "extreme");
  });
});

describe("[15] jiti - 金融 industry → -0.1 调整", () => {
  test("tenure=12 + 金融 → 0.4 - 0.1 = 0.3 low", () => {
    const got = riskMod.calculateResignationRisk({ tenureMonths: 12, industry: "金融" });
    assert.equal(got.risk, 0.3, `期望 0.3, 实际 ${got.risk}`);
    assert.equal(got.breakdown.industryAdjustment, -0.1);
    // 0.3 → low (< 0.4)
    assert.equal(got.level, "low", `期望 low, 实际 ${got.level}`);
  });

  test("tenure=3 + 金融 → 0.8 - 0.1 = 0.7 extreme (临界值)", () => {
    const got = riskMod.calculateResignationRisk({ tenureMonths: 3, industry: "金融" });
    assert.equal(got.risk, 0.7, `期望 0.7, 实际 ${got.risk}`);
    // 0.7 → extreme (含等号 ≥ 0.7)
    assert.equal(got.level, "extreme", `期望 extreme, 实际 ${got.level}`);
  });
});

// ============== 16-17. jiti - 年龄调整 ==============

describe("[16] jiti - age 25-30 → +0.1 调整", () => {
  test("tenure=12 + age=28 → 0.4 + 0.1 = 0.5 medium", () => {
    const got = riskMod.calculateResignationRisk({ tenureMonths: 12, age: 28 });
    assert.equal(got.risk, 0.5, `期望 0.5, 实际 ${got.risk}`);
    assert.equal(got.breakdown.ageAdjustment, 0.1);
  });

  test("tenure=12 + age=25 临界值 → 0.5 medium", () => {
    const got = riskMod.calculateResignationRisk({ tenureMonths: 12, age: 25 });
    assert.equal(got.risk, 0.5);
  });
});

describe("[17] jiti - age 35+ → -0.1 调整", () => {
  test("tenure=12 + age=40 → 0.4 - 0.1 = 0.3 low", () => {
    const got = riskMod.calculateResignationRisk({ tenureMonths: 12, age: 40 });
    assert.equal(got.risk, 0.3, `期望 0.3, 实际 ${got.risk}`);
    assert.equal(got.breakdown.ageAdjustment, -0.1);
    assert.equal(got.level, "low");
  });

  test("tenure=24 + age=38 → 0.6 - 0.1 = 0.5 medium", () => {
    const got = riskMod.calculateResignationRisk({ tenureMonths: 24, age: 38 });
    assert.equal(got.risk, 0.5);
  });
});

// ============== 18-19. jiti - 越界处理 ==============

describe("[18] jiti - 越界 tenure=-5 → 0.5 中性 (不抛)", () => {
  test("tenureMonths = -5 (越界) → 中性降级", () => {
    const got = riskMod.calculateResignationRisk({ tenureMonths: -5 });
    assert.equal(got.risk, 0.5, `期望 0.5 (中性), 实际 ${got.risk}`);
    assert.equal(got.level, "medium");
    assert.equal(got.breakdown.tenureScore, 0.5);
  });
});

describe("[19] jiti - 越界 age=NaN → 0 调整 (不抛)", () => {
  test("age = NaN → 0 调整", () => {
    const got = riskMod.calculateResignationRisk({ tenureMonths: 12, age: NaN });
    assert.equal(got.risk, 0.4, `期望 0.4 (只有 tenure), 实际 ${got.risk}`);
    assert.equal(got.breakdown.ageAdjustment, 0, "age 调整应=0");
  });

  test("age = -5 (越界) → 0 调整 (函数只对 25-30 / 35+ 命中)", () => {
    const got = riskMod.calculateResignationRisk({ tenureMonths: 12, age: -5 });
    assert.equal(got.breakdown.ageAdjustment, 0);
  });
});

// ============== 20. jiti - reason 字段 ==============

describe("[20] jiti - reason 字段非空 + 含分数 + 含档位", () => {
  test("5 组合 (各 tenure + industry + age) reason 都非空 + 含分数", () => {
    const cases = [
      { tenureMonths: 3, industry: "互联网", age: 28 },
      { tenureMonths: 12, industry: "金融", age: 35 },
      { tenureMonths: 24, industry: "互联网", age: 30 },
      { tenureMonths: 48, industry: "其他", age: 40 },
      { tenureMonths: null, industry: null, age: null },
    ];
    for (const c of cases) {
      const got = riskMod.calculateResignationRisk(c);
      assert.ok(typeof got.reason === "string" && got.reason.length > 0, `reason 字段空`);
      // reason 应含风险分数
      assert.ok(got.reason.includes(got.risk.toFixed(2)), `reason 应含分数 ${got.risk.toFixed(2)}, 实际: ${got.reason}`);
    }
  });
});

// ============== 21. jiti - breakdown 字段 ==============

describe("[21] jiti - breakdown 字段含 tenureScore/industryAdjustment/ageAdjustment", () => {
  test("3 个 breakdown 字段都返回 (不论数值)", () => {
    const got = riskMod.calculateResignationRisk({ tenureMonths: 12, industry: "互联网", age: 28 });
    assert.ok(typeof got.breakdown.tenureScore === "number", "tenureScore 应是 number");
    assert.ok(typeof got.breakdown.industryAdjustment === "number", "industryAdjustment 应是 number");
    assert.ok(typeof got.breakdown.ageAdjustment === "number", "ageAdjustment 应是 number");
    assert.equal(got.breakdown.tenureScore, 0.4);
    assert.equal(got.breakdown.industryAdjustment, 0.1);
    assert.equal(got.breakdown.ageAdjustment, 0.1);
  });
});

// ============== 22. jiti - 4 档阈值 ==============

describe("[22] jiti - 4 档阈值 (extreme ≥ 0.7 / high 0.55-0.7 / medium 0.4-0.55 / low < 0.4)", () => {
  test("extreme / high / medium / low 4 档全覆盖", () => {
    // extreme: risk >= 0.7
    const extreme = riskMod.calculateResignationRisk({ tenureMonths: 3 });  // 0.8
    assert.equal(extreme.level, "extreme", `0.8 期望 extreme, 实际 ${extreme.level}`);

    // high: 0.55-0.7
    const high = riskMod.calculateResignationRisk({ tenureMonths: 24 });  // 0.6
    assert.equal(high.level, "high", `0.6 期望 high, 实际 ${high.level}`);

    // medium: 0.4-0.55
    const medium = riskMod.calculateResignationRisk({ tenureMonths: 12 });  // 0.4
    assert.equal(medium.level, "medium", `0.4 期望 medium, 实际 ${medium.level}`);

    // low: < 0.4
    const low = riskMod.calculateResignationRisk({ tenureMonths: 12, industry: "金融" });  // 0.3
    assert.equal(low.level, "low", `0.3 期望 low, 实际 ${low.level}`);
  });
});
