// AI Hunter · M4 阶段三 M4-3 跟进 Agent 加候选人分级动态调整 e2e 测试 (2026-08-18)
//
// 跑法: node tests/followup-agent/m4-3-grade.test.mjs
//   不依赖 Next dev 启动, 纯函数 + 静态文件测试
//
// 覆盖 (18 个 case, 7 静态 + 11 jiti 函数实测):
//   1.  静态: lib chatlist-types.ts FollowupAiResult 加 candidateGrade 字段
//   2.  静态: lib chatlist-types.ts FollowupAuditLog 加 candidateGrade 字段
//   3.  静态: lib chatlist-agent.ts FollowupSignals type 加 candidateGrade 字段
//   4.  静态: lib chatlist-agent.ts 4.6 步加 calculateCandidateGrade + 读 previousGrade
//   5.  静态: lib chatlist-agent.ts return FollowupAiResult 含 candidateGrade
//   6.  静态: lib chatlist-agent.ts auditLog 加 candidateGrade 字段
//   7.  静态: 0 emoji (维护者 7/30 拍板)
//   8.  jiti: calculateCandidateGrade(80) → A (跟 M4-1 联动, 复用 candidate-grader.ts)
//   9.  jiti: calculateCandidateGrade(60) → B
//   10. jiti: calculateCandidateGrade(40) → C
//   11. jiti: calculateCandidateGrade(20) → D
//   12. jiti: calculateCandidateGrade(null) → D 失败降级
//   13. jiti: 跟进动态调整模拟: previousGrade A + newGrade C → changed=true
//   14. jiti: 跟进动态调整模拟: previousGrade A + newGrade A → changed=false
//   15. jiti: 跟进动态调整模拟: previousGrade null + newGrade B → changed=false (首次无前值)
//   16. jiti: 跟进动态调整模拟: previousGrade D + newGrade A → changed=true (跨档升级)
//   17. jiti: 跟进动态调整模拟: previousGrade B + newGrade C → changed=true (跨档降级)
//   18. 静态: matchSignals 注入 followupSignalsBlock (3 维度信号)
//
// D-101 实战铁律: node 22 ESM 不支持 tsconfig paths alias @/lib, jiti alias {"@/lib": "<root>/src/lib"}
//
// 维护者 8/18 16:50 拍板: 都做 + 串行一起做
// M4 阶段三 = 沿用 4 Agent 继续加新维度 (5 sub)
// 本测试 = M4-3 子项 2 跟进 + 候选人分级动态调整 (跟 M4-1 子项 2 calculateCandidateGrade 联动)

import { test, describe } from "node:test";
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

// 加载 candidate-grader.ts (跟 M4-1 子项 2 联动, 复用)
const grader = jiti(join(ROOT, "src/lib/candidate-grader.ts"));

// ============== 1. 静态 - FollowupAiResult 加 candidateGrade ==============

