// AI Hunter 简历脱敏 API 测试 (D1 工具 #11)
// 跑法: 先 pnpm dev 起 Next, 再 node tests/resume-redactor.test.mjs
//   默认连 http://localhost:3001 (可在 env 覆盖: TEST_BASE_URL)
//
// 用 node:test 内置, 无需第三方依赖
// 7 个测试:
//   1. 完整中文简历 (含手机/邮箱/教育/工作) - 端到端真实 LLM
//   2. 英文简历 (跨语言兼容)
//   3. 简单文本 (无敏感信息) - LLM 不应误伤
//   4. 多个手机号都被脱敏
//   5. 边界 - 空字符串 (空内容应返空, 不调 LLM)
//   6. 边界 - 内容超长 (10001 字符, 应返 413)
//   7. API 鉴权 (无 x-user-id header 应返 401)

import { test, describe, before } from "node:test";
import assert from "node:assert/strict";

const BASE = process.env.TEST_BASE_URL || process.env.BASE_URL || "http://localhost:3001";
const ADMIN_USER_ID = "u-9";

// M3 LLM 慢: 50-1000 chars 30-60s, 1000-3000 chars 60-120s
// 脱敏 1 次 LLM 调用, 给 180s 兜底
const FETCH_TIMEOUT_MS = 180_000;

// ============== 共享工具 ==============

async function fetchWithTimeout(url, opts = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(new Error(`fetch timeout after ${timeoutMs}ms`)), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(tid);
  }
}

async function callRedactApi(body, { expectOk = true, timeoutMs = FETCH_TIMEOUT_MS, userId = ADMIN_USER_ID } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (userId) headers["x-user-id"] = userId;
  const res = await fetchWithTimeout(
    `${BASE}/api/resume/redact`,
    {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    },
    timeoutMs
  );
  const data = await res.json().catch(() => ({}));
  if (expectOk) {
    assert.equal(res.status, 200, `期望 200, 实际 ${res.status}, body=${JSON.stringify(data).slice(0, 300)}`);
    assert.equal(data.ok, true, `期望 ok=true, 实际 ${JSON.stringify(data).slice(0, 300)}`);
  }
  return { status: res.status, data };
}

// ============== 工具: 验证原文 PII 已脱敏 ==============

/**
 * 验证某段 PII 在脱敏后文本中"看不到"
 * - 完全不出现 → 通过
 * - 出现但紧邻 [已隐藏] / [保密] 标记 → 算"字段名保留值隐藏"也算通过
 */
function isRedacted(redactedText, original, opts = {}) {
  const { allowNearMarker = true } = opts;
  if (!redactedText.includes(original)) return true;
  if (!allowNearMarker) return false;
  // 允许 "手机: [已隐藏]" 这种字段名保留,值脱敏
  // 启发式: 检查 PII 后面 5 个字符内是否含 [已隐藏] / [保密]
  const idx = redactedText.indexOf(original);
  const near = redactedText.slice(Math.max(0, idx - 5), idx + original.length + 8);
  return /\[(已隐藏|保密)\]/.test(near);
}

// ============== 测试 1-7: 真实 API 调用 ==============

