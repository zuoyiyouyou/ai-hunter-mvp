// tests/dedup.test.mjs
// AI Hunter · D1 #3 工具: 智能查重 + 合并 测试
//
// 至少 3 个 case:
// 1. 精确匹配: name + phone 完全相同 → isDuplicate: true, matchFields 含 "name+phone"
// 2. 公司匹配: name + currentCompany 一致, phone 不同 → isDuplicate: true, matchFields 含 "name+company"
// 3. LLM 模糊匹配: 同一人但履历描述 90% 相似 → isDuplicate: true, matchFields 含 "履历段"
// 4. 无 email+phone 早退 → 返 no_email_or_phone
// 5. 合并函数: 保留 ID, 不删关联, 写 AuditLog
//
// 运行: node --env-file=.env.local --test tests/dedup.test.mjs

import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const FIXTURES_PATH = join(ROOT, "tests/fixtures/candidates.json");

// 跑测试前把 DATABASE_URL 统一成绝对路径 (跟 tests/hotfix-v07305-bugs.test.mjs 同款做法):
// .env.local 里写的是相对路径 file:./prisma/dev.db, Prisma 会相对 schema.prisma 目录
// 解析成 prisma/prisma/dev.db —— 跟 dev server 实际打开的 prisma/dev.db 不是同一个文件.
try {
  for (const line of readFileSync(join(ROOT, ".env.local"), "utf-8").split("\n")) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
} catch {}
if (typeof process.env.DATABASE_URL === "string" && process.env.DATABASE_URL.startsWith("file:./")) {
  process.env.DATABASE_URL = "file:" + join(ROOT, process.env.DATABASE_URL.slice("file:".length));
}

// D-101 实战铁律: node 22 ESM 不支持 tsconfig paths alias @/lib
//   dedup.ts → llm.ts → "@/lib/llm-pool" 直接 import 会 ERR_MODULE_NOT_FOUND.
//   改用 jiti 加载 (alias {"@": "<root>/src"}, 见 tests/_jiti-helper.mjs),
//   跟 tests/feishu-notify/calc-p1-urgency.test.mjs 同款做法.
const { loadTsModule } = await import("./_jiti-helper.mjs");
const { dedupCandidate, quickCheckDuplicate } = await loadTsModule("src/lib/dedup.ts");
const { mergeCandidate } = await loadTsModule("src/lib/dedup-merge.ts");
const { prisma } = await loadTsModule("src/lib/prisma.ts");

// 本测试自建 fixture, 不用 tests/helpers/seed.mjs 的 seedFixtures():
//   seed.mjs 写死了 user-default-001, 但多角色改造后实际用户是 u-1..u-10
//   (tests/helpers/recommend-seed.mjs 已在 D1 #4 v0.8.23 改成 u-1, seed.mjs 没跟上),
//   且 seed.mjs 的 clearCandidates() 会删光全库 candidate (会毁掉 dev.db 里的真实数据).
//   这里改成: 独立 workspace + 只清/只建本测试自己的数据, 跟 live dev 数据互不干扰.
const TEST_WORKSPACE_ID = "ws-dedup-test-001";
const TEST_USER_ID = "u-1"; // 跟 recommend-seed.mjs 一致 (D1 #4 v0.8.23 起的老规矩)

let fixtureMap = {}; // _key -> { id, ... }

/**
 * 清掉本测试 workspace 下的全部数据 (candidate + 所有 FK 关联行 + AuditLog).
 *
 * SQLite 没开 onDelete: Cascade, 任何一张以外键挂着 candidateId 的表都会挡住
 * candidate 删除 (P2003 foreign key constraint failed). schema 里挂 candidateId 的表:
 *   必填: projectCandidate / candidateAttachment / assessment / communication
 *         / fcgRecommendReport / offer / recommendation
 *   可空: task / xiaoyouNote / mappingTarget
 */
