// AI Hunter · M4 阶段三 M4-1 寻源 Agent 加候选人分级 e2e 测试 (2026-08-18)
//
// 跑法: node tests/sourcing-agent/m4-1-grade.test.mjs
//   不依赖 Next dev 启动, 纯函数 + 静态文件测试
//
// 覆盖 (19 个 case, 7 静态 + 12 jiti 函数实测):
//   1.  静态: lib sourcing-types.ts ProcessedCandidate 加 candidateGrade 字段
//   2.  静态: lib sourcing-types.ts 新 CandidateGrade interface (grade/score/reason)
//   3.  静态: lib sourcing-agent.ts import calculateCandidateGrade from candidate-grader
//   4.  静态: lib sourcing-agent.ts 4.6 步注释 + calculateCandidateGrade(profileMatch) 调用
//   5.  静态: lib sourcing-agent.ts ProcessedCandidate return 加 candidateGrade 字段
//   6.  静态: lib candidate-grader.ts 文件存在 + export calculateCandidateGrade + CANDIDATE_GRADE_THRESHOLDS
//   7.  静态: 0 emoji (维护者 7/30 拍板)
//   8.  jiti: calculateCandidateGrade(80) → A 档
//   9.  jiti: calculateCandidateGrade(60) → B 档
//   10. jiti: calculateCandidateGrade(40) → C 档
//   11. jiti: calculateCandidateGrade(20) → D 档
//   12. jiti: calculateCandidateGrade(null) → D 档 (失败降级)
//   13. jiti: calculateCandidateGrade(undefined) → D 档 (失败降级)
//   14. jiti: calculateCandidateGrade(NaN) → D 档 (失败降级)
//   15. jiti: calculateCandidateGrade(150) → 截断 100 → A 档
//   16. jiti: calculateCandidateGrade(-10) → 截断 0 → D 档
//   17. jiti: calculateCandidateGrade(85.7) → round 86 → A 档
//   18. jiti: reason 字段非空 (4 档都有 reason)
//   19. jiti: CANDIDATE_GRADE_THRESHOLDS 常量正确 (A=80, B=60, C=40, D=0)
//
// D-101 实战铁律: node 22 ESM 不支持 tsconfig paths alias @/lib, 用 readFileSync + 正则 + jiti 风格
//   - 静态 case 1-7: readFileSync + 正则
//   - jiti case 8-19: 用 _jiti-loader 调 candidate-grader 真跑 (纯函数, 无副作用, 不拉 prisma)
//
// 维护者 8/18 拍板 M4 阶段三 子项 2 寻源 + 候选人分级

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// 加载 jiti (调 calculateCandidateGrade 真跑, D-101 风格 node 22 ESM 不能用 @/lib alias)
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

// 加载 candidate-grader.ts (纯函数, 无副作用)
const grader = jiti(join(ROOT, "src/lib/candidate-grader.ts"));

// ============== 1. 静态 - ProcessedCandidate 加 candidateGrade ==============

describe("[1] 静态 - ProcessedCandidate 加 candidateGrade 字段", () => {
  test("lib sourcing-types.ts ProcessedCandidate interface 含 candidateGrade?: CandidateGrade | null", () => {
    const types = readFileSync(join(ROOT, "src/lib/sourcing-types.ts"), "utf-8");
    // 找 ProcessedCandidate 块 (到下一个 export interface 或 } 闭合)
    const blockMatch = types.match(/export interface ProcessedCandidate \{([\s\S]*?)\n\}/);
    assert.ok(blockMatch, "ProcessedCandidate interface 未找到");
    const block = blockMatch[1];
    assert.ok(
      /candidateGrade\?:\s*CandidateGrade\s*\|\s*null/.test(block),
      "candidateGrade?: CandidateGrade | null 字段缺失"
    );
    // 注释含 M4 阶段三子项 2 关键词
    assert.ok(
      /(M4 阶段三|候选人分级|4 档)/.test(block),
      "candidateGrade 注释说明缺失 (应含 'M4 阶段三' 或 '候选人分级' 或 '4 档')"
    );
  });
});

