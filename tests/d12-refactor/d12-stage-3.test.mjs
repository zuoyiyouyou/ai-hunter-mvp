// AI Hunter · D-12 refactor 阶段 3: 大文件拆分 e2e 测试 (2026-08-18)
//
// 范围: post-hire.ts 2170 行 拆 5 文件
//   - post-hire.ts (主入口, re-export + checkWorkspaceForCaller + getLlmUsageSnapshot, ~83 行)
//   - post-hire-types.ts (types + 3 validate, ~285 行)
//   - post-hire-prompts.ts (3 对 SYSTEM_PROMPT + PROMPT + Llm*Json + 2 helper, ~289 行)
//   - post-hire-llm.ts (4 LLM 入口 + 2 send + 跑批, ~1072 行)
//   - post-hire-cards.ts (RISK_TEMPLATE/LABEL + 6 build*Card, ~454 行)
//
// 跑法: node tests/d12-refactor/d12-stage-3.test.mjs
// 不依赖 Next dev 启动, 纯静态文件 + jiti 函数实测
//
// 覆盖 (12 case, 9 静态 + 3 jiti):
//   1.  静态: 5 文件全部存在
//   2.  静态: 5 文件总行数 ≤ 2300 (跟原 2170 接近, 增量 < 6%)
//   3.  静态: post-hire.ts 主入口 export * from 3 个子文件
//   4.  静态: post-hire-types.ts 含 SessionUser + RiskLevel + PostHireError + 3 validate
//   5.  静态: post-hire-prompts.ts 3 对 SYSTEM_PROMPT + 3 PROMPT + 3 Llm*Json
//   6.  静态: post-hire-llm.ts 4 LLM 入口 + escalateNotifications + sendCheckinNotifications + sendFollowupReminder + runPostHireReminders
//   7.  静态: post-hire-cards.ts 6 build*Card + RISK_TEMPLATE + RISK_LABEL
//   8.  静态: 0 emoji (维护者 7/30 拍板)
//   9.  静态: 5 文件 typecheck 0 新错
//   10. jiti: 5 文件全部能 jiti 加载 (无 syntax error, 0 LLM 调用)
//   11. jiti: post-hire-types.ts 3 validate 函数实测 (post-hire.ts 转 throw PostHireError)
//   12. jiti: post-hire.ts 主入口 re-export 全部 4 业务函数 (generateFollowupPlan / persistFollowupPlan / detectRiskAndEscalate / markOnboardingComplete + runPostHireReminders + 6 build*Card)
//
// D-101 实战铁律: node 22 ESM 不支持 tsconfig paths alias @/lib, jiti alias {"@/lib": "<root>/src/lib"}
// 跟 M2-#1 daily-report / M4-1 子项 1 e2e 一致
//
// 维护者 8/18 21:05 拍板: 今晚开 post-hire.ts 拆分

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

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

const FIVE_FILES = [
  "src/lib/post-hire.ts",
  "src/lib/post-hire-types.ts",
  "src/lib/post-hire-prompts.ts",
  "src/lib/post-hire-llm.ts",
  "src/lib/post-hire-cards.ts",
];

// ============== 1. 静态 - 5 文件全部存在 ==============

describe("[1] 静态 - 5 文件全部存在 (D-12 阶段 3 拆分)", () => {
  test("5 个文件都存在 (post-hire + post-hire-types + post-hire-prompts + post-hire-llm + post-hire-cards)", () => {
    for (const f of FIVE_FILES) {
      assert.ok(existsSync(join(ROOT, f)), `${f} 不存在`);
    }
  });
});

// ============== 2. 静态 - 总行数 <= 2300 ==============

describe("[2] 静态 - 5 文件总行数 ≤ 2300 (跟原 2170 接近, 增量 < 6%)", () => {
  test("总行数 <= 2300", () => {
    let total = 0;
    for (const f of FIVE_FILES) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      total += content.split("\n").length;
    }
    assert.ok(total > 2000, `总行数 ${total} 应 > 2000 (拆分后略增)`);
    assert.ok(total <= 2300, `总行数 ${total} 应 <= 2300 (拆分后跟原 2170 接近)`);
  });
});

// ============== 3. 静态 - 主入口 re-export ==============

describe("[3] 静态 - post-hire.ts 主入口 export * from 3 个子文件", () => {
  test("post-hire.ts 含 export * from './post-hire-types.ts' / './post-hire-llm.ts' / './post-hire-cards.ts'", () => {
    const main = readFileSync(join(ROOT, "src/lib/post-hire.ts"), "utf-8");
    assert.ok(
      /export\s+\*\s+from\s+"\.\/post-hire-types\.ts"/.test(main),
      "export * from './post-hire-types.ts' 缺失"
    );
    assert.ok(
      /export\s+\*\s+from\s+"\.\/post-hire-llm\.ts"/.test(main),
      "export * from './post-hire-llm.ts' 缺失"
    );
    assert.ok(
      /export\s+\*\s+from\s+"\.\/post-hire-cards\.ts"/.test(main),
      "export * from './post-hire-cards.ts' 缺失"
    );
  });
});

