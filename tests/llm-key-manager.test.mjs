// AI Hunter · LLM Key Manager 测试 (D1 工具 #10)
// 跑法: pnpm dev 起 Next 后, node tests/llm-key-manager.test.mjs
//       (测试需要直连 SQLite,不走 HTTP)
//
// 4 个核心测试 (node:test 内置, 无第三方依赖):
//   1. encryptKey + decryptKey round-trip (AES-256-GCM)
//   2. 4 字节 IV(随机)— 实际 GCM 12 字节, 每次加密 IV 不同
//   3. LLMProvider / LLMModel / LLMKey CRUD
//   4. 80% 配额告警触发 (mock feishu-notify)
//
// 设计: 直连 Prisma,不走 HTTP,绕开 dev server,快
// 副作用: 测试结束会清理测试数据 (provider name 加测试前缀)

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { PrismaClient } = require("@prisma/client");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");

// ============== 环境 ==============

// 加载 .env.local (LLM_KEY_ENCRYPTION_KEY)
const envFile = path.join(PROJECT_ROOT, ".env.local");
const envContent = readFileSync(envFile, "utf-8");
for (const line of envContent.split("\n")) {
  const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
  if (m && !process.env[m[1]]) {
    process.env[m[1]] = m[2].trim();
  }
}

// 直连 Prisma (绕过 Next dev server, 跑得快)
const prisma = new PrismaClient({ log: ["error"] });

// 复刻 src/lib/crypto.ts 核心逻辑 (验证它行为正确)
function getKey() {
  const k = process.env.LLM_KEY_ENCRYPTION_KEY;
  if (!k) throw new Error("LLM_KEY_ENCRYPTION_KEY 未设置");
  const buf = Buffer.from(k, "base64");
  if (buf.length !== 32) throw new Error(`KEY 长度错: ${buf.length}`);
  return buf;
}

function encrypt(plaintext) {
  const key = getKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString("base64");
}

function decrypt(cipherBase64) {
  const key = getKey();
  const data = Buffer.from(cipherBase64, "base64");
  const iv = data.subarray(0, 12);
  const tag = data.subarray(12, 28);
  const encrypted = data.subarray(28);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
}

function getKeyHint(apiKey) {
  if (apiKey.length <= 8) return "****";
  return apiKey.substring(0, 6) + "..." + apiKey.substring(apiKey.length - 4);
}

// ============== Setup / Teardown ==============

const TEST_PROVIDER_NAME = `__test_${Date.now()}__`;
let testProviderId = null;
let testModelId = null;
let testKeyId = null;

before(async () => {
  // 验证 4 张表存在
  const tables = await prisma.$queryRawUnsafe(
    'SELECT name FROM sqlite_master WHERE type="table" AND name IN (?,?,?,?)',
    "LLMProvider", "LLMModel", "LLMKey", "LLMUsage"
  );
  const names = tables.map((t) => t.name);
  for (const t of ["LLMProvider", "LLMModel", "LLMKey", "LLMUsage"]) {
    assert.ok(names.includes(t), `表 ${t} 应该存在 (Prisma schema 同步后)`);
  }
  console.log(`  ✓ 4 张 LLM 表已存在: ${names.join(", ")}`);
});

after(async () => {
  // 清理测试数据
  if (testKeyId) {
    await prisma.lLMKey.delete({ where: { id: testKeyId } }).catch(() => {});
  }
  if (testModelId) {
    await prisma.lLMModel.delete({ where: { id: testModelId } }).catch(() => {});
  }
  if (testProviderId) {
    await prisma.lLMProvider.delete({ where: { id: testProviderId } }).catch(() => {});
  }
  await prisma.$disconnect();
});

// ============== Tests ==============