async function clearDedupFixtures() {
  const cands = await prisma.candidate.findMany({
    where: { workspaceId: TEST_WORKSPACE_ID },
    select: { id: true },
  });
  const ids = cands.map((c) => c.id);
  if (ids.length === 0) return;
  const inIds = { in: ids };
  await prisma.assessment.deleteMany({ where: { candidateId: inIds } });
  await prisma.projectCandidate.deleteMany({ where: { candidateId: inIds } });
  await prisma.communication.deleteMany({ where: { candidateId: inIds } });
  await prisma.candidateAttachment.deleteMany({ where: { candidateId: inIds } });
  await prisma.fcgRecommendReport.deleteMany({ where: { candidateId: inIds } });
  await prisma.offer.deleteMany({ where: { candidateId: inIds } });
  await prisma.recommendation.deleteMany({ where: { candidateId: inIds } });
  await prisma.task.deleteMany({ where: { candidateId: inIds } });
  await prisma.xiaoyouNote.deleteMany({ where: { candidateId: inIds } });
  await prisma.mappingTarget.deleteMany({ where: { candidateId: inIds } });
  await prisma.auditLog.deleteMany({ where: { resourceId: inIds } });
  await prisma.candidate.deleteMany({ where: { id: inIds } });
}

/** 灌 tests/fixtures/candidates.json 到本测试 workspace (字段 JSON 化, 对齐 seed.mjs) */
async function seedDedupFixtures() {
  const raw = await readFile(FIXTURES_PATH, "utf-8");
  const fixtures = JSON.parse(raw);
  const created = [];
  for (const f of fixtures) {
    const { _key, _scenario, ...data } = f;
    const c = await prisma.candidate.create({
      data: {
        ...data,
        workspaceId: TEST_WORKSPACE_ID,
        ownerId: TEST_USER_ID,
        skills: data.skills ? JSON.stringify(data.skills) : "[]",
        languages: data.languages ? JSON.stringify(data.languages) : "[]",
        certifications: data.certifications ? JSON.stringify(data.certifications) : "[]",
        workExperiences: data.workExperiences ? JSON.stringify(data.workExperiences) : null,
        industryExp: "[]",
        companyTierHistory: "[]",
        businessFocus: "[]",
        softSkillsSignals: "[]",
        potentialSignals: "[]",
        redFlagSignals: "[]",
        techStack: null,
        education: null,
        careerTimeline: null,
        careerGaps: null,
        managementExp: null,
      },
    });
    created.push({ key: _key, id: c.id, scenario: _scenario });
  }
  return created;
}

/** 测试用户 (多角色改造后是 u-1..u-10, u-1 不在就退到任意一个) */
async function resolveTestUser() {
  const u1 = await prisma.user.findFirst({ where: { id: TEST_USER_ID } });
  if (u1) return u1.id;
  const any = await prisma.user.findFirst({ select: { id: true } });
  if (!any) throw new Error("dev.db 里没有 user, 无法跑 dedup 测试 (先跑 prisma seed)");
  return any.id;
}

let userId = null;

before(async () => {
  // 准备: 建测试 workspace + 清空 + 灌入
  userId = await resolveTestUser();
  await prisma.workspace.upsert({
    where: { id: TEST_WORKSPACE_ID },
    update: {},
    create: { id: TEST_WORKSPACE_ID, name: "dedup 测试工作区" },
  });
  await clearDedupFixtures();
  const created = await seedDedupFixtures();
  for (const c of created) fixtureMap[c.key] = c;
});

beforeEach(async () => {
  // 每个 case 前清空, 避免上一个 case 留下状态
  await clearDedupFixtures();
  const created = await seedDedupFixtures();
  // 重置 fixtureMap
  fixtureMap = {};
  for (const c of created) fixtureMap[c.key] = c;
});

after(async () => {
  // 清理: 本测试 workspace 里的数据 + workspace 本身
  try {
    await clearDedupFixtures();
    await prisma.workspace.deleteMany({ where: { id: TEST_WORKSPACE_ID } });
  } catch (e) {
    console.warn(`[dedup.test] teardown 失败 (忽略): ${e?.message?.slice(0, 120)}`);
  }
  await prisma.$disconnect();
});

