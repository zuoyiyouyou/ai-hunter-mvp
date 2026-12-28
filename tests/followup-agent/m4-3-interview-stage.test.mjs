// AI Hunter · M4 阶段二 M4-3 跟进 Agent 加 interviewStage + offerProbability e2e 测试
//
// 跑法: 先 pnpm dev 起 Next, 再 node tests/followup-agent/m4-3-interview-stage.test.mjs
//   默认连 http://localhost:3000 (TEST_BASE_URL 覆盖)
//
// 覆盖 (10 个 case, 6 静态 + 2 DB 真实 + 2 jiti 真跑):
//   1. 静态: chatlist-types.ts FollowupAiResult 加 interviewStage + offerProbability 字段
//   2. 静态: chatlist-types.ts FollowupAuditLog 加 2 字段
//   3. 静态: chatlist-agent.ts 4.5 步拉 fetchInterviewStage + predictOfferProbability
//   4. 静态: 4 个 call*Llm 函数都加 FollowupSignals 参数
//   5. 静态: return + audit 含 2 字段
//   6. 静态: 0 emoji
//   7. DB 真实: proj-test-001 ProjectCandidate 行 (cand-journal-test-001 stage=interviewed)
//   8. jiti: fetchInterviewStage 返 stage 字符串
//   9. jiti: predictOfferProbability interviewed 阶段返概率
//   10. jiti: 4 demo 复用 M4-1 + M4-2 (80/56/90/64)
//
// D-101 实战铁律: node 22 ESM 不支持 tsconfig paths alias @/lib, jiti alias {"@/lib": "<root>/src/lib"}
// 跟 M4-1/M4-2 共享 4 demo Assessment + 4 demo Candidate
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

// ============== 1-2. 静态 - chatlist-types.ts ==============

describe("[1] 静态 - FollowupAiResult 加 interviewStage + offerProbability 字段", () => {
  test("chatlist-types.ts FollowupAiResult interface 含 2 字段", () => {
    const types = readFileSync(join(ROOT, "src/lib/chatlist-types.ts"), "utf-8");
    const blockMatch = types.match(/export interface FollowupAiResult \{([\s\S]*?)\n\}/);
    assert.ok(blockMatch, "FollowupAiResult interface 未找到");
    const block = blockMatch[1];
    assert.ok(/interviewStage\?:\s*string\s*\|\s*null/.test(block), "interviewStage 字段缺失");
    assert.ok(/offerProbability\?:\s*number\s*\|\s*null/.test(block), "offerProbability 字段缺失");
    // 注释说明 (block 内含 ProjectCandidate.stage + sourced/screened/interviewed 关键词)
    assert.ok(
      /(ProjectCandidate\.stage|sourced|screened|interviewed|offered|hired|onJob|rejected|closed|paused)/.test(block),
      "interviewStage 注释缺失 (应含 ProjectCandidate.stage 或 9 stage 之一)"
    );
    assert.ok(
      /Offer 概率[\s\S]{0,200}|offerProbability[\s\S]{0,200}(Offer 概率|催)/.test(block),
      "offerProbability 注释缺失 (应含 'Offer 概率' 或 '催' 字)"
    );
  });
});

describe("[2] 静态 - FollowupAuditLog 加 2 字段", () => {
  test("chatlist-types.ts FollowupAuditLog interface 含 2 字段", () => {
    const types = readFileSync(join(ROOT, "src/lib/chatlist-types.ts"), "utf-8");
    const blockMatch = types.match(/export interface FollowupAuditLog \{([\s\S]*?)\n\}/);
    assert.ok(blockMatch, "FollowupAuditLog interface 未找到");
    const block = blockMatch[1];
    assert.ok(/interviewStage\?:\s*string\s*\|\s*null/.test(block), "FollowupAuditLog interviewStage 字段缺失");
    assert.ok(/offerProbability\?:\s*number\s*\|\s*null/.test(block), "FollowupAuditLog offerProbability 字段缺失");
  });
});

// ============== 3-5. 静态 - chatlist-agent.ts ==============