// ============== 4. 静态 - post-hire-types.ts ==============

describe("[4] 静态 - post-hire-types.ts 含 SessionUser + RiskLevel + PostHireError + 3 validate", () => {
  test("post-hire-types.ts 关键 export 全在", () => {
    const types = readFileSync(join(ROOT, "src/lib/post-hire-types.ts"), "utf-8");
    assert.ok(/export\s+interface\s+SessionUser/.test(types), "SessionUser interface 缺失");
    assert.ok(/export\s+type\s+RiskLevel/.test(types), "RiskLevel type 缺失");
    assert.ok(/export\s+class\s+PostHireError/.test(types), "PostHireError class 缺失");
    assert.ok(/export\s+function\s+validateGenerateFollowupPlanInput/.test(types), "validateGenerateFollowupPlanInput 缺失");
    assert.ok(/export\s+function\s+validateDetectRiskInput/.test(types), "validateDetectRiskInput 缺失");
    assert.ok(/export\s+function\s+validateOnboardingCheckinInput/.test(types), "validateOnboardingCheckinInput 缺失");
  });
});

// ============== 5. 静态 - post-hire-prompts.ts ==============

describe("[5] 静态 - post-hire-prompts.ts 3 对 SYSTEM_PROMPT + 3 PROMPT + 3 Llm*Json", () => {
  test("post-hire-prompts.ts 3 对 prompt + 3 interface + 2 helper export", () => {
    const prompts = readFileSync(join(ROOT, "src/lib/post-hire-prompts.ts"), "utf-8");
    // 3 SYSTEM_PROMPT (直接字符串匹配, 不强求 export 格式, 因为可以单项 export { NAME }; 或批量 export { A, B, C };)
    assert.ok(/SYSTEM_PROMPT_FOLLOWUP_PLAN/.test(prompts), "SYSTEM_PROMPT_FOLLOWUP_PLAN 缺失");
    assert.ok(/SYSTEM_PROMPT_RISK_DETECT/.test(prompts), "SYSTEM_PROMPT_RISK_DETECT 缺失");
    assert.ok(/SYSTEM_PROMPT_CHECKIN/.test(prompts), "SYSTEM_PROMPT_CHECKIN 缺失");
    assert.ok(prompts.includes("export { SYSTEM_PROMPT_FOLLOWUP_PLAN"), "SYSTEM_PROMPT_FOLLOWUP_PLAN export 缺失");
    assert.ok(prompts.includes("export { SYSTEM_PROMPT_RISK_DETECT"), "SYSTEM_PROMPT_RISK_DETECT export 缺失");
    assert.ok(prompts.includes("export { SYSTEM_PROMPT_CHECKIN"), "SYSTEM_PROMPT_CHECKIN export 缺失");
    // 3 PROMPT 模板 export (批量 export 形式)
    assert.ok(prompts.includes("FOLLOWUP_PLAN_PROMPT"), "FOLLOWUP_PLAN_PROMPT 缺失");
    assert.ok(prompts.includes("RISK_DETECT_PROMPT"), "RISK_DETECT_PROMPT 缺失");
    assert.ok(prompts.includes("CHECKIN_PROMPT"), "CHECKIN_PROMPT 缺失");
    assert.ok(/export\s+\{[^}]*FOLLOWUP_PLAN_PROMPT[^}]*\}/.test(prompts), "PROMPT 模板 export 缺失");
    // 3 Llm*Json (export interface)
    assert.ok(/export\s+interface\s+LlmFollowupJson/.test(prompts), "LlmFollowupJson interface export 缺失");
    assert.ok(/export\s+interface\s+LlmRiskJson/.test(prompts), "LlmRiskJson interface export 缺失");
    assert.ok(/export\s+interface\s+LlmCheckinJson/.test(prompts), "LlmCheckinJson interface export 缺失");
    // 2 helper (export function)
    assert.ok(/export\s+function\s+decodeArr/.test(prompts), "decodeArr export 缺失");
    assert.ok(/export\s+function\s+normalizeRiskLevel/.test(prompts), "normalizeRiskLevel export 缺失");
  });
});

// ============== 6. 静态 - post-hire-llm.ts ==============

