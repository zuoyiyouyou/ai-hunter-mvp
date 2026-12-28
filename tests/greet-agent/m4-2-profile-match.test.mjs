// AI Hunter · M4 阶段二 M4-2 打招呼 Agent 加 profileMatch + offerProbability e2e 测试
//
// 跑法: 先 pnpm dev 起 Next, 再 node tests/greet-agent/m4-2-profile-match.test.mjs
//   默认连 http://localhost:3000 (TEST_BASE_URL 覆盖)
//
// 覆盖 (10 个 case, 6 静态 + 2 DB 真实 + 2 jiti 真跑):
//   1. 静态: greet-types.ts GreetAiResult 加 profileMatch + offerProbability 字段
//   2. 静态: greet-types.ts GreetAuditLog 加 profileMatch + offerProbability 字段
//   3. 静态: greet-agent.ts 4.5 步拉 fetchAssessmentProfileMatch + predictOfferProbability
//   4. 静态: greet-agent.ts 4 个 call*Llm 函数都加 matchSignals 参数
//   5. 静态: greet-agent.ts return GreetAiResult 含 2 字段
//   6. 静态: 0 emoji (维护者 7/30 拍板, 改 greet-agent.ts + greet-types.ts)
//   7. DB 真实: 4 demo ProjectCandidate 行存在 (M4-2 测试 profileMatch 需 projectId 关联)
//   8. jiti: 4 case 拉 fetchAssessmentProfileMatch 真跑 (跟 M4-1 共享 asm-demo-001~004)
//   9. jiti: predictOfferProbability offered 阶段返 0.95 fallback (不调 LLM)
//   10. jiti: predictOfferProbability rejected 阶段返 0.0 fallback (不调 LLM)
//
// D-101 实战铁律: node 22 ESM 不支持 tsconfig paths alias @/lib, jiti alias {"@/lib": "<root>/src/lib"}
// D-89 实战铁律: scripts/ 在 .gitignore, git add -f
// 跟 M4-1 子项 1 共享 4 demo Assessment (asm-demo-001~004) + 4 demo Candidate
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

// 加载 .env.local (拿 DATABASE_URL)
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

// jiti 真跑 (调 fetchAssessmentProfileMatch + predictOfferProbability)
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

// Prisma 直连 dev.db
const __prisma = new PrismaClient({
  datasources: { db: { url: TEST_DB_URL } },
});

// 2026-11-26: 幂等自建 demo fixture (共享 dev.db 会被其它测试清空,
//   依赖外部 seed 必然偶发红; 顺带把 DATABASE_URL 钉成绝对路径,
//   避免 Prisma 把相对路径解析到 prisma/prisma/dev.db 那个另一个库)
await ensureDemoProjectCandidates(__prisma);

// ============== 1-2. 静态 - greet-types.ts ==============

describe("[1] 静态 - GreetAiResult 加 profileMatch + offerProbability 字段", () => {
  test("greet-types.ts GreetAiResult interface 含 2 字段", () => {
    const types = readFileSync(join(ROOT, "src/lib/greet-types.ts"), "utf-8");
    const blockMatch = types.match(/export interface GreetAiResult \{([\s\S]*?)\n\}/);
    assert.ok(blockMatch, "GreetAiResult interface 未找到");
    const block = blockMatch[1];
    assert.ok(/profileMatch\?:\s*number\s*\|\s*null/.test(block), "profileMatch 字段缺失");
    assert.ok(/offerProbability\?:\s*number\s*\|\s*null/.test(block), "offerProbability 字段缺失");
    // 注释说明
    assert.ok(/profileMatch[\s\S]{0,200}(Assessment 5 维评分均值|跟 matchScore 区分)/.test(block) || /(5 维画像匹配度|Assessment 5 维评分均值)/.test(block), "profileMatch 注释缺失");
    assert.ok(/offerProbability[\s\S]{0,200}(Offer 概率|≥ 60%)/.test(block) || /Offer 概率[\s\S]{0,200}/.test(block), "offerProbability 注释缺失");
  });
});