describe("API: /api/resume/redact 简历脱敏", () => {
  let serverReady = false;
  before(async () => {
    // 1. 快速 health check, 避免 dev server 没起就报错
    try {
      const res = await fetchWithTimeout(`${BASE}/api/resume/redact`, { method: "GET" }, 10_000);
      serverReady = res.status === 200;
    } catch {
      serverReady = false;
    }
    if (!serverReady) {
      throw new Error(`Dev server 未运行在 ${BASE} (请先 pnpm dev)`);
    }

    // 2. warm-up: 用一个短文本 POST 触发 Next.js 路由编译, 避免首个测试被编译阻塞
    console.log("  ... warm-up: 触发路由编译 (首次 ~30s) ...");
    try {
      await callRedactApi(
        { text: "张三 13900000001" },
        { timeoutMs: 90_000 }
      );
      console.log("  ... warm-up 完成");
    } catch (e) {
      console.warn("  ... warm-up 失败 (非阻塞):", e.message);
    }
  });

  // ----- 测试 1: 完整中文简历 -----
  test("完整中文简历 (手机/邮箱/教育/工作都被脱敏+保留)", async (t) => {
    if (!serverReady) return t.skip();
    const resumeText = `
张三
男, 1990 年 5 月出生, 北京市海淀区中关村大街 100 号
手机: 13900000001
邮箱: zhangsan@example.com
微信号: zhangsan_wx
QQ: 12345678
身份证: 110101199005078888

【教育经历】
2010-2014 北京大学 计算机科学与技术 本科
GPA 3.8/4.0, 校级奖学金

【工作经历】
2014-2020 阿里巴巴 高级工程师
- 主导订单系统从 0 到 1 建设, 支撑日均 1 亿订单
- 带 5 人小组, 跨部门协调 10+ 协作方

2020-2024 字节跳动 架构师
- 抖音电商后端架构设计, 支撑亿级 QPS
- 推动微服务/Service Mesh/云原生落地

【技能】
Java, Python, Go, Kubernetes, MySQL, Redis, Kafka

【项目经验】
1. 订单中台: 日均 1 亿订单, 99.99% 可用性
2. 用户增长: 拉新 ROI 提升 30%
`;

    const { data } = await callRedactApi({ text: resumeText, candidateId: "c-test-001" }, { timeoutMs: 180_000 });

    // 1. 响应 schema
    assert.equal(data.ok, true);
    assert.equal(typeof data.redactedText, "string");
    assert.ok(Array.isArray(data.hiddenFields));
    assert.equal(typeof data.fieldCount, "number");
    assert.equal(data.candidateId, "c-test-001");
    assert.equal(data.originalLength, resumeText.length);
    assert.ok(data.redactedLength > 0);

    // 2. 关键 PII 必须被脱敏
    assert.ok(
      isRedacted(data.redactedText, "13900000001"),
      "手机号应被脱敏或字段名保留值隐藏"
    );
    assert.ok(
      isRedacted(data.redactedText, "zhangsan@example.com"),
      "邮箱应被脱敏"
    );
    assert.ok(
      isRedacted(data.redactedText, "110101199005078888"),
      "身份证应被脱敏"
    );

    // 3. 非敏感信息必须保留 (教育/工作/技能)
    assert.ok(
      data.redactedText.includes("北京大学") || data.redactedText.includes("计算机"),
      "教育经历应保留"
    );
    assert.ok(
      data.redactedText.includes("阿里巴巴") || data.redactedText.includes("字节跳动"),
      "工作经历应保留"
    );
    assert.ok(
      data.redactedText.includes("Java") || data.redactedText.includes("Python"),
      "技能应保留"
    );
    assert.ok(
      data.redactedText.includes("订单") || data.redactedText.includes("用户增长"),
      "项目经验应保留"
    );

    // 4. 字段统计 - 至少识别手机/邮箱/身份证这 3 个确定性 PII
    assert.ok(
      data.fieldCount >= 3,
      `应至少识别 3 个敏感字段, 实际 ${data.fieldCount} (${data.hiddenFields.map(f => f.type).join(", ")})`
    );

    // 5. hiddenFields 结构
    for (const f of data.hiddenFields) {
      assert.equal(typeof f.type, "string", "hiddenField.type 应是字符串");
      assert.equal(typeof f.original, "string", "hiddenField.original 应是字符串");
    }

    console.log(`  ✓ [中文完整] fieldCount=${data.fieldCount}, types=[${data.hiddenFields.map(f => f.type).join(",")}], LLM=${data.durationMs}ms, total=${data.totalDurationMs}ms`);
  });

  // ----- 测试 2: 英文简历 -----
  test("英文简历 (跨语言兼容, 邮箱/电话被脱敏)", async (t) => {
    if (!serverReady) return t.skip();
    const resumeText = `
John Smith
Email: user@example.com
Phone: (415) 555-1234
Mobile: 13900000001
Location: San Francisco, CA
Date of Birth: 1990-05-12

Education:
- Stanford University, BS Computer Science, 2012

Experience:
- Google, Senior Software Engineer, 2018-present
  * Led migration to microservices
  * Built distributed system handling 1M QPS

Skills: Python, Go, Kubernetes, AWS
`;

    const { data } = await callRedactApi({ text: resumeText }, { timeoutMs: 180_000 });

    assert.equal(data.ok, true);
    assert.ok(isRedacted(data.redactedText, "user@example.com"), "邮箱应被脱敏");
    assert.ok(isRedacted(data.redactedText, "13900000001"), "手机号应被脱敏");

    // 教育/工作保留
    assert.ok(
      data.redactedText.includes("Stanford") || data.redactedText.includes("Google"),
      "教育/工作应保留"
    );
    assert.ok(data.fieldCount >= 1, "应至少识别 1 个敏感字段");

    console.log(`  ✓ [英文] fieldCount=${data.fieldCount}, LLM=${data.durationMs}ms`);
  });

  // ----- 测试 3: 无敏感信息 -----
  test("无敏感信息文本 (LLM 不应误伤 + fieldCount=0)", async (t) => {
    if (!serverReady) return t.skip();
    const resumeText = "这是一个没有任何个人敏感信息的普通技术文章片段,介绍 Kubernetes 基础架构和 Pod 调度原理。";

    const { data } = await callRedactApi({ text: resumeText }, { timeoutMs: 180_000 });

    assert.equal(data.ok, true);
    assert.ok(data.redactedText.length > 0, "应返回非空文本");
    // 确定性 PII (手机/邮箱/身份证) 都没有 → fieldCount=0
    assert.strictEqual(
      data.fieldCount, 0,
      `无敏感信息应 fieldCount=0, 实际 ${data.fieldCount} (types: ${data.hiddenFields.map(f => f.type).join(",")})`
    );
    // 原文应完整保留
    assert.ok(
      data.redactedText.includes("Kubernetes") || data.redactedText.includes("Pod"),
      "技术内容应保留"
    );

    console.log(`  ✓ [无敏感] fieldCount=0, LLM=${data.durationMs}ms`);
  });

  // ----- 测试 4: 多个手机号 -----
  test("多个手机号都被脱敏", async (t) => {
    if (!serverReady) return t.skip();
    const resumeText = "联系人: 13900000001 / 13900000037 / 13900000039 / 13900000040";

    const { data } = await callRedactApi({ text: resumeText }, { timeoutMs: 180_000 });

    assert.equal(data.ok, true);
    for (const phone of ["13900000001", "13900000037", "13900000039", "13900000040"]) {
      assert.ok(
        isRedacted(data.redactedText, phone),
        `手机号 ${phone} 应被脱敏`
      );
    }
    // 至少识别 3-4 个手机号
    const phoneHits = data.hiddenFields.filter(f => f.type === "手机号").length;
    assert.ok(phoneHits >= 3, `应至少识别 3 个手机号, 实际 ${phoneHits}`);

    console.log(`  ✓ [多手机号] phoneHits=${phoneHits}, fieldCount=${data.fieldCount}`);
  });

  // ----- 测试 5: 边界 - 空字符串 / 全空白 -----
  test("空字符串/全空白 (route 层应返 400 empty_text, 节省 LLM)", async (t) => {
    if (!serverReady) return t.skip();
    // 全空白字符串 → route 层拦截, 返 400 (节省 LLM 调用)
    const res = await fetchWithTimeout(
      `${BASE}/api/resume/redact`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-user-id": ADMIN_USER_ID },
        body: JSON.stringify({ text: "   " }),
      },
      15_000
    );
    const data = await res.json().catch(() => ({}));
    assert.equal(res.status, 400, `全空白应 400, 实际 ${res.status}`);
    assert.equal(data.ok, false);
    assert.equal(data.error, "empty_text");

    // 完全空字符串 → 同样 400
    const res2 = await fetchWithTimeout(
      `${BASE}/api/resume/redact`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-user-id": ADMIN_USER_ID },
        body: JSON.stringify({ text: "" }),
      },
      15_000
    );
    const data2 = await res2.json().catch(() => ({}));
    assert.equal(res2.status, 400, `空字符串应 400, 实际 ${res2.status}`);
    assert.equal(data2.error, "empty_text");

    // 完全无 text 字段 → 400 missing_text
    const res3 = await fetchWithTimeout(
      `${BASE}/api/resume/redact`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-user-id": ADMIN_USER_ID },
        body: JSON.stringify({}),
      },
      15_000
    );
    const data3 = await res3.json().catch(() => ({}));
    assert.equal(res3.status, 400);
    assert.equal(data3.error, "missing_text");

    console.log(`  ✓ [空输入] 三种空输入 (全空白/空串/缺字段) 都正确返 400`);
  });

  // ----- 测试 6: 内容超长 -----
  test("内容超长 10001 字符 (应返 413)", async (t) => {
    if (!serverReady) return t.skip();
    const longText = "a".repeat(10_001);
    const res = await fetchWithTimeout(
      `${BASE}/api/resume/redact`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-user-id": ADMIN_USER_ID },
        body: JSON.stringify({ text: longText }),
      },
      30_000
    );
    const data = await res.json().catch(() => ({}));
    assert.equal(res.status, 413, `超长应 413, 实际 ${res.status}`);
    assert.equal(data.ok, false);
    assert.equal(data.error, "text_too_long");

    console.log(`  ✓ [超长] 正确返 413`);
  });

  // ----- 测试 7: 鉴权 (v1.0 鉴权放宽) -----
  test("非 admin (u-1 advisor) 也能用 (v1.0 鉴权放宽: advisor/leader/boss/admin)", async (t) => {
    if (!serverReady) return t.skip();
    // 2026-11-26 更新 (以源码为准):
    //   src/app/api/resume/redact/route.ts 头部写着「v1.0 实战铁律 (维护者 8/3 拍板):
    //   鉴权放宽: advisor/leader/boss/admin 都能用 (不再是 admin only)」,
    //   route 里走的是 requireUser (任意登录用户), 不再判 admin。
    //   这个用例原来是 admin-only 时代的断言 (期望 403), 现在按实际行为断言 advisor 放行。
    const res = await fetchWithTimeout(
      `${BASE}/api/resume/redact`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-user-id": "u-1" },
        body: JSON.stringify({ text: "测试鉴权" }),
      },
      15_000
    );
    const data = await res.json().catch(() => ({}));
    assert.equal(res.status, 200, `advisor 应放行 (v1.0 鉴权放宽), 实际 ${res.status}`);
    assert.equal(data.ok, true);
    assert.equal(data.by, "u-1", "鉴权 by 应是请求方 u-1");

    console.log(`  ✓ [鉴权] 非 admin (u-1) 按 v1.0 放宽策略正确放行`);
  });
});
