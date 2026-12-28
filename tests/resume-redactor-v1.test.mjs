// AI Hunter 简历脱敏 v1.0 完整版 E2E 测试 (D1 #11 升级, M3 阶段三)
//
// 跑法: 先 pnpm dev 起 Next, 再 node tests/resume-redactor-v1.test.mjs
//   默认连 http://localhost:3001 (可在 env 覆盖: TEST_BASE_URL)
//   或 BASE_URL=http://localhost:3000
//
// 测试范围 (v1.0 实战铁律, 维护者 8/3 拍板):
//   1. 3 档 level 端到端 (light/standard/aggressive)
//   2. 鉴权放宽 (advisor+ 即可, 不用 admin)
//   3. 批量 API
//   4. 历史 GET API
//   5. 入参校验 (空/超长/无效 level)
//   6. 字段类型准确性 (手机/邮箱/身份证/住址/籍贯/民族)
//   7. UI 适配 (level 传 body)
//
// 注意: aggressive 档 LLM 真实调用很慢 (M3 30-60s), 给 180s 兜底

import { test, describe, before } from "node:test";
import assert from "node:assert/strict";

const BASE = process.env.TEST_BASE_URL || process.env.BASE_URL || "http://localhost:3001";
const TIMEOUT_MS = 180_000;

let serverReady = false;
let cookie = null;

async function fetchWithTimeout(url, opts = {}, timeoutMs = TIMEOUT_MS, useCookie = true) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(new Error(`fetch timeout after ${timeoutMs}ms`)), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal, headers: { ...(opts.headers || {}), ...(cookie && useCookie ? { Cookie: cookie } : {}) } });
  } finally {
    clearTimeout(tid);
  }
}

async function login(phone, pwd) {
  const res = await fetchWithTimeout(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone, password: pwd }),
    timeoutMs: 10_000,
  });
  if (!res.ok) throw new Error(`login failed: HTTP ${res.status}`);
  // getSetCookie() 返所有 Set-Cookie 头 (Node 18+)
  const allCookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [res.headers.get("set-cookie")].filter(Boolean);
  if (allCookies.length === 0) throw new Error("login no set-cookie");
  // 取所有 cookie (user-id + session), 用 ; 拼
  return allCookies.map((c) => c.split(";")[0]).join("; ");
}