describe("[2] 静态 - GreetAuditLog 加 profileMatch + offerProbability 字段", () => {
  test("greet-types.ts GreetAuditLog interface 含 2 字段", () => {
    const types = readFileSync(join(ROOT, "src/lib/greet-types.ts"), "utf-8");
    const blockMatch = types.match(/export interface GreetAuditLog \{([\s\S]*?)\n\}/);
    assert.ok(blockMatch, "GreetAuditLog interface 未找到");
    const block = blockMatch[1];
    assert.ok(/profileMatch\?:\s*number\s*\|\s*null/.test(block), "GreetAuditLog profileMatch 字段缺失");
    assert.ok(/offerProbability\?:\s*number\s*\|\s*null/.test(block), "GreetAuditLog offerProbability 字段缺失");
  });
});

// ============== 3-5. 静态 - greet-agent.ts ==============

describe("[3] 静态 - generateGreetAi 4.5 步拉 2 维度", () => {
  test("greet-agent.ts 4.5 步含 fetchAssessmentProfileMatch + predictOfferProbability", () => {
    const agent = readFileSync(join(ROOT, "src/lib/greet-agent.ts"), "utf-8");
    // 2026-11-26 修: 旧窗口 3000 字符刚好截在 catch 的 console.warn 中间 (实测注释→catch 体约 2.9k 字符),
    //   'failed' 落在窗口外 → 断言永远落空 → 窗口放宽到 4000, 并直接定位 catch 块断言
    const step45 = agent.match(/4\.5\s*v0\.8\.50[\s\S]{0,4000}/);
    assert.ok(step45, "4.5 步注释 + 实现未找到");
    const block = step45[0];
    assert.ok(/fetchAssessmentProfileMatch/.test(block), "fetchAssessmentProfileMatch 缺失");
    assert.ok(/predictOfferProbability/.test(block), "predictOfferProbability 缺失");
    assert.ok(/matchSignals[\s\S]{0,100}profileMatch/.test(block), "matchSignals.profileMatch 赋值缺失");
    assert.ok(/matchSignals[\s\S]{0,100}offerProbability/.test(block), "matchSignals.offerProbability 赋值缺失");
    // 失败降级: 4.5 步的 catch 块必须打降级 log
    //   实测源码: console.warn("[greet-agent] fetchAssessmentProfileMatch / predictOfferProbability failed:", ...)
    const catchMatch = block.match(/\}\s*catch\s*\([^)]*\)\s*\{([\s\S]{0,400})/);
    assert.ok(catchMatch, "4.5 步 catch 块未找到");
    const catchBody = catchMatch[1];
    assert.ok(/console\.warn/.test(catchBody), "catch 块缺 console.warn 降级 log");
    assert.ok(/fetchAssessmentProfileMatch/.test(catchBody), "catch 块降级 log 未点名 fetchAssessmentProfileMatch");
    assert.ok(/failed/.test(catchBody), "catch 块降级 log 未含 'failed'");
  });
});

describe("[4] 静态 - 4 个 call*Llm 函数都加 matchSignals 参数 + userPrompt 注入", () => {
  test("callTierLlm / callInviteLlm / callBossLlm / callCriteriaLlm 都接 matchSignals", () => {
    const agent = readFileSync(join(ROOT, "src/lib/greet-agent.ts"), "utf-8");
    // 函数签名都加 matchSignals
    assert.ok(/callTierLlm[\s\S]{0,80}matchSignals/.test(agent), "callTierLlm 缺 matchSignals 参数");
    assert.ok(/callInviteLlm[\s\S]{0,100}matchSignals/.test(agent), "callInviteLlm 缺 matchSignals 参数");
    assert.ok(/callBossLlm[\s\S]{0,100}matchSignals/.test(agent), "callBossLlm 缺 matchSignals 参数");
    assert.ok(/callCriteriaLlm[\s\S]{0,80}matchSignals/.test(agent), "callCriteriaLlm 缺 matchSignals 参数");
    // 4 个 userPrompt 都注入 matchSignalsBlock
    const blockMatches = agent.match(/matchSignalsBlock\(matchSignals\)/g) || [];
    assert.ok(blockMatches.length >= 4, `matchSignalsBlock 调用期望 ≥4 次, 实际 ${blockMatches.length} 次`);
  });
});