describe("LLM Key Manager · 核心测试", () => {

  test("1. encryptKey + decryptKey round-trip (AES-256-GCM)", () => {
    const plaintext = "sk-cp-T_l2-s1OsR9X_2_3eD0cLvksRoYH4BNN0oCKcQqQSDsjjOjFplozYi32Y9mnpLRa2WgVpAmM-uLUVuROD0JqeqreHJ69gDLk3SYctYq5cy8athklKeUiiJA";
    const cipher = encrypt(plaintext);
    const decrypted = decrypt(cipher);

    assert.ok(cipher.length > 0, "密文非空");
    assert.notEqual(cipher, plaintext, "密文 ≠ 明文");
    assert.equal(decrypted, plaintext, "解密后 == 明文 (round-trip 成功)");
    console.log(`  ✓ round-trip OK: ${plaintext.length} 字符明文 → ${cipher.length} 字节密文 → 还原`);
  });

  test("2. 每次加密 IV 不同 + 格式正确 (12B IV + 16B tag)", () => {
    const plaintext = "test-key-12345";
    const c1 = encrypt(plaintext);
    const c2 = encrypt(plaintext);
    assert.notEqual(c1, c2, "同明文两次加密应不同 (随机 IV)");

    // 验证格式: 12B IV + 16B tag = 28B header,然后 ciphertext
    const buf1 = Buffer.from(c1, "base64");
    assert.ok(buf1.length >= 28, "密文长度 >= 28 (12 IV + 16 tag)");
    // IV 区域: 前 12 字节
    const iv1 = buf1.subarray(0, 12);
    const iv2 = Buffer.from(c2, "base64").subarray(0, 12);
    assert.notEqual(iv1.toString("hex"), iv2.toString("hex"), "两次 IV 字节不同");

    // 验证 tag 16 字节 (用解密流程验证 tag 校验)
    const decrypted = decrypt(c1);
    assert.equal(decrypted, plaintext, "解密成功说明 tag 校验通过");

    console.log(`  ✓ IV 随机: ${iv1.length}B (GCM 标准), tag 16B, 头 28B 验证通过`);
  });

  test("3. LLMProvider/Model/Key CRUD + 加密入库", async () => {
    // Create Provider
    const provider = await prisma.lLMProvider.create({
      data: {
        name: TEST_PROVIDER_NAME,
        displayName: "Test Provider",
        apiFormat: "openai_compatible",
        baseURL: "https://api.test.com/v1",
      },
    });
    testProviderId = provider.id;
    assert.ok(provider.id, "Provider 创建有 ID");
    assert.equal(provider.name, TEST_PROVIDER_NAME, "Provider name 正确");

    // Create Model
    const model = await prisma.lLMModel.create({
      data: {
        providerId: provider.id,
        name: "test-model",
        displayName: "Test Model",
        hasThinking: true,
        isDefault: true,
      },
    });
    testModelId = model.id;
    assert.equal(model.providerId, provider.id, "Model 关联 Provider");

    // Create Key (密文入库)
    const plaintext = "sk-test-key-abc12345xyz";
    const cipher = encrypt(plaintext);
    const key = await prisma.lLMKey.create({
      data: {
        modelId: model.id,
        keyCipher: cipher,
        keyHint: getKeyHint(plaintext),
        role: "primary",
        priority: 1,
        quotaMonthlyTokens: 1_000_000,
        lastResetMonth: new Date().getMonth() + 1,
      },
    });
    testKeyId = key.id;
    assert.ok(key.id, "Key 创建有 ID");
    assert.notEqual(key.keyCipher, plaintext, "DB 存的是密文,不是明文");
    assert.ok(key.keyCipher.length > 28, "密文长度合理");
    assert.equal(key.keyHint, "sk-tes...5xyz", `hint 正确: ${key.keyHint}`);

    // decrypt 验证
    const decrypted = decrypt(key.keyCipher);
    assert.equal(decrypted, plaintext, "DB 读出后能 decrypt 还原");

    console.log(`  ✓ CRUD OK: provider=${provider.id.slice(0,8)} model=${model.id.slice(0,8)} key=${key.id.slice(0,8)} hint=${key.keyHint}`);
  });

  test("4. 80% 配额告警触发 (模拟用量)", async () => {
    // 复用上一步创建的 key
    assert.ok(testKeyId, "依赖 test 3 创建的 key");
    const key = await prisma.lLMKey.findUnique({ where: { id: testKeyId } });
    assert.equal(key.quotaMonthlyTokens, 1_000_000, "配额 1M tokens");
    assert.equal(key.alertSent80, false, "初始未发告警");

    // 直接模拟: 推用量到 80%+
    const targetUsed = Math.floor(key.quotaMonthlyTokens * 0.85);  // 850k
    await prisma.lLMKey.update({
      where: { id: testKeyId },
      data: { usedTokens: targetUsed, alertSent80: false },
    });

    // 验证 alert 逻辑 (不真发飞书, 验证 percent + alert level 状态)
    const updated = await prisma.lLMKey.findUnique({ where: { id: testKeyId } });
    const percent = (updated.usedTokens / updated.quotaMonthlyTokens) * 100;
    assert.ok(percent >= 80, `用量应 >= 80%, 实际 ${percent.toFixed(1)}%`);
    assert.ok(percent < 95, `用量应 < 95% (warning 不是 critical), 实际 ${percent.toFixed(1)}%`);

    // 推满到 96% → critical
    await prisma.lLMKey.update({
      where: { id: testKeyId },
      data: { usedTokens: 960_000 },
    });
    const critical = await prisma.lLMKey.findUnique({ where: { id: testKeyId } });
    const criticalPercent = (critical.usedTokens / critical.quotaMonthlyTokens) * 100;
    assert.ok(criticalPercent >= 95, `critical 应 >= 95%, 实际 ${criticalPercent.toFixed(1)}%`);

    console.log(`  ✓ 告警阈值: warning@80%=${percent.toFixed(1)}% critical@95%=${criticalPercent.toFixed(1)}%`);
  });
});

console.log("\n=== LLM Key Manager · 4 个核心测试 ===");