// ============== 2. 静态 - CandidateGrade interface ==============

describe("[2] 静态 - CandidateGrade interface (grade/score/reason)", () => {
  test("lib sourcing-types.ts export interface CandidateGrade { grade, score, reason }", () => {
    const types = readFileSync(join(ROOT, "src/lib/sourcing-types.ts"), "utf-8");
    const blockMatch = types.match(/export interface CandidateGrade \{([\s\S]*?)\n\}/);
    assert.ok(blockMatch, "CandidateGrade interface 未找到");
    const block = blockMatch[1];
    // grade: A/B/C/D union
    assert.ok(
      /grade:\s*"A"\s*\|\s*"B"\s*\|\s*"C"\s*\|\s*"D"/.test(block),
      "grade 字段类型 'A' | 'B' | 'C' | 'D' 缺失"
    );
    // score: number
    assert.ok(/score:\s*number/.test(block), "score: number 字段缺失");
    // reason: string
    assert.ok(/reason:\s*string/.test(block), "reason: string 字段缺失");
  });
});

// ============== 3. 静态 - sourcing-agent.ts import ==============

describe("[3] 静态 - sourcing-agent.ts import calculateCandidateGrade", () => {
  test("lib sourcing-agent.ts 含 import { calculateCandidateGrade } from './candidate-grader'", () => {
    const agent = readFileSync(join(ROOT, "src/lib/sourcing-agent.ts"), "utf-8");
    assert.ok(
      /import\s*\{\s*calculateCandidateGrade\s*\}\s*from\s*"\.\/candidate-grader"/.test(agent),
      "import { calculateCandidateGrade } from './candidate-grader' 缺失"
    );
  });
});

// ============== 4. 静态 - 4.6 步 + calculateCandidateGrade 调用 ==============

describe("[4] 静态 - 4.6 步 + calculateCandidateGrade 调用", () => {
  test("lib sourcing-agent.ts 4.6 步注释 + calculateCandidateGrade(profileMatch) 调用", () => {
    const agent = readFileSync(join(ROOT, "src/lib/sourcing-agent.ts"), "utf-8");
    // 4.6 步注释 (M4 阶段三子项 2 关键词)
    assert.ok(
      /4\.6\)\s*v0\.8\.50\s*M4\s*阶段三\s*子项\s*2/.test(agent),
      "4.6) v0.8.50 M4 阶段三 子项 2 步骤注释缺失"
    );
    // calculateCandidateGrade 调用 (传 profileMatch 进去)
    assert.ok(
      /calculateCandidateGrade\(\s*profileMatch\s*\)/.test(agent),
      "calculateCandidateGrade(profileMatch) 调用缺失"
    );
    // 注释说寻源阶段只用 profileMatch 1 维
    assert.ok(
      /(只用|仅用|1 维|一维|profileMatch 1)/.test(agent),
      "注释 '只用 profileMatch 1 维' 缺失"
    );
  });
});

// ============== 5. 静态 - return 加 candidateGrade ==============

describe("[5] 静态 - ProcessedCandidate return 加 candidateGrade 字段", () => {
  test("lib sourcing-agent.ts 成功 return { ... candidateGrade, ... } 块", () => {
    const agent = readFileSync(join(ROOT, "src/lib/sourcing-agent.ts"), "utf-8");
    // 找成功 return 块 (跟 profileMatch 同一处)
    const returnMatch = agent.match(/return \{\s*raw,[\s\S]{0,800}profileMatch,[\s\S]{0,100}candidateGrade,?\s*\}/);
    assert.ok(returnMatch, "return { ... candidateGrade, ... } 块缺失 (应在 profileMatch 之后)");
  });
});

// ============== 6. 静态 - candidate-grader.ts 文件 + export ==============