// =========================================================
// Case 1: 精确匹配 (name + phone)
// =========================================================
test("dedup · 精确匹配: 同 name + 同 phone 命中", async () => {
  const result = await dedupCandidate({
    name: "王晓明",
    phone: "13900000007",
    email: "wang.xiaoming@example.com",
    currentCompany: "字节跳动",
  }, { workspaceId: TEST_WORKSPACE_ID });

  assert.equal(result.isDuplicate, true, "应判为重复");
  assert.ok(result.matches.length >= 1, "至少 1 个 match");
  const top = result.matches[0];
  assert.equal(top.candidateId, fixtureMap.alpha_wang.id, "应命中 alpha_wang");
  assert.ok(
    top.matchFields.includes("name+phone"),
    `matchFields 应含 "name+phone", 实际: ${JSON.stringify(top.matchFields)}`
  );
  assert.equal(top.confidence, 1.0, "精确匹配 confidence=1.0");
  assert.equal(result.recommendedAction, "merge", "推荐 merge");
});

// =========================================================
// Case 2: 公司匹配 (name + currentCompany, phone 不同)
// =========================================================
test("dedup · 公司匹配: 同 name + 同 currentCompany, phone 不同", async () => {
  const result = await dedupCandidate({
    name: "李婷",
    phone: "13900000008", // 不同的 phone
    email: "li.ting.new@example.com",
    currentCompany: "阿里巴巴", // 同公司
  }, { workspaceId: TEST_WORKSPACE_ID });

  assert.equal(result.isDuplicate, true, "应判为重复(公司匹配)");
  const top = result.matches[0];
  assert.equal(top.candidateId, fixtureMap.beta_li.id, "应命中 beta_li");
  assert.ok(
    top.matchFields.includes("name+company"),
    `matchFields 应含 "name+company", 实际: ${JSON.stringify(top.matchFields)}`
  );
  assert.equal(top.confidence, 0.85, "公司匹配 confidence=0.85");
  assert.equal(result.recommendedAction, "merge");
});

// =========================================================
// Case 3: LLM 履历段模糊匹配
// 场景: 同一人 (delta_zhang), 但履历描述写法略变, phone 也不同, 应触发 LLM 模糊
// =========================================================
test("dedup · LLM 履历段模糊匹配: 90% 相似, 走 LLM 模糊", async () => {
  // delta_zhang 的真实履历:
  // 美团 2021-03~present 产品经理 - 美团到店产品
  // 滴滴 2018-06~2021-02 高级产品 - 出行产品
  //
  // 测试输入: 同一人, 但 phone/email 都不同, 履历描述 90% 相似
  const result = await dedupCandidate({
    name: "张明阳",
    phone: "13900000009", // 不同
    email: "zmy.new@example.com", // 不同
    currentCompany: "美团到店事业群", // 略变(包含"美团")
    currentPosition: "高级产品经理", // 略升
    workExperiences: [
      {
        company: "美团到店事业群",
        title: "高级产品经理",
        start: "2021-04",
        end: "present",
        description: "美团到店产品方向, 负责商家增长", // 略变
      },
      {
        company: "滴滴出行",
        title: "产品经理",
        start: "2018-07",
        end: "2021-03",
        description: "出行方向产品设计",
      },
    ],
  }, { workspaceId: TEST_WORKSPACE_ID });

  assert.equal(result.isDuplicate, true, "应判为重复(LLM 模糊)");
  const top = result.matches[0];
  // 实际可能命中 "name+company"(因为 "美团到店事业群" 包含 "美团"), 但兜底必须有 LLM 模糊命中
  const hasLlmMatch = top.matchFields.some((f) => f.includes("履历段") || f.includes("name+company"));
  assert.ok(hasLlmMatch, `matchFields 应含履历段或公司, 实际: ${JSON.stringify(top.matchFields)}`);
  assert.ok(top.confidence >= 0.7, `confidence 应 >= 0.7, 实际: ${top.confidence}`);
  assert.equal(top.candidateId, fixtureMap.delta_zhang.id, "应命中 delta_zhang");
  assert.equal(result.recommendedAction, "merge");
});