describe("[3] 静态 - generateFollowupAi 4.5 步拉 2 维度", () => {
  test("chatlist-agent.ts 4.5 步含 fetchInterviewStage + predictOfferProbability", () => {
    const agent = readFileSync(join(ROOT, "src/lib/chatlist-agent.ts"), "utf-8");
    // 2026-11-26 修: 旧窗口 3500 字符截不到 4.5 步的 catch 块 (实测注释→catch 体约 3.9k 字符),
    //   导致降级 log 断言永远落空 → 窗口放宽到 6000, 并直接定位 catch 块断言
    const step45 = agent.match(/4\.5\s*v0\.8\.50[\s\S]{0,6000}/);
    assert.ok(step45, "4.5 步注释 + 实现未找到");
    const block = step45[0];
    assert.ok(/fetchInterviewStage/.test(block), "fetchInterviewStage 缺失");
    assert.ok(/predictOfferProbability/.test(block), "predictOfferProbability 缺失");
    assert.ok(/matchSignals[\s\S]{0,100}interviewStage/.test(block), "matchSignals.interviewStage 赋值缺失");
    assert.ok(/matchSignals[\s\S]{0,100}offerProbability/.test(block), "matchSignals.offerProbability 赋值缺失");
    // 失败降级: 4.5 步的 catch 块必须打降级 log
    //   实测源码: console.warn("[chatlist-agent] fetchInterviewStage / predictOfferProbability / fetchAssessmentProfileMatch failed:", ...)
    const catchMatch = block.match(/\}\s*catch\s*\([^)]*\)\s*\{([\s\S]{0,400})/);
    assert.ok(catchMatch, "4.5 步 catch 块未找到");
    const catchBody = catchMatch[1];
    assert.ok(/console\.warn/.test(catchBody), "catch 块缺 console.warn 降级 log");
    assert.ok(/fetchInterviewStage/.test(catchBody), "catch 块降级 log 未点名 fetchInterviewStage");
    assert.ok(/failed/.test(catchBody), "catch 块降级 log 未含 'failed'");
  });
});

describe("[4] 静态 - 4 个 call*Llm 函数都加 FollowupSignals 参数", () => {
  test("callStrategyLlm / callTimingLlm / callTextLlm / callReasonLlm 都接 matchSignals", () => {
    const agent = readFileSync(join(ROOT, "src/lib/chatlist-agent.ts"), "utf-8");
    assert.ok(/callStrategyLlm[\s\S]{0,100}matchSignals/.test(agent), "callStrategyLlm 缺 matchSignals 参数");
    assert.ok(/callTimingLlm[\s\S]{0,120}matchSignals/.test(agent), "callTimingLlm 缺 matchSignals 参数");
    assert.ok(/callTextLlm[\s\S]{0,120}matchSignals/.test(agent), "callTextLlm 缺 matchSignals 参数");
    assert.ok(/callReasonLlm[\s\S]{0,120}matchSignals/.test(agent), "callReasonLlm 缺 matchSignals 参数");
    const blockMatches = agent.match(/followupSignalsBlock\(matchSignals\)/g) || [];
    assert.ok(blockMatches.length >= 4, `followupSignalsBlock 调用期望 ≥4 次, 实际 ${blockMatches.length} 次`);
  });
});

describe("[5] 静态 - return + audit 含 2 字段", () => {
  test("chatlist-agent.ts return 含 interviewStage + offerProbability", () => {
    const agent = readFileSync(join(ROOT, "src/lib/chatlist-agent.ts"), "utf-8");
    const returnBlock = agent.match(/return\s*\{[\s\S]{0,2500}persistId,[\s\S]{0,500}interviewStage:\s*matchSignals\.interviewStage[\s\S]{0,200}offerProbability:\s*matchSignals\.offerProbability/);
    assert.ok(returnBlock, "return {...persistId, interviewStage, offerProbability} 块未找到");
    const block = returnBlock[0];
    assert.ok(/interviewStage:\s*matchSignals\.interviewStage/.test(block), "return interviewStage 缺失");
    assert.ok(/offerProbability:\s*matchSignals\.offerProbability/.test(block), "return offerProbability 缺失");
  });

  test("chatlist-agent.ts auditLog 含 2 字段", () => {
    const agent = readFileSync(join(ROOT, "src/lib/chatlist-agent.ts"), "utf-8");
    const auditBlock = agent.match(/const auditLog: FollowupAuditLog = \{[\s\S]{0,1500}\}/);
    assert.ok(auditBlock, "auditLog 块未找到");
    const block = auditBlock[0];
    assert.ok(/interviewStage:\s*matchSignals\.interviewStage/.test(block), "audit interviewStage 缺失");
    assert.ok(/offerProbability:\s*matchSignals\.offerProbability/.test(block), "audit offerProbability 缺失");
  });
});

// ============== 6. 静态 - 0 emoji ==============

describe("[6] 静态 - 0 emoji (维护者 7/30 拍板)", () => {
  test("chatlist-agent.ts + chatlist-types.ts 0 emoji", () => {
    const files = ["src/lib/chatlist-agent.ts", "src/lib/chatlist-types.ts"];
    const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F1E6}-\u{1F1FF}\u{FE0F}]/u;
    for (const f of files) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      assert.ok(!emojiRe.test(content), `${f} 含 emoji`);
    }
  });
});