describe("[1] 静态 - FollowupAiResult 加 candidateGrade 字段", () => {
  test("lib chatlist-types.ts FollowupAiResult interface 含 candidateGrade", () => {
    const types = readFileSync(join(ROOT, "src/lib/chatlist-types.ts"), "utf-8");
    const blockMatch = types.match(/export interface FollowupAiResult \{([\s\S]*?)\n\}/);
    assert.ok(blockMatch, "FollowupAiResult interface 未找到");
    const block = blockMatch[1];
    assert.ok(
      /candidateGrade\?:\s*\{/.test(block),
      "candidateGrade 字段缺失 (应为对象, 含 grade/score/reason/changed/previousGrade)"
    );
    // 注释含 M4 阶段三子项 2 关键词
    assert.ok(
      /(M4 阶段三子项 2|候选人分级动态调整|跟 M4-1 子项 2 联动)/.test(block),
      "candidateGrade 注释说明缺失"
    );
  });
});

// ============== 2. 静态 - FollowupAuditLog 加 candidateGrade ==============

describe("[2] 静态 - FollowupAuditLog 加 candidateGrade 字段", () => {
  test("lib chatlist-types.ts FollowupAuditLog interface 含 candidateGrade", () => {
    const types = readFileSync(join(ROOT, "src/lib/chatlist-types.ts"), "utf-8");
    const blockMatch = types.match(/export interface FollowupAuditLog \{([\s\S]*?)\n\}/);
    assert.ok(blockMatch, "FollowupAuditLog interface 未找到");
    const block = blockMatch[1];
    assert.ok(
      /candidateGrade\?:\s*\{/.test(block),
      "FollowupAuditLog.candidateGrade 字段缺失"
    );
  });
});

// ============== 3. 静态 - FollowupSignals type ==============

describe("[3] 静态 - FollowupSignals type 加 candidateGrade 字段", () => {
  test("lib chatlist-agent.ts type FollowupSignals 含 candidateGrade", () => {
    const agent = readFileSync(join(ROOT, "src/lib/chatlist-agent.ts"), "utf-8");
    const fsMatch = agent.match(/type FollowupSignals\s*=\s*\{([\s\S]*?)\n\}/);
    assert.ok(fsMatch, "FollowupSignals type 未找到");
    const block = fsMatch[1];
    assert.ok(
      /candidateGrade:\s*\{/.test(block),
      "FollowupSignals.candidateGrade 字段缺失"
    );
    // 4 子字段: grade / score / reason / changed / previousGrade
    assert.ok(/grade:\s*"A"\s*\|\s*"B"\s*\|\s*"C"\s*\|\s*"D"/.test(block), "grade 字段缺失");
    assert.ok(/score:\s*number/.test(block), "score 字段缺失");
    assert.ok(/reason:\s*string/.test(block), "reason 字段缺失");
    assert.ok(/changed:\s*boolean/.test(block), "changed 字段缺失");
    assert.ok(/previousGrade:\s*"A"\s*\|\s*"B"\s*\|\s*"C"\s*\|\s*"D"\s*\|\s*null/.test(block), "previousGrade 字段缺失");
  });
});

// ============== 4. 静态 - 4.6 步 ==============

describe("[4] 静态 - 4.6 步加 calculateCandidateGrade + 读 previousGrade", () => {
  test("lib chatlist-agent.ts 4.6 步注释 + calculateCandidateGrade 调用 + 读 previousGrade", () => {
    const agent = readFileSync(join(ROOT, "src/lib/chatlist-agent.ts"), "utf-8");
    // 4.6 步注释
    assert.ok(
      /4\.6\)\s*v0\.8\.50\s*M4\s*阶段三\s*子项\s*2/.test(agent),
      "4.6) v0.8.50 M4 阶段三 子项 2 步骤注释缺失"
    );
    // 动态 import calculateCandidateGrade
    assert.ok(
      /await import\("\.\/candidate-grader"\)/.test(agent),
      "动态 import('./candidate-grader') 缺失 (跟 M4-1 子项 2 联动)"
    );
    // 读 previousGrade (customFields)
    assert.ok(
      /customFields[\s\S]{0,200}candidateGrade/.test(agent),
      "读 previousGrade (customFields.candidateGrade) 路径缺失"
    );
  });
});

// ============== 5. 静态 - return FollowupAiResult ==============

describe("[5] 静态 - return FollowupAiResult 含 candidateGrade", () => {
  test("lib chatlist-agent.ts 成功 return { ... candidateGrade: matchSignals.candidateGrade ... }", () => {
    const agent = readFileSync(join(ROOT, "src/lib/chatlist-agent.ts"), "utf-8");
    const returnMatch = agent.match(/return \{[\s\S]{0,800}candidateGrade:\s*matchSignals\.candidateGrade,?\s*\}/);
    assert.ok(returnMatch, "return { ... candidateGrade ... } 块缺失");
  });
});

// ============== 6. 静态 - auditLog 加 candidateGrade ==============

describe("[6] 静态 - auditLog 加 candidateGrade 字段", () => {
  test("lib chatlist-agent.ts auditLog 构造含 candidateGrade 字段", () => {
    const agent = readFileSync(join(ROOT, "src/lib/chatlist-agent.ts"), "utf-8");
    // auditLog 块 (跟 offerProbability 同一处)
    const auditMatch = agent.match(/const auditLog: FollowupAuditLog\s*=\s*\{([\s\S]*?)\n\s*\};/);
    assert.ok(auditMatch, "auditLog 构造块未找到");
    const block = auditMatch[1];
    assert.ok(
      /candidateGrade:\s*matchSignals\.candidateGrade/.test(block),
      "auditLog.candidateGrade 字段缺失"
    );
  });
});

// ============== 7. 静态 - 0 emoji ==============

describe("[7] 静态 - 0 emoji (维护者 7/30 拍板)", () => {
  test("lib chatlist-agent.ts + chatlist-types.ts 0 emoji", () => {
    const files = [
      "src/lib/chatlist-agent.ts",
      "src/lib/chatlist-types.ts",
    ];
    const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F1E6}-\u{1F1FF}\u{FE0F}]/u;
    for (const f of files) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      assert.ok(!emojiRe.test(content), `${f} 含 emoji`);
    }
  });
});

// ============== 8-12. jiti - 跟 M4-1 联动 ==============

describe("[8] jiti - calculateCandidateGrade(80) → A (跟 M4-1 子项 2 联动)", () => {
  test("M4-3 复用 candidate-grader.ts, profileMatch=80 → A 档", () => {
    const got = grader.calculateCandidateGrade(80);
    assert.equal(got.grade, "A");
    assert.equal(got.score, 80);
  });
});

describe("[9] jiti - calculateCandidateGrade(60) → B", () => {
  test("profileMatch=60 → B 档", () => {
    const got = grader.calculateCandidateGrade(60);
    assert.equal(got.grade, "B");
  });
});

describe("[10] jiti - calculateCandidateGrade(40) → C", () => {
  test("profileMatch=40 → C 档", () => {
    const got = grader.calculateCandidateGrade(40);
    assert.equal(got.grade, "C");
  });
});

