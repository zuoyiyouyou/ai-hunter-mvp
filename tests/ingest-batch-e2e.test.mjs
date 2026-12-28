// AI Hunter · 批量去重 ingest 端到端测试 (v0.7.7.7) — 走 HTTP
// 用法: cd ai-hunter-mvp && node tests/ingest-batch-e2e.test.mjs
//
// 跑前确保:
//   - server 已部署 v0.7.7.7, DB 已 ALTER (rawResumeHistory/mergedFromCandidateId/dedupedAt)
//   - server 端 init-db.mjs 已升级 v0.7.7.8 版本 (不覆盖 user phone/password)
//
// 测 3 策略:
//   1. 全新候选人 → created
//   2. 重复 (策略 3 keep-both) → 旧 1 history + 新关联
//   3. 第 3 次重复 → 旧 2 history, 共 3 candidate (v1→v2→v3 链)

import test from "node:test";
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");

// 本地测试库 (绝不碰生产库 /opt/ai-hunter/...)
const LOCAL_DB_PATH = path.join(PROJECT_ROOT, "prisma", "dev.db");
const PRISMA = new PrismaClient({
  datasources: { db: { url: `file:${LOCAL_DB_PATH}` } },
});

const TEST_PHONE = "13900000031";
const TEST_NAME = "v0.7.7.7 测试候选人";
// 3000 端口被另一款应用 (SimplexAI static-host) 占用, 本项目 dev server 在 3001
const API_BASE =
  process.env.TEST_BASE_URL || process.env.BASE_URL || "http://localhost:3001";
// 本地测试库 u-9 (admin) 的账号口令
const ADMIN_PHONE = "13900000001";
const ADMIN_PASSWORD = "Sun123456";

// 跨 test 共享 v2Id (测试 3 需要 v2 的 id)
let v2Id = null;

async function cleanup() {
  await PRISMA.candidate.deleteMany({
    where: { OR: [{ phone: TEST_PHONE }, { name: TEST_NAME }] },
  });
}

async function loginAsAdmin() {
  const r = await fetch(`${API_BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: ADMIN_PHONE, password: ADMIN_PASSWORD }),
  });
  if (!r.ok) throw new Error(`login failed: ${r.status} ${await r.text()}`);
  const cookies = r.headers.getSetCookie();
  return cookies.map((c) => c.split(";")[0]).join("; ");
}

async function ingest(candidate, mode, strategy, cookies) {
  const r = await fetch(`${API_BASE}/api/extension/ingest`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookies },
    body: JSON.stringify({ candidate, mode, dedupStrategy: strategy }),
  });
  if (!r.ok) throw new Error(`ingest failed: ${r.status} ${await r.text()}`);
  return await r.json();
}

test("E2E: 全新候选人 (mode=ingest-batch) → created", async () => {
  await cleanup();
  const cookies = await loginAsAdmin();

  const r = await ingest(
    { name: TEST_NAME, phone: TEST_PHONE, currentCompany: "测试公司", email: "v1@x.com" },
    "ingest-batch", "keep-both", cookies
  );
  assert.equal(r.ok, true);
  assert.equal(r.action, "ingested");
  assert.equal(r.results[0].dedupAction, "created");
  console.log(`  ✅ 全新创建 candidateId=${r.results[0].candidateId}`);
});

test("E2E: 重复 (策略 3 keep-both) → kept-both, 旧 1 history + 新关联", async () => {
  const cookies = await loginAsAdmin();

  const r = await ingest(
    { name: TEST_NAME, phone: TEST_PHONE, currentCompany: "测试公司", email: "v2@x.com" },
    "ingest-batch", "keep-both", cookies
  );
  assert.equal(r.ok, true);
  assert.equal(r.results[0].dedupAction, "kept-both");
  assert.ok(r.results[0].oldCandidateId, "应返 oldCandidateId");
  v2Id = r.results[0].candidateId;  // 留给测试 3

  // 验证 DB
  const old = await PRISMA.candidate.findUnique({ where: { id: r.results[0].oldCandidateId } });
  assert.ok(old.rawResumeHistory, "旧 candidate 应有 rawResumeHistory");
  const history = JSON.parse(old.rawResumeHistory);
  assert.equal(history.length, 1, "1 次重复 → 1 条 history");
  assert.ok(history[0].rawText.includes(TEST_NAME));
  assert.ok(old.dedupedAt, "旧 candidate 应有 dedupedAt");

  const created = await PRISMA.candidate.findUnique({ where: { id: v2Id } });
  assert.equal(created.mergedFromCandidateId, r.results[0].oldCandidateId);
  assert.ok(created.dedupedAt, "新 candidate 应有 dedupedAt");
  console.log(`  ✅ keep-both: 旧 ${r.results[0].oldCandidateId} → 新 ${v2Id}`);
});

test("E2E: 第 3 次重复 → 共 3 candidate (v1→v2→v3 链, 各 1 history)", async () => {
  const cookies = await loginAsAdmin();

  const r = await ingest(
    { name: TEST_NAME, phone: TEST_PHONE, currentCompany: "测试公司", email: "v3@x.com" },
    "ingest-batch", "keep-both", cookies
  );
  assert.equal(r.results[0].dedupAction, "kept-both");
  assert.equal(r.results[0].oldCandidateId, v2Id, "v3 应命中 v2 (不是 v1, 同 confidence 选 updatedAt 最新)");

  // v1 (最早) 应有 1 条 history (v1 自身, 测试 2 推入)
  const v1 = await PRISMA.candidate.findFirst({
    where: { phone: TEST_PHONE, mergedFromCandidateId: null },
  });
  const v1History = JSON.parse(v1.rawResumeHistory);
  assert.equal(v1History.length, 1, "v1 应有 1 条 history (v1 自身)");

  // v2 (中间) 应有 1 条 history (v2 自身, 测试 3 推入)
  const v2 = await PRISMA.candidate.findUnique({ where: { id: v2Id } });
  const v2History = JSON.parse(v2.rawResumeHistory);
  assert.equal(v2History.length, 1, "v2 应有 1 条 history (v2 自身)");

  // 共 3 candidate
  const all = await PRISMA.candidate.findMany({ where: { phone: TEST_PHONE } });
  assert.equal(all.length, 3);

  // 链: v1 (mergedFromCandidateId=null) → v2 (mergedFromCandidateId=v1) → v3 (mergedFromCandidateId=v2)
  assert.equal(v2.mergedFromCandidateId, v1.id, "v2 关联 v1");
  const v3 = await PRISMA.candidate.findUnique({ where: { id: r.results[0].candidateId } });
  assert.equal(v3.mergedFromCandidateId, v2.id, "v3 关联 v2");
  console.log(`  ✅ v1(${v1.id}) → v2(${v2.id}) → v3(${v3.id}), 各 1 history`);
});

test.after(async () => {
  await cleanup();
  await PRISMA.$disconnect();
});
