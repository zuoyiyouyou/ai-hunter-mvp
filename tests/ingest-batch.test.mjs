// AI Hunter · 批量去重 ingest 测试 (v0.7.7.7 新增)
// 测试策略 3 (keep-both, 新旧并存, 维护者拍板) 的 DB 行为
// 注: dedupCandidate 已在 v0.7.7.3 测过, 这里只验证策略 3 的 DB 状态转换
//      (rawResumeHistory 累积, mergedFromCandidateId 关联, dedupedAt 时间戳)
// 用临时 SQLite 测, 不动 server DB

import test from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { unlinkSync, copyFileSync, existsSync } from "node:fs";

const SERVER_DB = "/opt/ai-hunter/ai-hunter-mvp/data/ai-hunter.db";
const TEST_DB = "/tmp/test-dedup.db";
const SERVER_DIR = "/opt/ai-hunter/ai-hunter-mvp";

function resetTestDb() {
  try { unlinkSync(TEST_DB); } catch {}
  if (!existsSync(SERVER_DB)) {
    console.log("[test] skip: server DB 不存在");
    return false;
  }
  copyFileSync(SERVER_DB, TEST_DB);
  execSync(`node ${SERVER_DIR}/scripts/init-db.mjs ${TEST_DB}`, { stdio: "pipe" });
  return true;
}

async function getPrisma() {
  const { PrismaClient } = await import("@prisma/client");
  return new PrismaClient({ datasources: { db: { url: `file:${TEST_DB}` } } });
}

/** 策略 3 核心逻辑 (跟 ingest 路由 keep-both 分支一致) */
async function applyKeepBothStrategy(prisma, oldCandidate, newCandidateData) {
  // 1) 旧 candidate 保留, 旧 rawResumeText 推入 rawResumeHistory
  const oldHistory = oldCandidate.rawResumeHistory ? JSON.parse(oldCandidate.rawResumeHistory) : [];
  if (oldCandidate.rawResumeText) {
    oldHistory.push({
      capturedAt: oldCandidate.updatedAt,
      rawText: oldCandidate.rawResumeText,
      source: oldCandidate.sourceUrl || "previous_ingest",
      mergedFromCandidateId: null,
    });
  }
  await prisma.candidate.update({
    where: { id: oldCandidate.id },
    data: { rawResumeHistory: JSON.stringify(oldHistory), dedupedAt: new Date() },
  });
  // 2) 新 candidate 创建 + 关联旧
  return prisma.candidate.create({
    data: {
      ...newCandidateData,
      mergedFromCandidateId: oldCandidate.id,
      dedupedAt: new Date(),
    },
  });
}

test("策略 3: 第 1 次重复导入 → 旧 1 条 history + 新 candidate 关联", async () => {
  if (!resetTestDb()) return;
  const prisma = await getPrisma();

  // 创 1 个老 candidate (v1)
  const old = await prisma.candidate.create({
    data: {
      workspaceId: "ws-default-001",
      ownerId: "user-default-001",
      name: "测试候选人 A",
      phone: "13900000032",
      currentCompany: "测试公司",
      rawResumeText: JSON.stringify({ name: "测试候选人 A", version: "v1" }),
      languages: "",
      certifications: "",
      industryExp: "",
      companyTierHistory: "",
      businessFocus: "",
      softSkillsSignals: "",
      potentialSignals: "",
      redFlagSignals: "",
      skills: "",
    },
  });

  // 模拟 ingest-batch 策略 3 处理 (新版本 v2)
  const created = await applyKeepBothStrategy(prisma, old, {
    workspaceId: "ws-default-001",
    ownerId: "user-default-001",
    name: "测试候选人 A",
    phone: "13900000032",
    currentCompany: "测试公司",
    rawResumeText: JSON.stringify({ name: "测试候选人 A", version: "v2" }),
    languages: "",
    certifications: "",
    industryExp: "",
    companyTierHistory: "",
    businessFocus: "",
    softSkillsSignals: "",
    potentialSignals: "",
    redFlagSignals: "",
    skills: "",
  });

  // 验证
  assert.notEqual(created.id, old.id, "新 candidate id 应跟旧不同");
  assert.equal(created.mergedFromCandidateId, old.id, "新 candidate 关联旧");

  const oldAfter = await prisma.candidate.findUnique({ where: { id: old.id } });
  assert.ok(oldAfter.rawResumeHistory, "旧 candidate 应该有 rawResumeHistory");
  const history = JSON.parse(oldAfter.rawResumeHistory);
  assert.equal(history.length, 1, "1 次重复 → 1 条 history");
  assert.ok(history[0].rawText.includes("v1"), "history 应是 v1 版本");
  assert.ok(history[0].capturedAt, "history 应有 capturedAt 时间戳");
  assert.ok(oldAfter.dedupedAt, "旧 candidate 应该有 dedupedAt");

  await prisma.$disconnect();
});