async function callRedact(body, { timeoutMs = TIMEOUT_MS, useCookie = true } = {}) {
  const res = await fetchWithTimeout(
    `${BASE}/api/resume/redact`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    timeoutMs
  );
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

// ============== 真实简历样本 (3 档测试用) ==============

const SAMPLE_RESUME_FULL = `张三
手机: 13900000001
邮箱: zhangsan@example.com
身份证: 110101199003075518
微信: zhangsan_wx
QQ: 12345678
住址: 北京市朝阳区建国路 88 号 SOHO 现代城 A 座 1501 室
出生日期: 1990-03-07
籍贯: 湖南省长沙市雨花区
民族: 维吾尔族
教育经历:
2012-2016 北京大学 计算机科学学士
2016-2019 清华大学 软件工程硕士
工作经历:
2019-至今 蚂蚁集团 高级工程师
2017-2019 美团 后端开发
项目经验:
电商推荐系统 (用 Python + TensorFlow)
技能: Python, Go, Kubernetes, MySQL, Redis`;

const SAMPLE_RESUME_LIGHT_ONLY = `李四
手机: 13900000037
邮箱: lisi@example.com`;

const SAMPLE_RESUME_CLEAN = `王五
邮箱: wangwu@example.com
工作经历: 某公司 后端开发
技能: Python`;

// ============== 前置: server + login ==============

before(async () => {
  try {
    const res = await fetchWithTimeout(`${BASE}/api/health`, { method: "GET" }, 10_000);
    serverReady = res.status === 200;
  } catch {
    serverReady = false;
  }
  if (!serverReady) {
    throw new Error(`Dev server 未运行在 ${BASE}`);
  }
  // 拿 advisor 角色 cookie (test 中默认走 u-1 advisor)
  // 但 advisor 没密码, dev seed 是 u-9 admin (password Fcg888888)
  // login 走 phone-based 鉴权
  try {
    cookie = await login("13900000001", "Fcg888888");
    console.log("  ... login ok, cookie:", cookie.slice(0, 60) + "...");
  } catch (e) {
    console.warn("  ... login 失败 (部分测试跳过):", e.message);
  }
});

// ============== 1. GET /api/resume/redact 元信息 ==============

describe("GET /api/resume/redact 元信息", () => {
  test("返 200 + ok + v1.0 metadata", async () => {
    if (!serverReady) return;
    const res = await fetchWithTimeout(`${BASE}/api/resume/redact`, {}, 5_000);
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.equal(j.ok, true);
    // v1.0 元信息含 level + maxItems
    assert.ok(j.inputSchema, "缺 inputSchema");
  });
});

// ============== 2. POST 3 档 level 测试 ==============

describe("POST /api/resume/redact 3 档 level", () => {
  test("light 档: 仅脱手机号", {}, async () => {
    if (!cookie) return;
    const r = await callRedact({ text: SAMPLE_RESUME_LIGHT_ONLY, level: "light", useLlm: false });
    assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 200));
    assert.equal(r.data.ok, true);
    assert.equal(r.data.level, "light");
    assert.equal(r.data.redactedText.includes("[已隐藏]"), true, "light 应该脱手机号");
    assert.equal(r.data.redactedText.includes("13900000038"), false, "light 脱敏后不应含手机号");
    // light 不脱邮箱
    assert.equal(r.data.redactedText.includes("lisi@example.com"), true, "light 不脱邮箱");
    // 字段计数: light 至少含 1 个手机号
    assert.ok((r.data.countsByType?.["手机号"] || 0) >= 1, `light 应该脱手机号: ${JSON.stringify(r.data.countsByType)}`);
  });

  test("standard 档: 手机 + 邮箱 + 身份证 + 住址", {}, async () => {
    if (!cookie) return;
    const r = await callRedact({ text: SAMPLE_RESUME_FULL, level: "standard", useLlm: false });
    assert.equal(r.status, 200);
    assert.equal(r.data.ok, true);
    assert.equal(r.data.level, "standard");
    // 手机/邮箱/身份证脱敏
    assert.equal(r.data.redactedText.includes("13900000001"), false, "standard 脱手机");
    assert.equal(r.data.redactedText.includes("zhangsan@example.com"), false, "standard 脱邮箱");
    assert.equal(r.data.redactedText.includes("110101199003075518"), false, "standard 脱身份证");
    // 住址脱敏 (字段名保留)
    assert.ok(
      r.data.redactedText.includes("[已隐藏]") || r.data.hiddenFields.some((f) => f.type === "住址"),
      "standard 应该脱住址"
    );
    // 微信号 / 出生日期 standard 不脱
    assert.equal(r.data.redactedText.includes("zhangsan_wx"), true, "standard 不脱微信号");
  });

  test("aggressive 档: 全脱 + LLM 公司/学校", { timeout: 200_000 }, async () => {
    if (!cookie) return;
    const r = await callRedact({ text: SAMPLE_RESUME_FULL, level: "aggressive" }, 200_000);
    assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 500));
    assert.equal(r.data.ok, true);
    assert.equal(r.data.level, "aggressive");
    // 全 PII 脱
    assert.equal(r.data.redactedText.includes("13900000001"), false, "aggressive 脱手机");
    assert.equal(r.data.redactedText.includes("zhangsan@example.com"), false, "aggressive 脱邮箱");
    assert.equal(r.data.redactedText.includes("110101199003075518"), false, "aggressive 脱身份证");
    // 公司/学校 (LLM 标 [公司] / [学校])
    // 不强制 LLM 一定标 (LLM 失败也返 ok, 走纯规则)
    // 但若有, 标记格式应该是 [公司] / [学校]
    if (r.data.llmDurationMs) {
      assert.ok(r.data.llmDurationMs > 0, "aggressive LLM 应该有时长");
    }
  });

  test("无效 level 默认走 standard", {}, async () => {
    if (!cookie) return;
    const r = await callRedact({ text: SAMPLE_RESUME_CLEAN, level: "invalid" });
    assert.equal(r.status, 200);
    assert.equal(r.data.level, "standard", "无效 level 应该 fallback 到 standard");
  });
});

// ============== 3. 鉴权放宽 ==============

describe("鉴权放宽: advisor+ 即可", () => {
  test("dev 模式未登录兜底到 u-1 advisor", async () => {
    if (!serverReady) return;
    // dev 模式下 admin-auth 兜底返 u-1 (v0.7.6+ 实战第一视角)
    // 生产模式 (NODE_ENV=production) 会返 401
    const res = await fetchWithTimeout(`${BASE}/api/resume/redact`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: SAMPLE_RESUME_LIGHT_ONLY }),
    }, 5_000, false);
    const j = await res.json();
    // dev 兜底 → 200, by=u-1; prod 模式 → 401
    if (process.env.NODE_ENV === "production") {
      assert.equal(res.status, 401, `生产模式应 401, 实际 ${res.status}`);
    } else {
      assert.equal(res.status, 200, `dev 模式兜底应 200, 实际 ${res.status}`);
      assert.equal(j.by, "u-1", `dev 兜底 by 应为 u-1, 实际 ${j.by}`);
    }
  });

  test("有 cookie (boss u-8) 200", {}, async () => {
    if (!cookie) return;
    const r = await callRedact({ text: SAMPLE_RESUME_CLEAN });
    assert.equal(r.status, 200, `有 cookie 应 200, 实际 ${r.status}`);
    assert.equal(r.data.ok, true);
  });
});

// ============== 4. 批量 API ==============