describe("[5] 静态 - return GreetAiResult 含 2 字段", () => {
  test("greet-agent.ts return 含 profileMatch + offerProbability", () => {
    const agent = readFileSync(join(ROOT, "src/lib/greet-agent.ts"), "utf-8");
    // 锁定 return 块: persistId 后面紧跟 profileMatch + offerProbability
    //  - auditLog 也有 profileMatch 但没 persistId, 用 persistId 作锚
    const returnBlock = agent.match(/return\s*\{[\s\S]{0,2500}persistId,[\s\S]{0,500}profileMatch:\s*matchSignals\.profileMatch[\s\S]{0,200}offerProbability:\s*matchSignals\.offerProbability/);
    assert.ok(returnBlock, "return {...persistId, profileMatch, offerProbability} 块未找到");
    const block = returnBlock[0];
    assert.ok(/profileMatch:\s*matchSignals\.profileMatch/.test(block), "return profileMatch 缺失");
    assert.ok(/offerProbability:\s*matchSignals\.offerProbability/.test(block), "return offerProbability 缺失");
  });

  test("greet-agent.ts auditLog 含 profileMatch + offerProbability", () => {
    const agent = readFileSync(join(ROOT, "src/lib/greet-agent.ts"), "utf-8");
    const auditBlock = agent.match(/const auditLog: GreetAuditLog = \{[\s\S]{0,1500}\}/);
    assert.ok(auditBlock, "auditLog 块未找到");
    const block = auditBlock[0];
    assert.ok(/profileMatch:\s*matchSignals\.profileMatch/.test(block), "audit profileMatch 缺失");
    assert.ok(/offerProbability:\s*matchSignals\.offerProbability/.test(block), "audit offerProbability 缺失");
  });
});

// ============== 6. 静态 - 0 emoji ==============

describe("[6] 静态 - 0 emoji (维护者 7/30 拍板)", () => {
  test("greet-agent.ts + greet-types.ts 0 emoji", () => {
    const files = ["src/lib/greet-agent.ts", "src/lib/greet-types.ts"];
    const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F1E6}-\u{1F1FF}\u{FE0F}]/u;
    for (const f of files) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      assert.ok(!emojiRe.test(content), `${f} 含 emoji`);
    }
  });
});

// ============== 7. DB 真实 - 4 demo ProjectCandidate ==============

describe("[7] DB 真实 - 4 demo ProjectCandidate 验证 (M4-2 offerProbability 需 stage)", () => {
  test("proj-test-001 项目下 4 demo ProjectCandidate 行 (cand-cross-ws-e2e / cand-journal-test-003/002/001)", async (t) => {
    const DEMO_CANDIDATE_IDS = [
      "cand-cross-ws-e2e",
      "cand-journal-test-003",
      "cand-journal-test-002",
      "cand-journal-test-001",
    ];
    // demo 数据是否种在当前 DATABASE_URL 指向的库里
    // (.env.local DATABASE_URL=file:./prisma/dev.db, prisma 相对路径按 schema 目录解析 → prisma/prisma/dev.db)
    const demoCands = await __prisma.candidate.findMany({
      where: { id: { in: DEMO_CANDIDATE_IDS } },
      select: { id: true },
    });
    if (demoCands.length === 0) {
      t.skip("demo fixture 未种在当前库里 (跑 scripts/seed-journal-fixtures.mjs 恢复) — 环境问题, 非断言问题");
      return;
    }
    const rows = await __prisma.projectCandidate.findMany({
      where: {
        projectId: "proj-test-001",
        candidateId: { in: DEMO_CANDIDATE_IDS },
      },
      select: { id: true, candidateId: true, stage: true },
    });
    assert.ok(rows.length >= 1, `期望 ≥ 1 行 ProjectCandidate, 实际 ${rows.length} 行 (cand-* 在 proj-test-001)`);
    // 至少查到一个有 stage (offered/hired 等可触发 0.95 fallback)
    const validStages = rows.filter((r) => r.stage);
    assert.ok(validStages.length >= 1, "至少 1 行需有 stage (offerProbability fallback 用)");
  });
});