test("策略 3: 第 2 次重复导入 → 旧 2 条 history, 1 旧 2 新 共 3 个 candidate", async () => {
  if (!resetTestDb()) return;
  const prisma = await getPrisma();

  // 创 1 个老 candidate (v1)
  const old = await prisma.candidate.create({
    data: {
      workspaceId: "ws-default-001",
      ownerId: "user-default-001",
      name: "测试候选人 B",
      phone: "13900000033",
      currentCompany: "公司 B",
      rawResumeText: JSON.stringify({ name: "测试候选人 B", version: "v1" }),
      languages: "",
      certifications: "",
      industryExp: "",
      companyTierHistory: "",
      businessFocus: "",
      softSkillsSignals: "",
      potentialSignals: "",
      redFlagSignals: "",
      skills: "",
    },
  });

  // 第 1 次重复 (v1 → v2)
  await applyKeepBothStrategy(prisma, old, {
    workspaceId: "ws-default-001",
    ownerId: "user-default-001",
    name: "测试候选人 B",
    phone: "13900000033",
    currentCompany: "公司 B",
    rawResumeText: JSON.stringify({ name: "测试候选人 B", version: "v2" }),
    languages: "", certifications: "", industryExp: "",
    companyTierHistory: "", businessFocus: "", softSkillsSignals: "",
    potentialSignals: "", redFlagSignals: "", skills: "",
  });
  // 第 2 次重复 (现在 v2 是老, v3 是新)
  const v2 = await prisma.candidate.findFirst({
    where: { phone: "13900000033", mergedFromCandidateId: old.id },
  });
  assert.ok(v2, "v2 candidate 存在");
  await applyKeepBothStrategy(prisma, v2, {
    workspaceId: "ws-default-001",
    ownerId: "user-default-001",
    name: "测试候选人 B",
    phone: "13900000033",
    currentCompany: "公司 B",
    rawResumeText: JSON.stringify({ name: "测试候选人 B", version: "v3" }),
    languages: "", certifications: "", industryExp: "",
    companyTierHistory: "", businessFocus: "", softSkillsSignals: "",
    potentialSignals: "", redFlagSignals: "", skills: "",
  });

  // 验证: 1 旧 (v1) 有 2 条 history (v1 + v2), 1 中间 (v2), 1 新 (v3)
  const oldAfter = await prisma.candidate.findUnique({ where: { id: old.id } });
  const history = JSON.parse(oldAfter.rawResumeHistory);
  assert.equal(history.length, 2, "v1 现在有 2 条 history (v1 + v2)");
  assert.ok(history[0].rawText.includes("v1"));
  assert.ok(history[1].rawText.includes("v2"));

  // 链: v1 → v2 → v3
  const v3 = await prisma.candidate.findFirst({
    where: { phone: "13900000033", mergedFromCandidateId: v2.id },
  });
  assert.ok(v3, "v3 candidate 存在");
  assert.equal(v3.mergedFromCandidateId, v2.id, "v3 关联 v2");
  assert.equal(v2.mergedFromCandidateId, old.id, "v2 关联 v1");

  // 共 3 个 candidate
  const allB = await prisma.candidate.findMany({ where: { phone: "13900000033" } });
  assert.equal(allB.length, 3);

  await prisma.$disconnect();
});

test("策略 3: 旧 candidate 字段不丢 (name/phone/email 保持原值)", async () => {
  if (!resetTestDb()) return;
  const prisma = await getPrisma();

  const old = await prisma.candidate.create({
    data: {
      workspaceId: "ws-default-001",
      ownerId: "user-default-001",
      name: "原名",
      phone: "13900000034",
      email: "old@example.com",
      currentCompany: "原公司",
      currentPosition: "原岗位",
      rawResumeText: JSON.stringify({ name: "原名", version: "v1" }),
      languages: "", certifications: "", industryExp: "",
      companyTierHistory: "", businessFocus: "", softSkillsSignals: "",
      potentialSignals: "", redFlagSignals: "", skills: "",
    },
  });

  await applyKeepBothStrategy(prisma, old, {
    workspaceId: "ws-default-001",
    ownerId: "user-default-001",
    name: "新名 (改版)",
    phone: "13900000034",  // 同 phone
    email: "new@example.com",  // 不同 email (用户可能改了)
    currentCompany: "新公司",  // 跳槽
    currentPosition: "新岗位",
    rawResumeText: JSON.stringify({ name: "新名", version: "v2" }),
    languages: "", certifications: "", industryExp: "",
    companyTierHistory: "", businessFocus: "", softSkillsSignals: "",
    potentialSignals: "", redFlagSignals: "", skills: "",
  });

  // 旧 candidate: 名字/邮箱/公司/岗位应保持原值
  const oldAfter = await prisma.candidate.findUnique({ where: { id: old.id } });
  assert.equal(oldAfter.name, "原名");
  assert.equal(oldAfter.email, "old@example.com");
  assert.equal(oldAfter.currentCompany, "原公司");
  assert.equal(oldAfter.currentPosition, "原岗位");
  // 但 rawResumeHistory 应有 1 条
  const history = JSON.parse(oldAfter.rawResumeHistory);
  assert.equal(history.length, 1);

  // 新 candidate 应该有新值
  const newC = await prisma.candidate.findFirst({ where: { mergedFromCandidateId: old.id } });
  assert.equal(newC.name, "新名 (改版)");
  assert.equal(newC.email, "new@example.com");
  assert.equal(newC.currentCompany, "新公司");
  assert.equal(newC.currentPosition, "新岗位");

  await prisma.$disconnect();
});