describe("[6] 静态 - candidate-grader.ts 文件 + export", () => {
  test("lib candidate-grader.ts 文件存在 + export calculateCandidateGrade + export CANDIDATE_GRADE_THRESHOLDS", () => {
    const fp = join(ROOT, "src/lib/candidate-grader.ts");
    assert.ok(existsSync(fp), "candidate-grader.ts 文件不存在");
    const content = readFileSync(fp, "utf-8");
    assert.ok(
      /export\s+function\s+calculateCandidateGrade\s*\(/.test(content),
      "export function calculateCandidateGrade 缺失"
    );
    assert.ok(
      /export\s+const\s+CANDIDATE_GRADE_THRESHOLDS/.test(content),
      "export const CANDIDATE_GRADE_THRESHOLDS 缺失"
    );
    // 阈值正确 (A=80, B=60, C=40, D=0)
    assert.ok(/A:\s*80/.test(content), "CANDIDATE_GRADE_THRESHOLDS.A = 80 缺失");
    assert.ok(/B:\s*60/.test(content), "CANDIDATE_GRADE_THRESHOLDS.B = 60 缺失");
    assert.ok(/C:\s*40/.test(content), "CANDIDATE_GRADE_THRESHOLDS.C = 40 缺失");
    assert.ok(/D:\s*0/.test(content), "CANDIDATE_GRADE_THRESHOLDS.D = 0 缺失");
  });
});

// ============== 7. 静态 - 0 emoji ==============

describe("[7] 静态 - 0 emoji (维护者 7/30 拍板)", () => {
  test("lib sourcing-agent.ts + sourcing-types.ts + candidate-grader.ts 0 emoji", () => {
    const files = [
      "src/lib/sourcing-agent.ts",
      "src/lib/sourcing-types.ts",
      "src/lib/candidate-grader.ts",
    ];
    // 0 emoji 正则 (维护者 7/30 拍板: 任何业务代码/文档/卡片推送都不能有 emoji)
    const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F1E6}-\u{1F1FF}\u{FE0F}]/u;
    for (const f of files) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      assert.ok(!emojiRe.test(content), `${f} 含 emoji`);
    }
  });
});

// ============== 8-11. jiti - 4 档分级阈值 ==============

describe("[8] jiti - calculateCandidateGrade(80) → A 档", () => {
  test("profileMatch = 80 临界值 → A 档 (含等号)", () => {
    const got = grader.calculateCandidateGrade(80);
    assert.equal(got.grade, "A", `期望 A, 实际 ${got.grade}`);
    assert.equal(got.score, 80, `score 应=80`);
    assert.ok(got.reason.length > 0, "reason 字段空");
    assert.ok(got.reason.includes("80"), "reason 应含分数 80");
  });
});

describe("[9] jiti - calculateCandidateGrade(60) → B 档", () => {
  test("profileMatch = 60 临界值 → B 档 (60-79 区间下界)", () => {
    const got = grader.calculateCandidateGrade(60);
    assert.equal(got.grade, "B", `期望 B, 实际 ${got.grade}`);
    assert.equal(got.score, 60);
    assert.ok(got.reason.includes("60"), "reason 应含分数 60");
  });
});

describe("[10] jiti - calculateCandidateGrade(40) → C 档", () => {
  test("profileMatch = 40 临界值 → C 档 (40-59 区间下界)", () => {
    const got = grader.calculateCandidateGrade(40);
    assert.equal(got.grade, "C", `期望 C, 实际 ${got.grade}`);
    assert.equal(got.score, 40);
    assert.ok(got.reason.includes("40"), "reason 应含分数 40");
  });
});

describe("[11] jiti - calculateCandidateGrade(20) → D 档", () => {
  test("profileMatch = 20 → D 档 (< 40)", () => {
    const got = grader.calculateCandidateGrade(20);
    assert.equal(got.grade, "D", `期望 D, 实际 ${got.grade}`);
    assert.equal(got.score, 20);
    assert.ok(got.reason.includes("20"), "reason 应含分数 20");
  });
});

// ============== 12-14. jiti - 失败降级 ==============

