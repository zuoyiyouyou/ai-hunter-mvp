// AI Hunter · 工具 #8 加模块 测试 (D1 P1 v1.1 — 候选人跟进话术)
// 跑法: 先 pnpm dev 起 Next, 再 node tests/follow-up-scripts.test.mjs
//   默认连 http://localhost:3001 (TEST_BASE_URL / BASE_URL 覆盖)
//
// 覆盖 (8 个 case, 含 LLM):
//   1) GET /api/post-hire/script 探活 (200 + scenarios 列表)
//   2) 入参校验: 无效 scenario → 400
//   3) 入参校验: 缺 candidateName → 400
//   4) 入参校验: 缺 monthsEmployed → 400
//   5) 关怀维系 (入职 0.5 月) - HTTP 200 + 短话术 + 标签正确
//   6) 进展推进 (入职 1 月) - HTTP 200 + 标签
//   7) 临门促成 (入职 2 月) - HTTP 200 + 标签
//   8) 离职挽回 (入职 3 月) - HTTP 200 + 标签
//   9) 内部推荐 (入职 12 月) - HTTP 200 + 标签
//
// 用 node:test 内置, 无需第三方依赖
//
// 2026-11-26 修复 (401 而不是 200):
//   - 原来只带 x-user-id 裸 header: middleware 只认 cookie → /api/post-hire/script 直接 401
//     (而且 route 里鉴权在入参校验之前, 没登录时 400 用例也会变 401)
//   - 修法: 先调 /api/auth/login 拿 HMAC session cookie, 之后所有请求都带上

import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import { scryptSync, randomBytes } from "node:crypto";
import { join } from "node:path";

const BASE = process.env.TEST_BASE_URL || process.env.BASE_URL || "http://localhost:3001";
const FETCH_TIMEOUT_MS = 90_000; // 单条 LLM, 90s 兜底

// ============================================================================
//  本地测试账号 (只写本地 prisma/dev.db, 绝不碰生产库)
// ============================================================================

const ROOT = join(import.meta.dirname, "..");
const LOCAL_DB_PATH = process.env.TEST_DB_PATH || join(ROOT, "prisma", "dev.db");
// prisma client 只连本地 dev.db (强制, 不受外部 DATABASE_URL 影响)
process.env.DATABASE_URL = `file:${LOCAL_DB_PATH}`;

const TEST_PASSWORD = "Sun123456";

/** 与 src/lib/auth.ts hashPassword 参数完全一致 (scrypt N=16384 r=8 p=1 maxmem=64MB + 16B salt) */
function hashPasswordLocal(plain) {
  const salt = randomBytes(16);
  const hash = scryptSync(plain, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `$scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

/** 幂等 upsert 一个能登录的本地测试账号 (只写本地 prisma/dev.db) */
async function ensureTestAccount({ id, phone, name, role }) {
  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient();
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        await prisma.user.upsert({
          where: { id },
          update: { phone, passwordHash: hashPasswordLocal(TEST_PASSWORD), mustChangePassword: false },
          create: {
            id, phone, name, role,
            passwordHash: hashPasswordLocal(TEST_PASSWORD),
            mustChangePassword: false,
            email: `hotfix_${phone}@test.local`,
            workspaceId: "ws-default-001",
          },
        });
        return;
      } catch (e) {
        if (attempt >= 5) throw e;
        await new Promise((r) => setTimeout(r, 300));
      }
    }
  } finally {
    await prisma.$disconnect();
  }
}

// admin (u-9, phone 13900000001) — role → session 身份映射见 src/app/api/auth/login/route.ts
const ADMIN_ACCOUNT = { id: "u-9", phone: "13900000001", name: "张伟", role: "admin" };

/** 登录拿 session cookie (ai-hunter-user-id + ai-hunter-session) */
async function loginCookie(account, password = TEST_PASSWORD) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: account.phone, password }),
  });
  if (res.status !== 200) {
    const body = await res.text().catch(() => "");
    throw new Error(`login failed: HTTP ${res.status} ${body.slice(0, 200)}`);
  }
  const all = typeof res.headers.getSetCookie === "function"
    ? res.headers.getSetCookie()
    : [res.headers.get("set-cookie")].filter(Boolean);
  const jar = new Map();
  for (const sc of all) {
    const pair = sc.split(";")[0];
    const idx = pair.indexOf("=");
    if (idx < 0) continue;
    jar.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
  }
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

let ADMIN_COOKIE = "";
// Admin 鉴权 (script API 要求 admin 角色): session cookie (必需, middleware 只认 cookie)
// + x-user-id 裸 header 保留兼容 (dev 模式生效, 优先级低于 session token)
const ADMIN_HEADERS = () => ({
  "x-user-id": "u-9",
  "Content-Type": "application/json",
  ...(ADMIN_COOKIE ? { cookie: ADMIN_COOKIE } : {}),
});

// ============== HTTP 工具 ==============

async function fetchJson(path, opts = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${BASE}${path}`, { ...opts, signal: ctrl.signal });
    const ct = res.headers.get("content-type") || "";
    const body = ct.includes("application/json") ? await res.json() : await res.text();
    return { status: res.status, body };
  } finally {
    clearTimeout(timer);
  }
}

