// AI Hunter · M4 阶段二 M4-1 寻源 Agent 加 profileMatch e2e 测试 (2026-08-17)
//
// 跑法: 先 pnpm dev 起 Next, 再 node tests/sourcing-agent/m4-1-profile-match.test.mjs
//   默认连 http://localhost:3000 (TEST_BASE_URL 覆盖)
//
// 覆盖 (10 个 case, 6 静态 + 2 DB 真实 + 2 jiti 函数实测):
//   1. 静态: lib sourcing-types.ts ProcessedCandidate 加 profileMatch 字段
//   2. 静态: lib sourcing-agent.ts processOneCandidate 拉 fetchAssessmentProfileMatch (4.5 步)
//   3. 静态: lib sourcing-agent.ts 失败降级 (catch 块不抛, profileMatch = null)
//   4. 静态: scripts/migrate-assessment-m4-1.sql 含 4 demo Assessment INSERT
//   5. 静态: scripts/migrate-assessment-m4-1.sql 5 维评分完整 (skill/exp/tech/edu/pot/overall)
//   6. 静态: 0 emoji (维护者 7/30 拍板, 改 lib + sql 文件)
//   7. DB 真实: dev 端 prisma/prisma/dev.db Assessment 表 4 demo 行存在
//   8. DB 真实: 4 demo 行 overallScore 等于 80/56/90/64
//   9. jiti: fetchAssessmentProfileMatch 4 case (4 demo) 返 80/56/90/64
//   10. jiti: fetchAssessmentProfileMatch 不存在 candidate 返 null
//
// D-101 实战铁律: node 22 ESM 不支持 tsconfig paths alias @/lib, 用 readFileSync + 正则 + jiti 风格
//   - 静态 case 1-6: readFileSync + 正则
//   - DB case 7-8: PrismaClient 直查 (dev.db D-87 真目标 prisma/prisma/dev.db)
//   - jiti case 9-10: 用 _jiti-loader 调 fetchAssessmentProfileMatch 真跑
//
// 维护者 8/17 17:46 拍板 M4 阶段二 + D-12 refactor 现在做

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { PrismaClient } from "@prisma/client";

// 加载 .env.local (D-87 + D-101 实战: 拿 DATABASE_URL)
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

// 2026-11-26 修: 本地测试统一打 prisma/dev.db (dev server 用的同一个库)
//   .env.local 里 DATABASE_URL=file:./prisma/dev.db 是「相对 schema 目录」解析的
//   (prisma/schema.prisma → prisma/prisma/dev.db), 跟 dev server 实际连的
//   <root>/prisma/dev.db 不是同一个文件 → Assessment demo 行查不到。
//   这里显式指向本地 dev.db, 并留 TEST_DATABASE_URL 口子 (始终是本地文件库, 不会碰远端)。
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL || `file:${join(ROOT, "prisma", "dev.db")}`;

// 加载 jiti (调 fetchAssessmentProfileMatch 真跑, D-101 风格 node 22 ESM 不能用 @/lib alias)
//   - jiti alias 选项: { "@/lib": "<root>/src/lib" } 自动替换
//   - createRequire(import.meta.url) 拿到 require 走 cjs loader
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

// Prisma 直连本地 dev.db (跟 dev server 同一个库, 见上面 DATABASE_URL 覆盖说明)
const __prisma = new PrismaClient({
  datasources: { db: { url: process.env.DATABASE_URL || "file:./prisma/dev.db" } },
});

// 加载 fcg-recommend.ts 用 fetchAssessmentProfileMatch (case 9-10)
const fcgRec = jiti(join(ROOT, "src/lib/fcg-recommend.ts"));

// ============== 1. 静态文件 - sourcing-types.ts ProcessedCandidate ==============

describe("[1] 静态 - ProcessedCandidate 加 profileMatch 字段", () => {
  test("lib sourcing-types.ts ProcessedCandidate interface 含 profileMatch?: number | null", () => {
    const types = readFileSync(join(ROOT, "src/lib/sourcing-types.ts"), "utf-8");
    // 找 ProcessedCandidate 块 (到下一个 export interface 或 } 闭合)
    const blockMatch = types.match(/export interface ProcessedCandidate \{([\s\S]*?)\n\}/);
    assert.ok(blockMatch, "ProcessedCandidate interface 未找到");
    const block = blockMatch[1];
    assert.ok(
      /profileMatch\?:\s*number\s*\|\s*null/.test(block),
      "profileMatch?: number | null 字段缺失"
    );
    // 同时有注释说明 (任一关键词命中即可)
    assert.ok(
      /(5 维画像匹配度|Assessment 5 维评分均值|跟 matchScore 区分)/.test(block),
      "profileMatch 注释说明缺失 (应含 '5 维画像匹配度' 或 'Assessment 5 维评分均值' 或 '跟 matchScore 区分')"
    );
  });
});

// ============== 2. 静态文件 - sourcing-agent.ts processOneCandidate 4.5 步 ==============

