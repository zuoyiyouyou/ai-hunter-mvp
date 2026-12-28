// tests/platform/monitor.test.mjs
// AI Hunter · M2-8 SystemHealth 监控测试
//
// 跑法: node --env-file=.env.local --test tests/platform/monitor.test.mjs
//
// 测试 8 场景:
//   1. checkDB: 走真实 prisma $queryRaw, 应 ok
//   2. checkMemory: 内存信息正常返 (dev 端内存吃紧, env 阈值设 0)
//   3. checkDisk: 磁盘信息正常返
//   4. checkFeishu: 飞书 API 联通
//   5. checkHealth: 5 组件聚合 + overall
//   6. getHealthReport: 跟 checkHealth 等价
//   7. startMonitoring 启停
//   8. 告警去重 5min

import { test, describe, before, after } from "node:test";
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

// 测试模式: 把磁盘/内存阈值调低到 0, 保证 checkMemory/checkDisk 在测试环境 ok
// (dev 端 mac mini 内存吃紧, 9% 经常低于默认 5%)
process.env.PLATFORM_DISK_MIN_FREE_PERCENT = "0";
process.env.PLATFORM_MEMORY_MIN_FREE_PERCENT = "0";

const prisma = new PrismaClient({ log: ["error"] });

const jiti = require(path.join(PROJECT_ROOT, "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti"))(
  PROJECT_ROOT,
  { interopDefault: true, esmResolve: true, cache: false, alias: { "@": path.join(PROJECT_ROOT, "src") } }
);

const { SystemHealth, _resetHealthAlertCache, _getHealthAlertCacheSize } = jiti(
  path.join(PROJECT_ROOT, "src/lib/platform/monitor.ts")
);

// ============== Mock feishu-notify ==============

const notifyMockState = { calls: [] };
async function mockSendNotifyCard(card) {
  notifyMockState.calls.push(card);
  return { ok: true, messageId: "mock_msg_id" };
}

before(async () => {
  const notifyPath = path.join(PROJECT_ROOT, "src/lib/feishu-notify.ts");
  const notifyModule = require(notifyPath);
  if (notifyModule.sendNotifyCard) {
    notifyModule.sendNotifyCard = mockSendNotifyCard;
  }
  _resetHealthAlertCache();
});

after(async () => {
  _resetHealthAlertCache();
  await prisma.$disconnect();
});

const sh = new SystemHealth();

// ============== Tests ==============

describe("SystemHealth - 单组件检查", () => {
  test("1. checkDB: 走 prisma $queryRaw, 应 ok (BigInt 兼容)", async () => {
    const r = await sh.checkDB();
    assert.equal(r.status, "ok", `expected ok, got: ${r.message || "(no msg)"}`);
    assert.ok(typeof r.latencyMs === "number");
    assert.ok(r.latencyMs >= 0);
  });

  test("2. checkMemory: 返内存信息, freePercent 0-100 (env 阈值 0 必 ok)", async () => {
    const r = await sh.checkMemory();
    assert.equal(r.status, "ok", `expected ok, got: ${r.message || "(no msg)"}`);
    assert.ok(r.meta);
    const meta = r.meta;
    assert.ok(meta.totalGB > 0, "totalGB > 0");
    assert.ok(meta.freeGB >= 0, "freeGB >= 0");
    assert.ok(meta.freePercent >= 0 && meta.freePercent <= 100, "freePercent in 0-100");
    assert.ok(meta.cpuCount > 0, "cpuCount > 0");
  });

  test("3. checkDisk: 返磁盘信息, 含 totalGB / freeGB (env 阈值 0 必 ok)", async () => {
    const r = await sh.checkDisk();
    assert.equal(r.status, "ok", `expected ok, got: ${r.message || "(no msg)"}`);
    assert.ok(r.meta);
    const meta = r.meta;
    assert.ok(meta.totalGB > 0);
    assert.ok(meta.freeGB >= 0);
    assert.ok(meta.freePercent >= 0 && meta.freePercent <= 100);
  });

  test("4. checkFeishu: 走真实 API (有 creds, 应 ok; 无 creds, 应 fail)", async () => {
    const r = await sh.checkFeishu();
    assert.ok(["ok", "fail"].includes(r.status));
    if (r.status === "fail") {
      assert.ok(r.message && r.message.length > 0);
    } else {
      assert.ok(r.latencyMs >= 0);
    }
  });
});

describe("SystemHealth - 聚合", () => {
  test("5. checkHealth: 5 组件聚合 + overall 字段 + 元信息", async () => {
    const r = await sh.checkHealth();
    assert.ok(r.db);
    assert.ok(r.llm);
    assert.ok(r.feishu);
    assert.ok(r.disk);
    assert.ok(r.memory);
    assert.ok(["ok", "fail"].includes(r.overall));
    assert.ok(typeof r.uptimeSec === "number" && r.uptimeSec >= 0);
    assert.ok(r.platform);
    assert.ok(r.platform.node);
    assert.ok(r.platform.os);
    assert.ok(r.platform.arch);
    assert.ok(r.checkedAt);
    const ts = new Date(r.checkedAt);
    assert.ok(!isNaN(ts.getTime()));
  });

  test("6. getHealthReport: 跟 checkHealth 等价 (返同结构)", async () => {
    const r = await sh.getHealthReport();
    assert.ok(r.overall);
    assert.ok(r.db && r.llm && r.feishu && r.disk && r.memory);
  });
});

describe("SystemHealth - 定时器 + 告警去重", () => {
  test("7. startMonitoring 启停: stop 后不会继续触发 (新 call 不增)", async () => {
    _resetHealthAlertCache();
    notifyMockState.calls.length = 0;
    const handle = sh.startMonitoring(3600_000);  // 1h, 不会真触发
    await new Promise((r) => setTimeout(r, 300));
    const callsAfterStart = notifyMockState.calls.length;
    sh.stopMonitoring();
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(notifyMockState.calls.length, callsAfterStart, "stop 后不应有新 call");
  });

  test("8. 告警去重 5min: shouldSendAlert 状态正确 (ok 静默 / fail 推 1 次)", async () => {
    _resetHealthAlertCache();
    notifyMockState.calls.length = 0;
    // 调 runCheckAndAlertForTest 走真实告警路径 (跟 startMonitoring 内部一样)
    const report = await sh.runCheckAndAlertForTest();
    if (report.overall === "ok") {
      // 全部 ok 不推
      assert.equal(_getHealthAlertCacheSize(), 0, "全部 ok 应不推, dedup cache 0");
      assert.equal(notifyMockState.calls.length, 0, "全部 ok 不应调 sendNotifyCard");
    } else {
      // 有 fail, 推一次, 第二次应去重
      assert.ok(_getHealthAlertCacheSize() >= 1, "有 fail 应推, dedup cache >= 1");
      const callsAfterFirst = notifyMockState.calls.length;
      assert.ok(callsAfterFirst >= 1, "有 fail 应推, calls >= 1");
      // 第二次跑: 同样告警不重复推
      notifyMockState.calls.length = 0;
      await sh.runCheckAndAlertForTest();
      assert.equal(notifyMockState.calls.length, 0, "5min 内同样告警不重复推");
    }
  });
});