describe("[12] jiti - calculateCandidateGrade(null) → D 档 (失败降级)", () => {
  test("profileMatch = null → D 档 + reason 含 '无 5 维画像评分'", () => {
    const got = grader.calculateCandidateGrade(null);
    assert.equal(got.grade, "D", `期望 D, 实际 ${got.grade}`);
    assert.equal(got.score, 0);
    assert.ok(/无 5 维画像评分/.test(got.reason), "reason 应含 '无 5 维画像评分'");
  });
});

describe("[13] jiti - calculateCandidateGrade(undefined) → D 档 (失败降级)", () => {
  test("profileMatch = undefined → D 档", () => {
    const got = grader.calculateCandidateGrade(undefined);
    assert.equal(got.grade, "D", `期望 D, 实际 ${got.grade}`);
    assert.equal(got.score, 0);
  });
});

describe("[14] jiti - calculateCandidateGrade(NaN) → D 档 (失败降级)", () => {
  test("profileMatch = NaN → D 档 (typeof === 'number' 但 Number.isNaN 命中)", () => {
    const got = grader.calculateCandidateGrade(NaN);
    assert.equal(got.grade, "D", `期望 D, 实际 ${got.grade}`);
    assert.equal(got.score, 0);
  });
});

// ============== 15-17. jiti - 越界截断 ==============

describe("[15] jiti - calculateCandidateGrade(150) → 截断 100 → A 档", () => {
  test("profileMatch = 150 (> 100 越界) → 截到 100 → A 档", () => {
    const got = grader.calculateCandidateGrade(150);
    assert.equal(got.grade, "A", `期望 A, 实际 ${got.grade}`);
    assert.equal(got.score, 100, `score 应截到 100`);
  });
});

describe("[16] jiti - calculateCandidateGrade(-10) → 截断 0 → D 档", () => {
  test("profileMatch = -10 (< 0 越界) → 截到 0 → D 档", () => {
    const got = grader.calculateCandidateGrade(-10);
    assert.equal(got.grade, "D", `期望 D, 实际 ${got.grade}`);
    assert.equal(got.score, 0, `score 应截到 0`);
  });
});

describe("[17] jiti - calculateCandidateGrade(85.7) → round 86 → A 档", () => {
  test("profileMatch = 85.7 (小数) → 四舍五入 86 → A 档", () => {
    const got = grader.calculateCandidateGrade(85.7);
    assert.equal(got.grade, "A", `期望 A, 实际 ${got.grade}`);
    assert.equal(got.score, 86, `score 应四舍五入到 86`);
  });
});

// ============== 18. jiti - reason 字段非空 ==============

describe("[18] jiti - reason 字段非空 (4 档 + 失败降级都有 reason)", () => {
  test("4 档分级 (A/B/C/D) + 失败降级 reason 都非空字符串", () => {
    const cases = [
      { input: 85, expectGrade: "A" },
      { input: 65, expectGrade: "B" },
      { input: 45, expectGrade: "C" },
      { input: 25, expectGrade: "D" },
      { input: null, expectGrade: "D" },
    ];
    for (const c of cases) {
      const got = grader.calculateCandidateGrade(c.input);
      assert.equal(got.grade, c.expectGrade, `input=${c.input} 期望 ${c.expectGrade}, 实际 ${got.grade}`);
      assert.ok(typeof got.reason === "string" && got.reason.length > 0, `input=${c.input} reason 字段空`);
    }
  });
});

// ============== 19. jiti - CANDIDATE_GRADE_THRESHOLDS 常量 ==============

describe("[19] jiti - CANDIDATE_GRADE_THRESHOLDS 常量正确", () => {
  test("A=80, B=60, C=40, D=0", () => {
    const t = grader.CANDIDATE_GRADE_THRESHOLDS;
    assert.equal(t.A, 80, `A 应=80, 实际 ${t.A}`);
    assert.equal(t.B, 60, `B 应=60, 实际 ${t.B}`);
    assert.equal(t.C, 40, `C 应=40, 实际 ${t.C}`);
    assert.equal(t.D, 0, `D 应=0, 实际 ${t.D}`);
  });
});