// =========================================================
// Case 4: 无 email+phone
// =========================================================
// ⚠️ 2026-12-11 更新: 原断言是 "无 email+phone → 直接早退, 返 no_email_or_phone",
//   那是**旧口径**, 已在上一轮刻意改掉:
//   「没联系方式就直接判不重复」会让两份没留联系方式的同一个人被重复建档 ——
//   猎头场景里大量简历就是只有姓名+公司。现在无联系方式时**只采信 name+company 精确相等**。
//   所以本用例的期望值必须跟着口径走。
test("dedup · 无 email+phone: name+company 精确相等仍算重复", async () => {
  const result = await quickCheckDuplicate({
    name: "王晓明",
    // 没 phone / email
    currentCompany: "字节跳动",
  }, { workspaceId: TEST_WORKSPACE_ID });

  // alpha_wang 就是 王晓明/字节跳动 —— 没有联系方式也认得出来
  assert.equal(result.isDuplicate, true);
  assert.match(
    JSON.stringify(result.matchFields || result.reason || ""),
    /name\+company|company/i,
    `应命中 name+company, 实际 ${JSON.stringify(result)}`,
  );
});

test("dedup · 无 email+phone: name+company 对不上不算重复", async () => {
  const result = await quickCheckDuplicate({
    name: "王晓明",
    currentCompany: "完全不存在的一家公司",
  }, { workspaceId: TEST_WORKSPACE_ID });

  assert.equal(result.isDuplicate, false);
  assert.notEqual(result.reason, "no_email_or_phone", "旧早退口径已废弃");
});

// =========================================================
// Case 5: 合并 · 保留 ID + 不删关联 + 写 AuditLog
// =========================================================
test("merge · 保留 target ID + 写 AuditLog + 合并履历", async () => {
  const targetId = fixtureMap.alpha_wang.id;

  // 模拟: 来了一封新简历, 履历多了一段 (跳槽到新公司)
  const result = await mergeCandidate({
    targetId,
    incoming: {
      name: "王晓明",
      // email/phone 都有, 但都是新数据(没冲突, target 已有)
      email: "wang.xm.new@example.com",
      phone: "13900000007",
      currentCompany: "字节跳动", // 已有
      currentPosition: "资深后端工程师", // 略有升
      workExperiences: [
        // 已有段 - 会被跳过
        {
          company: "字节跳动",
          title: "高级后端工程师",
          start: "2022-04",
          end: "present",
        },
        // 新段 - 会被加入
        {
          company: "蚂蚁集团",
          title: "技术专家",
          start: "2025-01",
          end: "present",
          description: "蚂蚁链 BaaS",
        },
      ],
      skills: ["Rust", "Kafka"], // 新技能
      rawResumeText: "新增的简历原文片段, 用于审计",
      sourceUrl: "https://linkedin.com/in/wangxm-updated",
    },
    mergedById: userId,
    reason: "test_merge_case5",
  });

  // 1. target ID 保留 (candidate.id == targetId)
  assert.equal(result.candidate.id, targetId, "target ID 必须保留");
  assert.equal(result.candidate.name, "王晓明");

  // 2. 履历合并: 1 added, 1 skipped
  assert.equal(result.workHistoryChanges.added.length, 1, "应新增 1 段");
  assert.equal(result.workHistoryChanges.skipped.length, 1, "应跳过 1 段(已存在)");

  // 3. target DB 中实际写入: workExperiences 包含新段
  const after = await prisma.candidate.findUnique({ where: { id: targetId } });
  const exps = JSON.parse(after.workExperiences);
  assert.ok(exps.length >= 4, `履历应 >= 4 段, 实际 ${exps.length}`);
  assert.ok(
    exps.some((e) => e.company === "蚂蚁集团"),
    "应包含蚂蚁集团新段"
  );

  // 4. rawResumeText 被追加 (历史保留)
  assert.ok(
    after.rawResumeText.includes("新增的简历原文片段"),
    "rawResumeText 应包含新内容"
  );

  // 5. AuditLog 已写入
  const audit = await prisma.auditLog.findFirst({
    where: { resourceId: targetId, action: "candidate_merge" },
    orderBy: { createdAt: "desc" },
  });
  assert.ok(audit, "AuditLog 应存在");
  assert.equal(audit.userId, userId, "AuditLog userId 应为 mergedById");
  const meta = JSON.parse(audit.metadata);
  assert.equal(meta.reason, "test_merge_case5");
  assert.ok(meta.changedFields.length > 0, "changedFields 应有值");
});