describe("[2] 静态 - processOneCandidate 拉 fetchAssessmentProfileMatch (4.5 步)", () => {
  test("lib sourcing-agent.ts 含动态 import fetchAssessmentProfileMatch (避免循环依赖)", () => {
    const agent = readFileSync(join(ROOT, "src/lib/sourcing-agent.ts"), "utf-8");
    // 4.5 步注释 + 动态 import
    assert.ok(
      /4\.5\)\s*v0\.8\.50\s*M4\s*阶段二/.test(agent) || /4\.5\)\s*[^*]{0,30}profileMatch/.test(agent),
      "4.5) v0.8.50 M4 阶段二 步骤注释缺失"
    );
    assert.ok(
      /await import\("\.\/fcg-recommend"\)/.test(agent),
      "动态 import('./fcg-recommend') 缺失 (避免循环依赖)"
    );
    assert.ok(
      /fetchAssessmentProfileMatch\(/.test(agent),
      "fetchAssessmentProfileMatch 调用缺失"
    );
  });

  test("lib sourcing-agent.ts return ProcessedCandidate 含 profileMatch 字段", () => {
    const agent = readFileSync(join(ROOT, "src/lib/sourcing-agent.ts"), "utf-8");
    // 成功分支的 return { raw, ok: true, ..., profileMatch, candidateGrade }
    // 注: profileMatch 之后还有 candidateGrade 等字段, 所以不能要求 profileMatch 紧跟 "}"
    const returnMatch = agent.match(/return \{\s*raw,[\s\S]{0,500}profileMatch\s*,/);
    assert.ok(returnMatch, "return { ... profileMatch, ... } 块缺失");
    // 兜底: 失败分支 (ok: false) 不应带 profileMatch
    const failBranch = agent.match(/return \{\s*raw,\s*ok:\s*false[\s\S]{0,300}?\}/);
    if (failBranch) {
      assert.ok(
        !/profileMatch/.test(failBranch[0]),
        "失败分支不应返回 profileMatch"
      );
    }
  });
});

// ============== 3. 静态文件 - 失败降级 ==============