// ============== 测试 ==============

before(async () => {
  await ensureTestAccount(ADMIN_ACCOUNT);
  ADMIN_COOKIE = await loginCookie(ADMIN_ACCOUNT);
});

describe("GET /api/post-hire/script (探活)", () => {
  test("返回 status=ok + 5 场景列表", async () => {
    const { status, body } = await fetchJson("/api/post-hire/script", { headers: ADMIN_HEADERS() }, 10_000);
    assert.equal(status, 200);
    assert.equal(body.status, "ok");
    assert.equal(body.tool, "post-hire-script");
    assert.equal(body.scenarios.length, 5);
    const keys = body.scenarios.map((s) => s.key);
    assert.deepEqual(keys, ["care", "progress", "close", "retain", "referral"]);
  });
});

describe("POST /api/post-hire/script 入参校验 (不走 LLM)", () => {
  test("无效 scenario → 400 invalid_scenario", async () => {
    const { status, body } = await fetchJson("/api/post-hire/script", {
      method: "POST",
      headers: ADMIN_HEADERS(),
      body: JSON.stringify({
        candidateName: "测试", position: "工程师", monthsEmployed: 1, scenario: "wrong",
      }),
    });
    assert.equal(status, 400);
    assert.equal(body.error, "invalid_scenario");
  });

  test("缺 candidateName → 400 missing_field", async () => {
    const { status, body } = await fetchJson("/api/post-hire/script", {
      method: "POST",
      headers: ADMIN_HEADERS(),
      body: JSON.stringify({ position: "工程师", monthsEmployed: 1, scenario: "care" }),
    });
    assert.equal(status, 400);
    assert.equal(body.error, "missing_field");
  });

  test("缺 monthsEmployed → 400 invalid_months", async () => {
    const { status, body } = await fetchJson("/api/post-hire/script", {
      method: "POST",
      headers: ADMIN_HEADERS(),
      body: JSON.stringify({ candidateName: "测试", position: "工程师", scenario: "care" }),
    });
    assert.equal(status, 400);
    assert.equal(body.error, "invalid_months");
  });
});

describe("POST /api/post-hire/script 5 大场景 (走 LLM)", () => {
  const cases = [
    { scenario: "care",     label: "关怀维系", months: 0.5, status: "已入职",     name: "张跳跳", position: "高级工程师" },
    { scenario: "progress", label: "进展推进", months: 1,   status: "试用期中",   name: "李四",   position: "产品经理" },
    { scenario: "close",    label: "临门促成", months: 2,   status: "试用期中",   name: "王五",   position: "销售经理" },
    { scenario: "retain",   label: "离职挽回", months: 3,   status: "已转正",     name: "赵六",   position: "运营" },
    { scenario: "referral", label: "内部推荐", months: 12,  status: "已转正",     name: "孙七",   position: "前端" },
  ];

  for (const c of cases) {
    test(`${c.scenario} (${c.label}) — 入职 ${c.months} 月`, async () => {
      const { status, body } = await fetchJson("/api/post-hire/script", {
        method: "POST",
        headers: ADMIN_HEADERS(),
        body: JSON.stringify({
          candidateName: c.name,
          position: c.position,
          monthsEmployed: c.months,
          status: c.status,
          scenario: c.scenario,
        }),
      });

      // 1) HTTP 200
      assert.equal(status, 200, `${c.scenario}: 期望 200, 实际 ${status} body=${JSON.stringify(body).slice(0, 200)}`);
      assert.equal(body.ok, true);
      assert.equal(body.scenario, c.scenario);
      assert.equal(body.scenarioLabel, c.label);

      // 2) script 字段非空
      assert.ok(typeof body.script === "string", "script 应是 string");
      assert.ok(body.script.length > 0, "script 不应为空");

      // 3) 话术长度合理 (中文字符按 1 字算,标点也算)
      assert.ok(body.script.length <= 300, `话术应 <= 300 字,实际 ${body.script.length}: ${body.script}`);

      // 4) 不应有 AI 痕迹
      assert.ok(!body.script.includes("作为您的"), "不应有 '作为您的' AI 痕迹");
      assert.ok(!body.script.includes("希望对您有所帮助"), "不应有 '希望对您有所帮助'");
      assert.ok(!body.script.includes("Dear"), "不应有 'Dear' 邮件式开头");
      assert.ok(!body.script.includes("<think>"), "不应有 <think> 标签");

      // 5) 模型标识
      assert.ok(body.model && body.model.length > 0, "model 应有值");

      console.log(`  ✓ [${c.scenario}] ${body.script.slice(0, 60)}...`);
    });
  }
});
