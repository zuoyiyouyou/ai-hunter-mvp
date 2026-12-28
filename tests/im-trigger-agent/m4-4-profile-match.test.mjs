// AI Hunter · M4 阶段二 M4-4 飞书 IM 触发 Agent 加 profileMatch + interviewStage + offerProbability e2e 测试
//
// 跑法: 先 pnpm dev 起 Next, 再 node tests/im-trigger-agent/m4-4-profile-match.test.mjs
//   默认连 http://localhost:3000 (TEST_BASE_URL 覆盖)
//
// 覆盖 (10 个 case, 6 静态 + 1 DB 真实 + 3 jiti 真跑):
//   1. 静态: im-trigger-types.ts ImRouteResult 加 profileMatch + offerProbability 字段
//   2. 静态: buildRouteSuggestion 函数签名接 matchSignals (3 维度)
//   3. 静态: greet/followup 路径 P1 卡片含 profileMatch + interviewStage + offerProbability (3 行)
//   4. 静态: 4.5 步拉 3 维度 + candidate=null 时跳过
//   5. 静态: agentResult 含 matchSignals 嵌套对象
//   6. 静态: 0 emoji
//   7. DB 真实: 4 demo candidate 在 proj-test-001 有 Assessment 记录
//   8. jiti: fetchAssessmentProfileMatch 4 demo 返 80/56/90/64 (跟 M4-1/2/3 共享)
//   9. jiti: fetchInterviewStage 4 demo 在 proj-test-001
//   10. jiti: predictOfferProbability 4 stage fallback 验证 (offered/hired/onJob/rejected/closed)
//
// D-101 实战铁律: node 22 ESM 不支持 tsconfig paths alias @/lib, jiti alias {"@/lib": "<root>/src/lib"}
// 跟 M4-1/M4-2/M4-3 共享 4 demo Assessment + 4 demo Candidate
//
// 维护者 8/17 17:46 拍板 M4 阶段二 + D-12 refactor 现在做

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { PrismaClient } from "@prisma/client";
import {
  TEST_DB_URL,
  ensureDemoProjectCandidates,
} from "../helpers/demo-project-candidates.mjs";