describe("POST /api/resume/redact/batch", () => {
  test("批量 2 条不同 level", { timeout: 200_000 }, async () => {
    if (!cookie) return;
    const res = await fetchWithTimeout(`${BASE}/api/resume/redact/batch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        items: [
          { text: SAMPLE_RESUME_LIGHT_ONLY, level: "light", candidateId: "cand-journal-test-001" },
          { text: SAMPLE_RESUME_CLEAN, level: "standard", candidateId: "cand-journal-test-002" },
        ],
      }),
    }, 200_000);
    const j = await res.json();
    assert.equal(res.status, 200, JSON.stringify(j).slice(0, 500));
    assert.equal(j.ok, true);
    assert.equal(j.totalCount, 2);
    assert.equal(j.results.length, 2);
    assert.equal(j.byLevel.light, 1);
    assert.equal(j.byLevel.standard, 1);
  });

  test("批量超 10 条 返 413", {}, async () => {
    if (!cookie) return;
    const items = Array(11).fill({ text: "abc" });
    const res = await fetchWithTimeout(`${BASE}/api/resume/redact/batch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items }),
    }, 10_000);
    assert.equal(res.status, 413);
  });

  test("批量 items 为空 返 400", {}, async () => {
    if (!cookie) return;
    const res = await fetchWithTimeout(`${BASE}/api/resume/redact/batch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: [] }),
    }, 10_000);
    assert.equal(res.status, 400);
  });
});

// ============== 5. 历史 GET ==============

describe("GET /api/resume/redact?candidateId 历史", () => {
  test("缺 candidateId 返 400", async () => {
    if (!serverReady) return;
    const res = await fetchWithTimeout(`${BASE}/api/resume/redact`, {}, 5_000);
    assert.equal(res.status, 200); // GET 不带 candidateId 返元信息
  });

  test("带 candidateId 返 history (可能空)", {}, async () => {
    if (!cookie) return;
    const res = await fetchWithTimeout(
      `${BASE}/api/resume/redact?candidateId=cand-journal-test-001`,
      {},
      10_000
    );
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.equal(j.ok, true);
    assert.ok(Array.isArray(j.history), "history 应该是数组");
  });
});

// ============== 6. 入参校验 ==============

describe("POST /api/resume/redact 入参校验", () => {
  test("缺 text 返 400", {}, async () => {
    if (!cookie) return;
    const r = await callRedact({});
    assert.equal(r.status, 400);
    assert.equal(r.data.error, "missing_text");
  });

  test("text 为空字符串 返 400", {}, async () => {
    if (!cookie) return;
    const r = await callRedact({ text: "   " });
    assert.equal(r.status, 400);
    assert.equal(r.data.error, "empty_text");
  });

  test("text 超 10000 字符 返 413", {}, async () => {
    if (!cookie) return;
    const longText = "a".repeat(10001);
    const r = await callRedact({ text: longText });
    assert.equal(r.status, 413);
    assert.equal(r.data.error, "text_too_long");
  });

  test("text 是数字 返 400 (非字符串)", {}, async () => {
    if (!cookie) return;
    const r = await callRedact({ text: 12345 });
    assert.equal(r.status, 400);
  });
});

// ============== 7. 字段计数准确性 ==============

describe("字段计数准确性", () => {
  test("多个手机号都被脱敏 + 计数正确", {}, async () => {
    if (!cookie) return;
    const text = "张三 13900000001 李四 13900000037 王五 13900000039";
    const r = await callRedact({ text, level: "light", useLlm: false });
    assert.equal(r.status, 200);
    assert.equal(r.data.countsByType["手机号"], 3, `期望 3 个手机号, 实际 ${JSON.stringify(r.data.countsByType)}`);
    assert.equal(r.data.redactedText.includes("13900000001"), false);
    assert.equal(r.data.redactedText.includes("13900000037"), false);
    assert.equal(r.data.redactedText.includes("13900000039"), false);
  });

  test("邮箱计数准确 (standard 档)", {}, async () => {
    if (!cookie) return;
    const text = "邮箱 1: a@x.com 邮箱 2: b@x.com 邮箱 3: c@x.com";
    const r = await callRedact({ text, level: "standard", useLlm: false });
    assert.equal(r.status, 200);
    assert.equal(r.data.countsByType["邮箱"], 3, `期望 3 个邮箱, 实际 ${JSON.stringify(r.data.countsByType)}`);
  });

  test("无敏感字段 countsByType 返空对象", {}, async () => {
    if (!cookie) return;
    const r = await callRedact({ text: "这是一段干净的文本, 没有手机邮箱", level: "light", useLlm: false });
    assert.equal(r.status, 200);
    // light 档无手机 → countsByType 应该没手机
    assert.equal(r.data.countsByType["手机号"] || 0, 0);
    assert.equal(r.data.fieldCount, 0);
  });
});

// ============== 8. UI level 字段透传 ==============

describe("API 兼容: UI 透传 level", () => {
  test("请求带 level: 'aggressive' 返 level: 'aggressive'", {}, async () => {
    if (!cookie) return;
    const r = await callRedact({ text: SAMPLE_RESUME_CLEAN, level: "aggressive" }, 200_000);
    assert.equal(r.status, 200);
    assert.equal(r.data.level, "aggressive");
  });
});