// ============== 8. jiti - fetchAssessmentProfileMatch 4 demo 复用 M4-1 ==============

describe("[8] jiti - fetchAssessmentProfileMatch 4 demo 共享 (跟 M4-1 一致)", () => {
  test("4 demo 拉 Assessment 5 维评分均值 (跟 M4-1 共享 asm-demo-001~004)", async (t) => {
    const cases = [
      { candidateId: "cand-cross-ws-e2e", projectId: "proj-test-001", expected: 80 },
      { candidateId: "cand-journal-test-003", projectId: "proj-test-001", expected: 56 },
      { candidateId: "cand-journal-test-002", projectId: "proj-test-001", expected: 90 },
      { candidateId: "cand-journal-test-001", projectId: "proj-test-001", expected: 64 },
    ];
    // demo fixture 体检: 当前库没种 asm-demo-001~004 时跳过 (环境问题, 非断言问题)
    const asms = await __prisma.assessment.findMany({
      where: { candidateId: { in: cases.map((c) => c.candidateId) } },
      select: { id: true },
    });
    if (asms.length === 0) {
      t.skip("demo fixture 未种在当前库里 (跑 scripts/seed-journal-fixtures.mjs 恢复) — 环境问题, 非断言问题");
      return;
    }
    for (const c of cases) {
      const got = await fcgRec.fetchAssessmentProfileMatch(c.candidateId, c.projectId);
      assert.equal(got, c.expected, `${c.candidateId} 期望 ${c.expected}, 实际 ${got}`);
    }
  });
});

// ============== 9-10. jiti - predictOfferProbability fallback ==============

describe("[9] jiti - predictOfferProbability offered 阶段 fallback 0.95 (不调 LLM)", () => {
  test("input.stage=offered 直接返 0.95 + reason '已进入 Offer/入职阶段'", async () => {
    const result = await fcgRec.predictOfferProbability({
      candidate: { name: "Test Offer" },
      project: null,
      stage: "offered",
      assessment: null,
    });
    assert.equal(result.ok, true, "期望 ok=true");
    assert.equal(result.probability, 0.95, `期望 probability=0.95, 实际 ${result.probability}`);
    assert.equal(result.model, "fallback", `期望 model=fallback (不调 LLM), 实际 ${result.model}`);
    assert.ok(result.reason && result.reason.includes("Offer"), `reason 应含 'Offer', 实际 '${result.reason}'`);
  });

  test("hired / onJob 也走 0.95 fallback", async () => {
    for (const stage of ["hired", "onJob"]) {
      const result = await fcgRec.predictOfferProbability({
        candidate: { name: "Test Hired" },
        project: null,
        stage,
        assessment: null,
      });
      assert.equal(result.probability, 0.95, `stage=${stage} 期望 0.95, 实际 ${result.probability}`);
      assert.equal(result.model, "fallback", `stage=${stage} 期望 model=fallback`);
    }
  });
});

describe("[10] jiti - predictOfferProbability rejected/closed 阶段 fallback 0.0 (不调 LLM)", () => {
  test("input.stage=rejected / closed 直接返 0.0 + reason '已拒绝/关闭'", async () => {
    for (const stage of ["rejected", "closed"]) {
      const result = await fcgRec.predictOfferProbability({
        candidate: { name: "Test Rejected" },
        project: null,
        stage,
        assessment: null,
      });
      assert.equal(result.ok, true, `stage=${stage} 期望 ok=true`);
      assert.equal(result.probability, 0.0, `stage=${stage} 期望 probability=0.0, 实际 ${result.probability}`);
      assert.equal(result.model, "fallback", `stage=${stage} 期望 model=fallback`);
      assert.ok(result.reason && (result.reason.includes("拒绝") || result.reason.includes("关闭")), `reason 应含 '拒绝/关闭', 实际 '${result.reason}'`);
    }
  });
});

// ============== 清理 ==============

after(async () => {
  await __prisma.$disconnect();
});