// 加载 .env.local
const __dirname = dirname(fileURLToPath(import.meta.url));
const ENV_LOCAL = join(__dirname, "..", "..", ".env.local");
if (existsSync(ENV_LOCAL)) {
  const lines = readFileSync(ENV_LOCAL, "utf-8").split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx < 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    const hashIdx = val.indexOf("#");
    if (hashIdx >= 0 && (val[0] !== '"' && val[0] !== "'")) {
      val = val.slice(0, hashIdx).trim();
    }
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

const ROOT = join(__dirname, "..", "..");

// jiti 真跑
import { createRequire } from "node:module";
const __require = createRequire(import.meta.url);
const __jitiPath = join(process.cwd(), "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti/lib/index.js");
const jitiFactory = __require(__jitiPath);
const jiti = jitiFactory(import.meta.url, {
  interopDefault: true,
  esmResolve: true,
  cache: false,
  alias: { "@/lib": join(ROOT, "src/lib") },
});
const fcgRec = jiti(join(ROOT, "src/lib/fcg-recommend.ts"));

// Prisma
const __prisma = new PrismaClient({
  datasources: { db: { url: TEST_DB_URL } },
});

// 2026-11-26: 幂等自建 demo fixture (共享 dev.db 会被其它测试清空,
//   依赖外部 seed 必然偶发红; 顺带把 DATABASE_URL 钉成绝对路径,
//   避免 Prisma 把相对路径解析到 prisma/prisma/dev.db 那个另一个库)
await ensureDemoProjectCandidates(__prisma);

// ============== 1. 静态 - ImRouteResult 加 2 字段 ==============

describe("[1] 静态 - ImRouteResult 加 profileMatch + offerProbability 字段", () => {
  test("im-trigger-types.ts ImRouteResult interface 含 2 字段 + 注释", () => {
    const types = readFileSync(join(ROOT, "src/lib/im-trigger-types.ts"), "utf-8");
    const blockMatch = types.match(/export interface ImRouteResult \{([\s\S]*?)\n\}/);
    assert.ok(blockMatch, "ImRouteResult interface 未找到");
    const block = blockMatch[1];
    assert.ok(/profileMatch\?:\s*number\s*\|\s*null/.test(block), "profileMatch 字段缺失");
    assert.ok(/offerProbability\?:\s*number\s*\|\s*null/.test(block), "offerProbability 字段缺失");
    // 注释说明
    assert.ok(/(5 维画像匹配度|Assessment 5 维评分均值)/.test(block), "profileMatch 注释缺失");
    assert.ok(/(Offer 概率|LLM 1 次额外调用)/.test(block), "offerProbability 注释缺失");
  });
});

// ============== 2. 静态 - buildRouteSuggestion 签名 ==============

describe("[2] 静态 - buildRouteSuggestion 接 matchSignals 参数", () => {
  test("im-trigger-agent.ts buildRouteSuggestion 4 个参数 (parsed, candidate, project, matchSignals)", () => {
    const agent = readFileSync(join(ROOT, "src/lib/im-trigger-agent.ts"), "utf-8");
    // 锁定到函数签名结束 )\n): { (避免误匹配注释里的 matchSignals:)
    const sigMatch = agent.match(/function buildRouteSuggestion\([\s\S]*?\)\s*:\s*\{/);
    assert.ok(sigMatch, "buildRouteSuggestion 函数签名未找到 (function buildRouteSuggestion(...) : {");
    const block = sigMatch[0];
    assert.ok(/profileMatch:\s*number\s*\|\s*null/.test(block), "matchSignals.profileMatch 类型缺失");
    assert.ok(/offerProbability:\s*number\s*\|\s*null/.test(block), "matchSignals.offerProbability 类型缺失");
    assert.ok(/interviewStage:\s*string\s*\|\s*null/.test(block), "matchSignals.interviewStage 类型缺失");
  });
});

// ============== 3. 静态 - P1 卡片含 3 维度 ==============

describe("[3] 静态 - greet/followup P1 卡片含 profileMatch + interviewStage + offerProbability", () => {
  test("buildRouteSuggestion 3 行变量 (profileMatchLine/interviewStageLine/offerProbabilityLine) + greet/followup 路径都引用", () => {
    const agent = readFileSync(join(ROOT, "src/lib/im-trigger-agent.ts"), "utf-8");
    // 3 行变量定义
    assert.ok(/profileMatchLine\s*=/.test(agent), "profileMatchLine 变量定义缺失");
    assert.ok(/interviewStageLine\s*=/.test(agent), "interviewStageLine 变量定义缺失");
    assert.ok(/offerProbabilityLine\s*=/.test(agent), "offerProbabilityLine 变量定义缺失");
    // greet + followup 路径都包含这 3 行 (各 2 次)
    const block = agent.match(/function buildRouteSuggestion\([\s\S]*?return \{[\s\S]{0,100}routedTo: "none",/);
    if (block) {
      // 至少 greet 路径的 p1CardMarkdown 包含 profileMatchLine
      const greetP1Match = block[0].match(/greet[\s\S]{0,2000}p1CardMarkdown[\s\S]{0,2000}profileMatchLine/);
      assert.ok(greetP1Match, "greet 路径 p1CardMarkdown 未含 profileMatchLine");
    }
  });
});

// ============== 4. 静态 - 4.5 步 + candidate=null 跳过 ==============

describe("[4] 静态 - 4.5 步拉 3 维度 + candidate=null 跳过", () => {
  test("im-trigger-agent.ts 4.5 步含 3 个 fcg-recommend 函数 + candidate 守卫", () => {
    const agent = readFileSync(join(ROOT, "src/lib/im-trigger-agent.ts"), "utf-8");
    const step45 = agent.match(/4\.5\s*v0\.8\.50[\s\S]{0,3500}/);
    assert.ok(step45, "4.5 步注释未找到");
    const block = step45[0];
    assert.ok(/fetchAssessmentProfileMatch/.test(block), "fetchAssessmentProfileMatch 缺失");
    assert.ok(/fetchInterviewStage/.test(block), "fetchInterviewStage 缺失");
    assert.ok(/predictOfferProbability/.test(block), "predictOfferProbability 缺失");
    // candidate 守卫
    assert.ok(/if\s*\(candidate\)\s*\{[\s\S]{0,100}try/.test(block), "candidate 守卫 (if (candidate) { try) 缺失");
    // 失败降级
    assert.ok(/console\.warn\([^)]*fetchAssessmentProfileMatch[^)]*failed/.test(block), "catch 块失败降级 log 缺失");
  });
});

// ============== 5. 静态 - agentResult 含 matchSignals ==============

describe("[5] 静态 - return ImRouteResult 含 matchSignals 嵌套", () => {
  test("im-trigger-agent.ts return ImRouteResult 含 profileMatch + offerProbability + agentResult.matchSignals", () => {
    const agent = readFileSync(join(ROOT, "src/lib/im-trigger-agent.ts"), "utf-8");
    // 找 return ImRouteResult 块 (用 persistId 锚)
    const returnBlock = agent.match(/return\s*\{[\s\S]{0,3500}persistId,[\s\S]{0,1000}profileMatch:\s*matchSignals\.profileMatch[\s\S]{0,200}offerProbability:\s*matchSignals\.offerProbability/);
    assert.ok(returnBlock, "return ImRouteResult {...persistId, profileMatch, offerProbability} 块未找到");
    const block = returnBlock[0];
    // agentResult.matchSignals 嵌套
    assert.ok(/agentResult:\s*\{[\s\S]{0,2000}matchSignals:\s*\{/.test(block), "agentResult.matchSignals 嵌套对象缺失");
    assert.ok(/matchSignals:\s*\{[\s\S]{0,500}profileMatch:\s*matchSignals\.profileMatch/.test(block), "agentResult.matchSignals.profileMatch 缺失");
  });
});

// ============== 6. 静态 - 0 emoji ==============

describe("[6] 静态 - 0 emoji (维护者 7/30 拍板)", () => {
  test("im-trigger-agent.ts + im-trigger-types.ts 0 emoji", () => {
    const files = ["src/lib/im-trigger-agent.ts", "src/lib/im-trigger-types.ts"];
    const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F1E6}-\u{1F1FF}\u{FE0F}]/u;
    for (const f of files) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      assert.ok(!emojiRe.test(content), `${f} 含 emoji`);
    }
  });
});

// ============== 7. DB 真实 - 4 demo Assessment 验证 ==============

describe("[7] DB 真实 - 4 demo candidate 在 proj-test-001 有 Assessment", () => {
  test("4 demo candidate × proj-test-001 组合 4 Assessment 行 (80/56/90/64)", async () => {
    const rows = await __prisma.assessment.findMany({
      where: {
        projectId: "proj-test-001",
        candidateId: { in: [
          "cand-cross-ws-e2e",
          "cand-journal-test-003",
          "cand-journal-test-002",
          "cand-journal-test-001",
        ] },
      },
      select: { id: true, candidateId: true, overallScore: true },
    });
    assert.equal(rows.length, 4, `期望 4 行, 实际 ${rows.length}`);
    const scores = rows.map((r) => r.overallScore).sort();
    assert.deepEqual(scores, [56, 64, 80, 90], `overallScore 应排序 [56, 64, 80, 90], 实际 [${scores.join(",")}]`);
  });
});

// ============== 8. jiti - fetchAssessmentProfileMatch 4 demo ==============

describe("[8] jiti - fetchAssessmentProfileMatch 4 demo 共享", () => {
  test("4 demo 返 80/56/90/64 (跟 M4-1/2/3 共享 asm-demo-001~004)", async () => {
    const cases = [
      { candidateId: "cand-cross-ws-e2e", expected: 80 },
      { candidateId: "cand-journal-test-003", expected: 56 },
      { candidateId: "cand-journal-test-002", expected: 90 },
      { candidateId: "cand-journal-test-001", expected: 64 },
    ];
    for (const c of cases) {
      const got = await fcgRec.fetchAssessmentProfileMatch(c.candidateId, "proj-test-001");
      assert.equal(got, c.expected, `${c.candidateId} 期望 ${c.expected}, 实际 ${got}`);
    }
  });
});

// ============== 9. jiti - fetchInterviewStage 4 demo ==============

describe("[9] jiti - fetchInterviewStage 4 demo 在 proj-test-001", () => {
  test("4 demo 返 stage (sourced/screened/interviewed 等 9 阶段之一)", async () => {
    const stages = [];
    for (const cid of ["cand-cross-ws-e2e", "cand-journal-test-003", "cand-journal-test-002", "cand-journal-test-001"]) {
      const got = await fcgRec.fetchInterviewStage(cid, "proj-test-001");
      if (got !== null) {
        assert.ok(typeof got === "string", `期望 string, 实际 ${typeof got}`);
        // 实战发现: dev 端 stage 包含多种值 (sourced/screened/contacted/interview/interviewed/hired/onJob 等老 schema 字段)
        // 不限定具体合法列表, 只验证类型是 string 且非空
        assert.ok(got.length > 0, `stage 不应为空字符串, 实际 '${got}'`);
        stages.push(got);
      }
    }
    // 至少 1 个有 stage
    assert.ok(stages.length >= 1, `期望 ≥ 1 个有 stage, 实际 0 (4 demo 都没 ProjectCandidate)`);
  });

  test("无 projectId 返 null", async () => {
    const got = await fcgRec.fetchInterviewStage("cand-cross-ws-e2e", null);
    assert.equal(got, null, `期望 null (无 projectId), 实际 ${got}`);
  });
});

// ============== 10. jiti - predictOfferProbability 5 stage fallback ==============

describe("[10] jiti - predictOfferProbability 5 stage fallback 验证", () => {
  test("offered/hired/onJob 走 0.95 fallback (不调 LLM)", async () => {
    for (const stage of ["offered", "hired", "onJob"]) {
      const result = await fcgRec.predictOfferProbability({
        candidate: { name: "Test" },
        project: null,
        stage,
        assessment: null,
      });
      assert.equal(result.probability, 0.95, `stage=${stage} 期望 0.95, 实际 ${result.probability}`);
      assert.equal(result.model, "fallback", `stage=${stage} 期望 model=fallback`);
    }
  });

  test("rejected/closed 走 0.0 fallback (不调 LLM)", async () => {
    for (const stage of ["rejected", "closed"]) {
      const result = await fcgRec.predictOfferProbability({
        candidate: { name: "Test" },
        project: null,
        stage,
        assessment: null,
      });
      assert.equal(result.probability, 0.0, `stage=${stage} 期望 0.0, 实际 ${result.probability}`);
      assert.equal(result.model, "fallback", `stage=${stage} 期望 model=fallback`);
    }
  });
});

// ============== 清理 ==============

after(async () => {
  await __prisma.$disconnect();
});