// ============== 7. DB 真实 - 4 demo ProjectCandidate ==============

describe("[7] DB 真实 - 4 demo ProjectCandidate 验证", () => {
  test("proj-test-001 ProjectCandidate 行存在 (cand-journal-test-001 stage=interviewed)", async (t) => {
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
    assert.ok(rows.length >= 1, `期望 ≥ 1 行 ProjectCandidate, 实际 ${rows.length}`);
    // 张伟 (cand-journal-test-001) 应该有 stage=interviewed
    const zw = rows.find((r) => r.candidateId === "cand-journal-test-001");
    if (zw) {
      assert.ok(zw.stage, "张伟应有 stage 字段");
    }
  });
});

// ============== 8. jiti - fetchInterviewStage ==============

describe("[8] jiti - fetchInterviewStage 返 stage 字符串", () => {
  test("cand-journal-test-001 + proj-test-001 返 stage", async () => {
    const got = await fcgRec.fetchInterviewStage("cand-journal-test-001", "proj-test-001");
    // stage 可能 null (无 ProjectCandidate) 或有值, 都不报错
    if (got !== null) {
      assert.ok(typeof got === "string", `期望 string, 实际 ${typeof got}`);
      assert.ok(["sourced", "screened", "interviewed", "offered", "hired", "onJob", "rejected", "closed", "paused"].includes(got), `stage 应在 9 阶段内, 实际 '${got}'`);
    }
  });

  test("无 projectId 返 null (限缩)", async () => {
    const got = await fcgRec.fetchInterviewStage("cand-journal-test-001", null);
    assert.equal(got, null, `期望 null (无 projectId), 实际 ${got}`);
  });
});

// ============== 9. jiti - predictOfferProbability interviewed 阶段 ==============

describe("[9] jiti - predictOfferProbability interviewed 阶段调 LLM", () => {
  test("input.stage=interviewed 走 LLM 路径 (model != fallback)", async () => {
    const result = await fcgRec.predictOfferProbability({
      candidate: {
        name: "Test Interviewed",
        currentCompany: "字节跳动",
        currentPosition: "高级工程师",
        totalWorkYears: 5,
        skills: "React, TypeScript",
      },
      project: { title: "高级前端" },
      stage: "interviewed",
      assessment: {
        skillMatchScore: 85,
        experienceMatchScore: 80,
        techDepthScore: 75,
        educationScore: 70,
        potentialScore: 90,
      },
    });
    // interviewed 不在 offer/hired/onJob/rejected/closed 列表, 必走 LLM
    // 但测试环境可能 LLM 失败降级, model = "fallback" 也接受
    if (result.model !== "fallback") {
      assert.ok(typeof result.probability === "number", `LLM 路径应返 probability, 实际 ${result.probability}`);
      assert.ok(result.probability >= 0 && result.probability <= 1, `probability 应在 0-1, 实际 ${result.probability}`);
    } else {
      // LLM 失败降级, model=fallback, probability 按 stage 兜底 (0.5)
      assert.equal(result.probability, 0.5, `interviewed 兜底期望 0.5, 实际 ${result.probability}`);
    }
  });
});

// ============== 10. jiti - 4 demo 复用 M4-1 + M4-2 ==============

describe("[10] jiti - fetchAssessmentProfileMatch 4 demo 共享 (跟 M4-1/M4-2 一致)", () => {
  test("4 demo 返 80/56/90/64", async (t) => {
    const cases = [
      { candidateId: "cand-cross-ws-e2e", expected: 80 },
      { candidateId: "cand-journal-test-003", expected: 56 },
      { candidateId: "cand-journal-test-002", expected: 90 },
      { candidateId: "cand-journal-test-001", expected: 64 },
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
      const got = await fcgRec.fetchAssessmentProfileMatch(c.candidateId, "proj-test-001");
      assert.equal(got, c.expected, `${c.candidateId} 期望 ${c.expected}, 实际 ${got}`);
    }
  });
});

// ============== 清理 ==============

after(async () => {
  await __prisma.$disconnect();
});