describe("[11] jiti - calculateCandidateGrade(20) → D", () => {
  test("profileMatch=20 → D 档", () => {
    const got = grader.calculateCandidateGrade(20);
    assert.equal(got.grade, "D");
  });
});

describe("[12] jiti - calculateCandidateGrade(null) → D 失败降级", () => {
  test("profileMatch=null → D 档 (跟 M4-1 失败降级一致)", () => {
    const got = grader.calculateCandidateGrade(null);
    assert.equal(got.grade, "D");
    assert.equal(got.score, 0);
  });
});

// ============== 13-17. jiti - 跟进动态调整模拟 (changed 字段) ==============

describe("[13] jiti - 跟进动态调整模拟: previousGrade A + newGrade C → changed=true", () => {
  test("候选人从 A 降到 C (跨档降级) → changed=true", () => {
    // 模拟: 之前 grade=A, 跟进后 profileMatch 降到 40 → newGrade=C
    const previousGrade = "A";
    const profileMatch = 40;
    const newGrade = grader.calculateCandidateGrade(profileMatch);
    const changed = previousGrade !== null && previousGrade !== newGrade.grade;
    assert.equal(changed, true, "A→C 应触发 changed=true");
    assert.equal(newGrade.grade, "C");
    assert.equal(previousGrade, "A");
  });
});

describe("[14] jiti - 跟进动态调整模拟: previousGrade A + newGrade A → changed=false", () => {
  test("候选人保持 A 档 → changed=false", () => {
    const previousGrade = "A";
    const profileMatch = 85;
    const newGrade = grader.calculateCandidateGrade(profileMatch);
    const changed = previousGrade !== null && previousGrade !== newGrade.grade;
    assert.equal(changed, false, "A→A 不应触发 changed");
    assert.equal(newGrade.grade, "A");
  });
});

describe("[15] jiti - 跟进动态调整模拟: previousGrade null + newGrade B → changed=false (首次无前值)", () => {
  test("首次跟进无前值 grade → changed=false (不当作升级)", () => {
    const previousGrade = null;  // 首次, ProjectCandidate.customFields 无 candidateGrade
    const profileMatch = 65;
    const newGrade = grader.calculateCandidateGrade(profileMatch);
    const changed = previousGrade !== null && previousGrade !== newGrade.grade;
    assert.equal(changed, false, "首次 null→B 不应触发 changed (无对比基准)");
    assert.equal(newGrade.grade, "B");
  });
});

describe("[16] jiti - 跟进动态调整模拟: previousGrade D + newGrade A → changed=true (跨档升级)", () => {
  test("候选人从 D 升到 A (跨档升级) → changed=true", () => {
    const previousGrade = "D";
    const profileMatch = 85;
    const newGrade = grader.calculateCandidateGrade(profileMatch);
    const changed = previousGrade !== null && previousGrade !== newGrade.grade;
    assert.equal(changed, true, "D→A 应触发 changed=true");
    assert.equal(newGrade.grade, "A");
    assert.equal(previousGrade, "D");
  });
});

describe("[17] jiti - 跟进动态调整模拟: previousGrade B + newGrade C → changed=true (跨档降级)", () => {
  test("候选人从 B 降到 C (相邻降级) → changed=true", () => {
    const previousGrade = "B";
    const profileMatch = 50;
    const newGrade = grader.calculateCandidateGrade(profileMatch);
    const changed = previousGrade !== null && previousGrade !== newGrade.grade;
    assert.equal(changed, true, "B→C 应触发 changed=true");
    assert.equal(newGrade.grade, "C");
  });
});

// ============== 18. 静态 - followupSignalsBlock 3 维度信号 ==============

describe("[18] 静态 - followupSignalsBlock 3 维度信号 (含 C 候选人分级)", () => {
  test("lib chatlist-agent.ts followupSignalsBlock 含 3 维度 (interviewStage + offerProbability + candidateGrade)", () => {
    const agent = readFileSync(join(ROOT, "src/lib/chatlist-agent.ts"), "utf-8");
    // 找 followupSignalsBlock 函数
    const blockMatch = agent.match(/function followupSignalsBlock\([^)]*\):\s*string\s*\{([\s\S]*?)\n\}/);
    assert.ok(blockMatch, "followupSignalsBlock 函数未找到");
    const block = blockMatch[1];
    // 3 维度: B 面试阶段 + B Offer 概率 + C 候选人分级
    assert.ok(/interviewStage/.test(block), "B 面试阶段信号缺失");
    assert.ok(/offerProbability/.test(block), "B Offer 概率信号缺失");
    assert.ok(/candidateGrade/.test(block), "C 候选人分级信号缺失");
    // 注释含 changed 字段说明
    assert.ok(/changed/.test(block), "changed 字段说明缺失");
    // 4 档说明 A/B/C/D
    assert.ok(/A\s*≥\s*80/.test(block) || /A ≥ 80/.test(block) || /A >=\s*80/.test(block), "4 档阈值说明缺失 (A ≥ 80)");
  });
});