describe("[3] 静态 - 失败降级 (catch 块不抛, profileMatch = null)", () => {
  test("lib sourcing-agent.ts 4.5 步含 try-catch + profileMatch = null fallback", () => {
    const agent = readFileSync(join(ROOT, "src/lib/sourcing-agent.ts"), "utf-8");
    // 找 4.5 步的 try-catch 块
    const step45 = agent.match(/4\.5\)[\s\S]{0,1500}/);
    assert.ok(step45, "4.5) 步骤未找到");
    const block = step45[0];
    assert.ok(/try \{/.test(block), "4.5 步 try 块缺失");
    assert.ok(/catch\s*\(/.test(block), "4.5 步 catch 块缺失");
    assert.ok(/profileMatch\s*=\s*null/.test(block), "4.5 步 catch 块 profileMatch = null 缺失");
    assert.ok(/fetchAssessmentProfileMatch\s+failed/.test(block), "4.5 步 catch 块 warn log 缺失");
  });
});

// ============== 4-5. 静态文件 - SQL migration ==============

describe("[4] 静态 - SQL migration 含 4 demo Assessment", () => {
  test("scripts/migrate-assessment-m4-1.sql INSERT 4 demo 行 (asm-demo-001~004)", () => {
    const sql = readFileSync(join(ROOT, "scripts/migrate-assessment-m4-1.sql"), "utf-8");
    for (const id of ["asm-demo-001", "asm-demo-002", "asm-demo-003", "asm-demo-004"]) {
      assert.ok(sql.includes(id), `SQL 缺 ${id} demo 行`);
    }
    assert.ok(/INSERT INTO Assessment/.test(sql), "INSERT INTO Assessment 缺失");
    // 4 行 VALUES 用逗号分隔 (前 3 行末加逗号, 第 4 行末加分号)
    const valueLines = (sql.match(/\('asm-demo-/g) || []).length;
    assert.equal(valueLines, 4, `期望 4 行 VALUES, 实际 ${valueLines} 行`);
  });

  test("scripts/migrate-assessment-m4-1.sql 5 维评分字段完整 (skillMatch/experienceMatch/techDepth/education/potential/overall)", () => {
    const sql = readFileSync(join(ROOT, "scripts/migrate-assessment-m4-1.sql"), "utf-8");
    for (const col of [
      "skillMatchScore", "experienceMatchScore", "techDepthScore",
      "educationScore", "potentialScore", "overallScore",
    ]) {
      assert.ok(sql.includes(col), `SQL 缺字段 ${col}`);
    }
    // 4 行 overallScore: 80/56/90/64
    assert.ok(/\b80\b/.test(sql), "asm-demo-001 overallScore 80 缺失");
    assert.ok(/\b56\b/.test(sql), "asm-demo-002 overallScore 56 缺失");
    assert.ok(/\b90\b/.test(sql), "asm-demo-003 overallScore 90 缺失");
    assert.ok(/\b64\b/.test(sql), "asm-demo-004 overallScore 64 缺失");
  });
});

// ============== 6. 静态文件 - 0 emoji ==============

describe("[6] 静态 - 0 emoji (维护者 7/30 拍板)", () => {
  test("lib sourcing-agent.ts + sourcing-types.ts + sql migration 0 emoji", () => {
    const files = [
      "src/lib/sourcing-agent.ts",
      "src/lib/sourcing-types.ts",
      "scripts/migrate-assessment-m4-1.sql",
    ];
    // 0 emoji 正则 (维护者 7/30 拍板: 任何业务代码/文档/卡片推送都不能有 emoji)
    const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F1E6}-\u{1F1FF}\u{FE0F}]/u;
    for (const f of files) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      assert.ok(!emojiRe.test(content), `${f} 含 emoji`);
    }
  });
});

// ============== 7-8. DB 真实查询 ==============

describe("[7] DB 真实 - dev 端 Assessment 表 4 demo 行", () => {
  test("asm-demo-001~004 4 行在 dev.db Assessment 表", async () => {
    const rows = await __prisma.assessment.findMany({
      where: { id: { in: ["asm-demo-001", "asm-demo-002", "asm-demo-003", "asm-demo-004"] } },
      select: { id: true, candidateId: true, projectId: true, overallScore: true, recommendationLevel: true },
    });
    assert.equal(rows.length, 4, `期望 4 行, 实际 ${rows.length} 行`);

    const map = Object.fromEntries(rows.map((r) => [r.id, r]));
    assert.ok(map["asm-demo-001"], "asm-demo-001 缺失");
    assert.ok(map["asm-demo-002"], "asm-demo-002 缺失");
    assert.ok(map["asm-demo-003"], "asm-demo-003 缺失");
    assert.ok(map["asm-demo-004"], "asm-demo-004 缺失");

    // candidateId 对应正确
    assert.equal(map["asm-demo-001"].candidateId, "cand-cross-ws-e2e");
    assert.equal(map["asm-demo-002"].candidateId, "cand-journal-test-003");
    assert.equal(map["asm-demo-003"].candidateId, "cand-journal-test-002");
    assert.equal(map["asm-demo-004"].candidateId, "cand-journal-test-001");

    // 全部 projectId = proj-test-001
    for (const r of rows) {
      assert.equal(r.projectId, "proj-test-001", `${r.id} projectId 错`);
    }
  });

  test("4 demo 行 overallScore = 80/56/90/64", async () => {
    const rows = await __prisma.assessment.findMany({
      where: { id: { in: ["asm-demo-001", "asm-demo-002", "asm-demo-003", "asm-demo-004"] } },
      select: { id: true, overallScore: true },
    });
    const map = Object.fromEntries(rows.map((r) => [r.id, r.overallScore]));
    assert.equal(map["asm-demo-001"], 80, "asm-demo-001 overallScore 应=80");
    assert.equal(map["asm-demo-002"], 56, "asm-demo-002 overallScore 应=56");
    assert.equal(map["asm-demo-003"], 90, "asm-demo-003 overallScore 应=90");
    assert.equal(map["asm-demo-004"], 64, "asm-demo-004 overallScore 应=64");
  });
});

// ============== 9-10. jiti 真跑 fetchAssessmentProfileMatch ==============

describe("[9] jiti - fetchAssessmentProfileMatch 4 demo 返 80/56/90/64", () => {
  test("4 case 真跑 Assessment 5 维评分均值 (projectId 限缩)", async () => {
    const cases = [
      { candidateId: "cand-cross-ws-e2e", projectId: "proj-test-001", expected: 80 },
      { candidateId: "cand-journal-test-003", projectId: "proj-test-001", expected: 56 },
      { candidateId: "cand-journal-test-002", projectId: "proj-test-001", expected: 90 },
      { candidateId: "cand-journal-test-001", projectId: "proj-test-001", expected: 64 },
    ];
    for (const c of cases) {
      const got = await fcgRec.fetchAssessmentProfileMatch(c.candidateId, c.projectId);
      assert.equal(got, c.expected, `${c.candidateId} 期望 ${c.expected}, 实际 ${got}`);
    }
  });
});

describe("[10] jiti - fetchAssessmentProfileMatch 不存在 candidate 返 null", () => {
  test("无 Assessment 时返 null (不抛)", async () => {
    const got = await fcgRec.fetchAssessmentProfileMatch("nonexistent-cand-xxx-9999", "proj-test-001");
    assert.equal(got, null, `期望 null, 实际 ${got}`);
  });

  test("candidateId 存在但 projectId 不匹配时返 null (where 限缩)", async () => {
    const got = await fcgRec.fetchAssessmentProfileMatch("cand-cross-ws-e2e", "proj-nonexistent-9999");
    assert.equal(got, null, `期望 null (projectId 限缩未命中), 实际 ${got}`);
  });
});

// ============== 清理 ==============

after(async () => {
  await __prisma.$disconnect();
});
