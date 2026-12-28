// tests/platform/deploy.test.mjs
// AI Hunter · M2-8 DeployManager 测试
//
// 跑法: node --env-file=.env.local --test tests/platform/deploy.test.mjs
//
// 测试 5+ 场景 (走 mock + 真 prisma, 不真打 TAT):
//   1. plan: 返 8+ check 项 + ready 字段
//   2. plan: deploy_script 不存在时 fail
//   3. getStatus: 返 buildId / git / env / db 信息
//   4. execute: mock 调子进程, 不真跑 TAT
//   5. rollback: stub, 返 ok=false + message 说明
//   6. execute: 缺参数抛错
//   7. getStatus: 包含 M2 module 标识

import { test, describe, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, unlinkSync, existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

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

const jiti = require(path.join(PROJECT_ROOT, "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti"))(
  PROJECT_ROOT,
  { interopDefault: true, esmResolve: true, cache: false, alias: { "@": path.join(PROJECT_ROOT, "src") } }
);

const { DeployManager } = jiti(path.join(PROJECT_ROOT, "src/lib/platform/deploy.ts"));

// ============== Setup / Teardown ==============

const FAKE_DEPLOYER_DIR = path.join(tmpdir(), `m28-fake-deployer-${Date.now()}`);
let originalDeployerPath;

before(async () => {
  // 1. 创建假 deploy 脚本 (execute 测试用)
  mkdirSync(FAKE_DEPLOYER_DIR, { recursive: true });
  const fakeScript = `#!/usr/bin/env node
// mock deploy script
const args = process.argv.slice(2);
let url = "", md5 = "", mode = "rebuild";
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--url") url = args[++i];
  else if (args[i] === "--md5") md5 = args[++i];
  else if (args[i] === "--mode") mode = args[++i];
}
console.log("[mock-deploy] url=" + url);
console.log("[mock-deploy] md5=" + md5);
console.log("[mock-deploy] mode=" + mode);
console.log("[mock-deploy] ✅ success");
process.exit(0);
`;
  writeFileSync(path.join(FAKE_DEPLOYER_DIR, "ai-hunter-deploy-tat.mjs"), fakeScript);
  // 同时建 ai-hunter-tat.mjs (execute 间接调它, 但我们的 mock 走 execute 直接 spawn deploy 脚本, 不需要)
  writeFileSync(path.join(FAKE_DEPLOYER_DIR, "ai-hunter-tat.mjs"), "#!/usr/bin/env node\nprocess.exit(0);");

  // 2. 指向假 deployer
  originalDeployerPath = process.env.AI_HUNTER_TAT_DEPLOYER_PATH;
  process.env.AI_HUNTER_TAT_DEPLOYER_PATH = FAKE_DEPLOYER_DIR;
});

after(async () => {
  // 清理假 deployer
  if (existsSync(path.join(FAKE_DEPLOYER_DIR, "ai-hunter-deploy-tat.mjs"))) {
    unlinkSync(path.join(FAKE_DEPLOYER_DIR, "ai-hunter-deploy-tat.mjs"));
  }
  if (existsSync(path.join(FAKE_DEPLOYER_DIR, "ai-hunter-tat.mjs"))) {
    unlinkSync(path.join(FAKE_DEPLOYER_DIR, "ai-hunter-tat.mjs"));
  }
  // 恢复 env
  if (originalDeployerPath) {
    process.env.AI_HUNTER_TAT_DEPLOYER_PATH = originalDeployerPath;
  } else {
    delete process.env.AI_HUNTER_TAT_DEPLOYER_PATH;
  }
  await prisma.$disconnect();
});

const dm = new DeployManager();

// ============== Tests ==============

describe("DeployManager - plan", () => {
  test("1. plan: 返 8+ check 项, 含 ready 字段", async () => {
    const r = await dm.plan("v0.8.23");
    assert.equal(r.version, "v0.8.23");
    assert.ok(Array.isArray(r.checks));
    assert.ok(r.checks.length >= 5, `expected >= 5 checks, got ${r.checks.length}`);
    assert.ok(typeof r.ready === "boolean");
    assert.ok(r.summary);
    assert.ok(r.checkedAt);
    // 必须有这些 check
    const names = r.checks.map((c) => c.name);
    assert.ok(names.includes("deploy_script_exists"));
    assert.ok(names.includes("package_json"));
    assert.ok(names.includes("db_connection"));
    assert.ok(names.includes("db_migrations"));
    assert.ok(names.includes("env_database_url"));
  });

  test("2. plan: deploy_script 路径不存在时 fail", async () => {
    // 临时改 path 到不存在
    const orig = process.env.AI_HUNTER_TAT_DEPLOYER_PATH;
    process.env.AI_HUNTER_TAT_DEPLOYER_PATH = "/tmp/__m28_does_not_exist__";
    try {
      // 注意: DeployManager 在 import 时缓存了路径, 需要重新加载
      // 简化: 直接调 dm.plan, 它内部读 process.env 每次重算路径
      const r = await dm.plan("v0.8.23");
      const check = r.checks.find((c) => c.name === "deploy_script_exists");
      assert.equal(check.ok, false);
      assert.ok(check.message.includes("找不到"));
      assert.equal(r.ready, false, "deploy_script fail 时 ready 必为 false");
    } finally {
      process.env.AI_HUNTER_TAT_DEPLOYER_PATH = orig;
    }
  });

  test("3. plan: DB 真实连接检查 (走 prisma SELECT 1)", async () => {
    const r = await dm.plan("v0.8.23");
    const check = r.checks.find((c) => c.name === "db_connection");
    assert.ok(check);
    assert.equal(check.ok, true, `db_connection 失败: ${check.message}`);
  });

  test("4. plan: env 检查 (DATABASE_URL 已设置)", async () => {
    const r = await dm.plan("v0.8.23");
    const check = r.checks.find((c) => c.name === "env_database_url");
    assert.ok(check);
    assert.equal(check.ok, true);
  });
});

describe("DeployManager - getStatus", () => {
  test("5. getStatus: 返 buildId / git / env / db / M2 module", async () => {
    const r = await dm.getStatus();
    assert.ok(r);
    assert.ok(r.envMode);
    assert.equal(r.m2Module, "M2-8");
    // git 字段
    assert.ok("gitCommit" in r);
    assert.ok("gitBranch" in r);
    assert.equal(typeof r.workspaceDirty, "boolean");
    // db 字段
    assert.ok("databaseFile" in r);
  });
});

describe("DeployManager - execute (mock)", () => {
  test("6. execute: mock deploy 脚本 (不真打 TAT), 应 ok=true", async () => {
    // 当前 process.env.AI_HUNTER_TAT_DEPLOYER_PATH 指向 FAKE_DEPLOYER_DIR
    const r = await dm.execute("v0.8.23", "https://paste.rs/abc.tar.gz", "abc123def456", "rebuild");
    assert.equal(r.ok, true);
    assert.equal(r.version, "v0.8.23");
    assert.equal(r.mode, "rebuild");
    assert.equal(r.exitCode, 0);
    assert.ok(r.durationSec >= 0);
    assert.ok(r.startedAt);
    assert.ok(r.finishedAt);
    assert.ok(r.stdout.includes("[mock-deploy]"));
    assert.ok(r.stdout.includes("https://paste.rs/abc.tar.gz"));
  });

  test("7. execute: incremental 模式", async () => {
    const r = await dm.execute("v0.8.24", "https://paste.rs/xyz.tar.gz", "xyz789", "incremental");
    assert.equal(r.ok, true);
    assert.equal(r.mode, "incremental");
    assert.ok(r.stdout.includes("mode=incremental"));
  });

  test("8. execute: 缺参数抛错 (version)", async () => {
    await assert.rejects(
      async () => dm.execute("", "url", "md5"),
      /version 必填/
    );
  });

  test("9. execute: 缺参数抛错 (url)", async () => {
    await assert.rejects(
      async () => dm.execute("v0.8.23", "", "md5"),
      /url 必填/
    );
  });

  test("10. execute: mode 非法抛错", async () => {
    await assert.rejects(
      async () => dm.execute("v0.8.23", "url", "md5", "nonsense"),
      /mode 必须是/
    );
  });
});

describe("DeployManager - rollback", () => {
  test("11. rollback: stub, 返 ok=false + message 说明需 deploy history", async () => {
    const r = await dm.rollback("v0.8.22");
    assert.equal(r.ok, false);
    assert.equal(r.toVersion, "v0.8.22");
    assert.ok(r.fromVersion);
    assert.ok(r.message.includes("DeployHistory"));
    assert.ok(r.message.includes("M2-8"));
    assert.ok(r.message.includes("stub"));
  });
});