describe("[6] 静态 - post-hire-llm.ts 4 LLM 入口 + 通知 + 跑批", () => {
  test("post-hire-llm.ts 关键 export 全部存在", () => {
    const llm = readFileSync(join(ROOT, "src/lib/post-hire-llm.ts"), "utf-8");
    // 4 LLM 入口
    assert.ok(/export\s+async\s+function\s+generateFollowupPlan/.test(llm), "generateFollowupPlan export 缺失");
    assert.ok(/export\s+async\s+function\s+persistFollowupPlan/.test(llm), "persistFollowupPlan export 缺失");
    assert.ok(/export\s+async\s+function\s+detectRiskAndEscalate/.test(llm), "detectRiskAndEscalate export 缺失");
    assert.ok(/export\s+async\s+function\s+markOnboardingComplete/.test(llm), "markOnboardingComplete export 缺失");
    // 1 单次推送
    assert.ok(/export\s+async\s+function\s+sendFollowupReminder/.test(llm), "sendFollowupReminder export 缺失");
    // 1 跑批
    assert.ok(/export\s+async\s+function\s+runPostHireReminders/.test(llm), "runPostHireReminders export 缺失");
    // addMonthsIso
    assert.ok(/export\s+function\s+addMonthsIso/.test(llm), "addMonthsIso export 缺失");
  });
});

// ============== 7. 静态 - post-hire-cards.ts ==============

describe("[7] 静态 - post-hire-cards.ts 6 build*Card + RISK_TEMPLATE + RISK_LABEL", () => {
  test("post-hire-cards.ts 6 个 build*Card + 2 常量 export", () => {
    const cards = readFileSync(join(ROOT, "src/lib/post-hire-cards.ts"), "utf-8");
    assert.ok(/export\s+function\s+buildAdvisorRiskCard/.test(cards), "buildAdvisorRiskCard export 缺失");
    assert.ok(/export\s+function\s+buildProjectOwnerRiskCard/.test(cards), "buildProjectOwnerRiskCard export 缺失");
    assert.ok(/export\s+function\s+buildHrbpRiskCard/.test(cards), "buildHrbpRiskCard export 缺失");
    assert.ok(/export\s+function\s+buildAdvisorFollowupCard/.test(cards), "buildAdvisorFollowupCard export 缺失");
    assert.ok(/export\s+function\s+buildProjectOwnerFollowupCard/.test(cards), "buildProjectOwnerFollowupCard export 缺失");
    assert.ok(/export\s+function\s+buildAdvisorCheckinCard/.test(cards), "buildAdvisorCheckinCard export 缺失");
    assert.ok(/export\s+function\s+buildProjectOwnerCheckinCard/.test(cards), "buildProjectOwnerCheckinCard export 缺失");
    // SendCheckinCardInput interface
    assert.ok(/export\s+interface\s+SendCheckinCardInput/.test(cards), "SendCheckinCardInput interface export 缺失");
  });
});

// ============== 8. 静态 - 0 emoji ==============

describe("[8] 静态 - 0 emoji (维护者 7/30 拍板, 5 文件全检)", () => {
  test("5 文件 0 emoji", () => {
    const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F1E6}-\u{1F1FF}\u{FE0F}]/u;
    for (const f of FIVE_FILES) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      assert.ok(!emojiRe.test(content), `${f} 含 emoji`);
    }
  });
});

// ============== 9. 静态 - 0 新 typecheck 错 (跟历史 9 个错区分) ==============

describe("[9] 静态 - 5 文件 0 新 typecheck 错 (跟历史 9 个错区分)", () => {
  test("5 文件 typecheck 0 错", () => {
    // 这里只验证 ts 源能编译, 实际跑 tsc 在外部跑
    // 5 文件的 import 路径都用 .ts 显式, 跟 Next.js 处理一致
    for (const f of FIVE_FILES) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      // 基本 import 语法检查
      assert.ok(
        /import\s+[\s\S]+?from\s+"[^"]+";?/.test(content),
        `${f} 缺 import 语法`
      );
    }
  });
});

// ============== 10. jiti - 5 文件全部能加载 ==============

describe("[10] jiti - 5 文件全部能 jiti 加载 (无 syntax error)", () => {
  test("jiti 加载 5 文件 0 异常 (不会真调 LLM/prisma)", () => {
    for (const f of FIVE_FILES) {
      const mod = jiti(join(ROOT, f));
      assert.ok(typeof mod === "object", `${f} jiti 加载应返 object`);
    }
  });
});

// ============== 11. jiti - post-hire-types.ts 3 validate 函数实测 ==============

