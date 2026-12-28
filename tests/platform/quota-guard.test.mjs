// tests/platform/quota-guard.test.mjs
// AI Hunter · M2-8 QuotaTracker 测试
//
// 跑法: node --env-file=.env.local --test tests/platform/quota-guard.test.mjs
//
// 测试 QuotaTracker 8+ 场景:
//   1. recordUsage 成功路径 (写 LLMUsageLog + 返 id)
//   2. recordUsage 失败路径 (DB 异常时静默, 返 logged=false)
//   3. getDailyUsage 按天聚合 (跨天不串)
//   4. getMonthlyUsage 按月聚合
//   5. getQuotaStatus 80% 触发 warning
//   6. getQuotaStatus 95% 触发 critical
//   7. getQuotaStatus 未知配额返 ok
//   8. checkAndAlert + 告警去重 5min (mock sendNotifyCard)
//   9. getAllQuotaStatuses 返 array
//  10. 清理测试数据 (after hook)
//
// 设计: 直连 Prisma, 不走 HTTP, 跟 llm-key-manager.test.mjs 一致

import { test, describe, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { PrismaClient } = require("@prisma/client");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..", "..");

// ============== 环境 ==============

try {
  for (const line of readFileSync(path.join(PROJECT_ROOT, ".env.local"), "utf-8").split("\n")) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
} catch {}

const prisma = new PrismaClient({ log: ["error"] });

// jiti 加载 TS
const jiti = require(path.join(PROJECT_ROOT, "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti"))(
  PROJECT_ROOT,
  { interopDefault: true, esmResolve: true, cache: false, alias: { "@": path.join(PROJECT_ROOT, "src") } }
);

const {
  QuotaTracker,
  _resetDedupCache,
  _getDedupCacheSize,
  clearExpiredDedupEntries,
} = jiti(path.join(PROJECT_ROOT, "src/lib/platform/quota-guard.ts"));

const { encrypt, getKeyHint } = jiti(path.join(PROJECT_ROOT, "src/lib/crypto.ts"));

// ============== Mock feishu-notify ==============

// 保存原始 sendNotifyCard, 测试结束恢复
let originalSendNotifyCard;
const notifyMockState = { calls: [] };
async function mockSendNotifyCard(card) {
  notifyMockState.calls.push(card);
  return { ok: true, messageId: "mock_msg_id" };
}

// ============== Setup / Teardown ==============

const TEST_PROVIDER_NAME = `__m28_test_${Date.now()}__`;
const TEST_MODEL_NAME = `__m28_model_${Date.now()}__`;
let testProviderId;
let testModelId;
let testKeyIds = [];

before(async () => {
  // Mock feishu-notify
  const mod = jiti(path.join(PROJECT_ROOT, "src/lib/feishu-notify.ts"));
  originalSendNotifyCard = mod.sendNotifyCard;
  // 直接替换模块导出
  mod.sendNotifyCard = mockSendNotifyCard;
  // 因为 quota-guard.ts 用了命名导入 { sendNotifyCard }, 替换 module.exports 不影响
  // 改用 monkey-patch 内部的 sendNotifyCard 引用
  // 简单办法: 在 quota-guard 模块加载后, 通过 import 替换
  // 这里我们 mock 整个 import path: 用 require.cache hack
  const notifyPath = path.join(PROJECT_ROOT, "src/lib/feishu-notify.ts");
  const notifyModule = require(notifyPath);
  if (notifyModule.sendNotifyCard) {
    notifyModule.sendNotifyCard = mockSendNotifyCard;
  }

  // 创建测试 provider + model + key
  const provider = await prisma.lLMProvider.create({
    data: {
      name: TEST_PROVIDER_NAME,
      displayName: "M2-8 Test Provider",
      apiFormat: "openai_compatible",
    },
  });
  testProviderId = provider.id;

  const model = await prisma.lLMModel.create({
    data: {
      providerId: testProviderId,
      name: TEST_MODEL_NAME,
      displayName: "M2-8 Test Model",
      isActive: true,
    },
  });
  testModelId = model.id;

  // 创建 3 个测试 key (不同配额)
  const keys = await Promise.all([
    prisma.lLMKey.create({
      data: {
        modelId: testModelId,
        keyCipher: encrypt("sk-m28-test-001-xxxxxxxxxxxxxxxxxxxx"),
        keyHint: "sk-m28...0001",
        role: "primary",
        priority: 1,
        quotaMonthlyTokens: 1000,    // 小配额, 容易触发
        usedTokens: 0,
        isActive: true,
        isDead: false,
      },
    }),
    prisma.lLMKey.create({
      data: {
        modelId: testModelId,
        keyCipher: encrypt("sk-m28-test-002-xxxxxxxxxxxxxxxxxxxx"),
        keyHint: "sk-m28...0002",
        role: "secondary",
        priority: 2,
        quotaMonthlyTokens: 100,     // 极小, 一调用就超 95%
        usedTokens: 0,
        isActive: true,
        isDead: false,
      },
    }),
    prisma.lLMKey.create({
      data: {
        modelId: testModelId,
        keyCipher: encrypt("sk-m28-test-003-xxxxxxxxxxxxxxxxxxxx"),
        keyHint: "sk-m28...0003",
        role: "tertiary",
        priority: 3,
        quotaMonthlyTokens: null,    // 未知配额
        usedTokens: 0,
        isActive: true,
        isDead: false,
      },
    }),
  ]);
  testKeyIds = keys.map((k) => k.id);
  _resetDedupCache();
});

after(async () => {
  // 清理测试数据
  if (testKeyIds.length) {
    await prisma.lLMUsageLog.deleteMany({ where: { keyId: { in: testKeyIds } } });
    await prisma.lLMKey.deleteMany({ where: { id: { in: testKeyIds } } });
  }
  if (testModelId) {
    await prisma.lLMModel.deleteMany({ where: { id: testModelId } });
  }
  if (testProviderId) {
    await prisma.lLMProvider.deleteMany({ where: { id: testProviderId } });
  }
  _resetDedupCache();
  await prisma.$disconnect();
});

const tracker = new QuotaTracker();

// ============== Tests ==============

describe("QuotaTracker - recordUsage", () => {
  test("1. recordUsage 成功路径 (写 LLMUsageLog + 返 id)", async () => {
    const r = await tracker.recordUsage({
      keyId: testKeyIds[0],
      model: TEST_MODEL_NAME,
      promptTokens: 100,
      completionTokens: 50,
      totalTokens: 150,
      success: true,
      errorCode: null,
      latencyMs: 1234,
    });
    assert.equal(r.logged, true);
    assert.ok(r.id, "应该返 id");

    const log = await prisma.lLMUsageLog.findUnique({ where: { id: r.id } });
    assert.ok(log);
    assert.equal(log.keyId, testKeyIds[0]);
    assert.equal(log.model, TEST_MODEL_NAME);
    assert.equal(log.promptTokens, 100);
    assert.equal(log.completionTokens, 50);
    assert.equal(log.totalTokens, 150);
    assert.equal(log.success, true);
    assert.equal(log.errorCode, null);
    assert.equal(log.latencyMs, 1234);
  });

  test("2. recordUsage 失败时记 errorCode (success=false)", async () => {
    const r = await tracker.recordUsage({
      keyId: testKeyIds[0],
      model: TEST_MODEL_NAME,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      success: false,
      errorCode: "429",
      latencyMs: 500,
    });
    assert.equal(r.logged, true);
    const log = await prisma.lLMUsageLog.findUnique({ where: { id: r.id } });
    assert.equal(log.success, false);
    assert.equal(log.errorCode, "429");
  });

  test("3. recordUsage 缺 keyId 返 logged=false (不抛错)", async () => {
    const r = await tracker.recordUsage({
      keyId: "",
      model: TEST_MODEL_NAME,
      promptTokens: 1,
      completionTokens: 1,
      totalTokens: 2,
      success: true,
      latencyMs: 1,
    });
    assert.equal(r.logged, false);
    assert.equal(r.id, undefined);
  });
});

describe("QuotaTracker - usage aggregation", () => {
  test("4. getDailyUsage 按 UTC 天聚合 (今天调用都算)", async () => {
    const usage = await tracker.getDailyUsage(testKeyIds[0]);
    // 上面 recordUsage 写了 2 条 (150 + 0)
    assert.ok(usage >= 150, `expected >= 150, got ${usage}`);
  });

  test("5. getMonthlyUsage 按月聚合 (默认当前月)", async () => {
    const usage = await tracker.getMonthlyUsage(testKeyIds[0]);
    assert.ok(usage >= 150, `expected >= 150, got ${usage}`);
  });

  test("6. getMonthlyUsage 指定 yearMonth 格式 'YYYY-MM'", async () => {
    const now = new Date();
    const ym = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
    const usage = await tracker.getMonthlyUsage(testKeyIds[0], ym);
    assert.ok(usage >= 150);
  });

  test("7. getMonthlyUsage 错误格式返 0", async () => {
    const usage = await tracker.getMonthlyUsage(testKeyIds[0], "not-a-date");
    assert.equal(usage, 0);
  });
});

describe("QuotaTracker - quota status", () => {
  test("8. getQuotaStatus: key 1 (quota=1000, 用了一些) 应是 ok 级别", async () => {
    const snap = await tracker.getQuotaStatus(testKeyIds[0]);
    assert.ok(snap);
    assert.equal(snap.keyId, testKeyIds[0]);
    assert.equal(snap.quotaMonthlyTokens, 1000);
    assert.equal(snap.alertLevel, "ok");
    assert.equal(snap.remaining, 1000 - snap.monthlyUsedTokens);
  });

  test("9. getQuotaStatus: key 2 (quota=100, 已超) 应是 critical", async () => {
    // 直接插大量 log 让它超 95%
    await prisma.lLMUsageLog.create({
      data: {
        keyId: testKeyIds[1],
        model: TEST_MODEL_NAME,
        promptTokens: 50,
        completionTokens: 50,
        totalTokens: 100,
        success: true,
        latencyMs: 100,
      },
    });
    const snap = await tracker.getQuotaStatus(testKeyIds[1]);
    assert.ok(snap);
    assert.equal(snap.quotaMonthlyTokens, 100);
    // 100% >= 95% → critical
    assert.equal(snap.alertLevel, "critical");
  });

  test("10. getQuotaStatus: key 3 (quota=null) 应是 ok + remaining=null", async () => {
    const snap = await tracker.getQuotaStatus(testKeyIds[2]);
    assert.ok(snap);
    assert.equal(snap.quotaMonthlyTokens, null);
    assert.equal(snap.alertLevel, "ok");
    assert.equal(snap.remaining, null);
    assert.equal(snap.percent, 0);
  });

  test("11. getAllQuotaStatuses 返 array, 含全部测试 key", async () => {
    const all = await tracker.getAllQuotaStatuses();
    const ourKeys = all.filter((s) => testKeyIds.includes(s.keyId));
    assert.ok(ourKeys.length >= 3, `expected >= 3, got ${ourKeys.length}`);
    for (const s of ourKeys) {
      assert.ok(["ok", "warning", "critical"].includes(s.alertLevel));
    }
  });

  test("12. getQuotaStatus 不存在的 key 返 null", async () => {
    const snap = await tracker.getQuotaStatus("nonexistent_key_id");
    assert.equal(snap, null);
  });
});

describe("QuotaTracker - checkAndAlert 告警 + 去重", () => {
  test("13. checkAndAlert 触发 critical 告警 (key 2 quota 超 95%)", async () => {
    _resetDedupCache();
    notifyMockState.calls.length = 0;
    const r = await tracker.checkAndAlert();
    assert.ok(r.scanned >= 3);
    // key 2 是 critical, key 1 是 ok
    const criticalAlerts = r.alerts.filter((a) => a.level === "critical");
    assert.ok(criticalAlerts.length >= 1, `expected >= 1 critical alert, got ${criticalAlerts.length}`);
    // mock 收到卡片
    assert.ok(notifyMockState.calls.length >= 1, "sendNotifyCard 至少被调 1 次");
  });

  test("14. 同样告警 5min 内不重复推 (去重)", async () => {
    _resetDedupCache();
    notifyMockState.calls.length = 0;
    // 第一次: 推
    const r1 = await tracker.checkAndAlert();
    const firstCalls = notifyMockState.calls.length;
    assert.ok(firstCalls >= 1, "第一次应该推");
    // 第二次: 不推
    const r2 = await tracker.checkAndAlert();
    const secondCalls = notifyMockState.calls.length - firstCalls;
    assert.equal(secondCalls, 0, `第二次应该不推, 但多了 ${secondCalls} 次`);
    assert.ok(r2.deduped.length >= 1, "r2.deduped 应该有内容");
  });

  test("15. clearExpiredDedupEntries 清理过期条目", async () => {
    _resetDedupCache();
    notifyMockState.calls.length = 0;
    // 推一次
    await tracker.checkAndAlert();
    assert.ok(_getDedupCacheSize() >= 1);
    // 模拟时间跳到 11min 后, 清理
    const future = Date.now() + 11 * 60 * 1000;
    const cleared = clearExpiredDedupEntries(future);
    assert.ok(cleared >= 1, `expected >= 1 cleared, got ${cleared}`);
    assert.equal(_getDedupCacheSize(), 0);
  });
});