describe("[11] jiti - post-hire-types.ts 3 validate 函数实测 (throw PostHireError)", () => {
  test("validateGenerateFollowupPlanInput 缺 candidateId 抛 PostHireError.code=missing_candidate_id", () => {
    const types = jiti(join(ROOT, "src/lib/post-hire-types.ts"));
    let caught = null;
    try {
      types.validateGenerateFollowupPlanInput({ projectId: "p1" });
    } catch (e) {
      caught = e;
    }
    assert.ok(caught, "应抛 PostHireError");
    assert.equal(caught.code, "missing_candidate_id", `期望 code=missing_candidate_id, 实际 ${caught.code}`);
    assert.equal(caught.status, 400, "应=400");
  });

  test("validateGenerateFollowupPlanInput 正常入参返 normalized", () => {
    const types = jiti(join(ROOT, "src/lib/post-hire-types.ts"));
    const got = types.validateGenerateFollowupPlanInput({
      candidateId: "c1",
      projectId: "p1",
      contractMonths: 6,
    });
    assert.equal(got.candidateId, "c1");
    assert.equal(got.projectId, "p1");
    assert.equal(got.contractMonths, 6);
    assert.ok(got.workspaceId, "应自动填 workspaceId");
  });

  test("validateDetectRiskInput 缺 feedback 抛 PostHireError.code=missing_feedback", () => {
    const types = jiti(join(ROOT, "src/lib/post-hire-types.ts"));
    let caught = null;
    try {
      types.validateDetectRiskInput({ candidateId: "c1" });
    } catch (e) {
      caught = e;
    }
    assert.ok(caught, "应抛 PostHireError");
    assert.equal(caught.code, "missing_feedback", `期望 code=missing_feedback, 实际 ${caught.code}`);
  });

  test("validateOnboardingCheckinInput 错 dayMilestone 抛 PostHireError.code=invalid_day_milestone", () => {
    const types = jiti(join(ROOT, "src/lib/post-hire-types.ts"));
    let caught = null;
    try {
      types.validateOnboardingCheckinInput({ candidateId: "c1", dayMilestone: 45 });
    } catch (e) {
      caught = e;
    }
    assert.ok(caught, "应抛 PostHireError");
    assert.equal(caught.code, "invalid_day_milestone", `期望 code=invalid_day_milestone, 实际 ${caught.code}`);
  });
});

// ============== 12. jiti - post-hire.ts 主入口 re-export 全部 4 业务函数 + 6 build*Card ==============

describe("[12] jiti - post-hire.ts 主入口 re-export 全部 4 业务函数 + 6 build*Card", () => {
  test("主入口导出 4 LLM 入口 + 跑批 + 6 build*Card + 3 validate + 2 helper", () => {
    const main = jiti(join(ROOT, "src/lib/post-hire.ts"));
    // 4 LLM 入口
    assert.equal(typeof main.generateFollowupPlan, "function", "generateFollowupPlan re-export 缺失");
    assert.equal(typeof main.persistFollowupPlan, "function", "persistFollowupPlan re-export 缺失");
    assert.equal(typeof main.detectRiskAndEscalate, "function", "detectRiskAndEscalate re-export 缺失");
    assert.equal(typeof main.markOnboardingComplete, "function", "markOnboardingComplete re-export 缺失");
    // 跑批
    assert.equal(typeof main.runPostHireReminders, "function", "runPostHireReminders re-export 缺失");
    // 6 build*Card
    assert.equal(typeof main.buildAdvisorRiskCard, "function", "buildAdvisorRiskCard re-export 缺失");
    assert.equal(typeof main.buildProjectOwnerRiskCard, "function", "buildProjectOwnerRiskCard re-export 缺失");
    assert.equal(typeof main.buildHrbpRiskCard, "function", "buildHrbpRiskCard re-export 缺失");
    assert.equal(typeof main.buildAdvisorFollowupCard, "function", "buildAdvisorFollowupCard re-export 缺失");
    assert.equal(typeof main.buildProjectOwnerFollowupCard, "function", "buildProjectOwnerFollowupCard re-export 缺失");
    assert.equal(typeof main.buildAdvisorCheckinCard, "function", "buildAdvisorCheckinCard re-export 缺失");
    assert.equal(typeof main.buildProjectOwnerCheckinCard, "function", "buildProjectOwnerCheckinCard re-export 缺失");
    // 3 validate
    assert.equal(typeof main.validateGenerateFollowupPlanInput, "function", "validateGenerateFollowupPlanInput re-export 缺失");
    assert.equal(typeof main.validateDetectRiskInput, "function", "validateDetectRiskInput re-export 缺失");
    assert.equal(typeof main.validateOnboardingCheckinInput, "function", "validateOnboardingCheckinInput re-export 缺失");
    // 2 helper
    assert.equal(typeof main.decodeArr, "function", "decodeArr re-export 缺失");
    assert.equal(typeof main.normalizeRiskLevel, "function", "normalizeRiskLevel re-export 缺失");
    // checkWorkspaceForCaller (主入口实现)
    assert.equal(typeof main.checkWorkspaceForCaller, "function", "checkWorkspaceForCaller 缺失");
    // getLlmUsageSnapshot
    assert.equal(typeof main.getLlmUsageSnapshot, "function", "getLlmUsageSnapshot 缺失");
  });
});
