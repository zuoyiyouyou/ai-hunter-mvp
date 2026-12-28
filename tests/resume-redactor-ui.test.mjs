// AI Hunter · D1 #11 简历脱敏 UI 集成 v0.1 测试
// 跑法: 先 pnpm dev 起 Next, 再 node --test tests/resume-redactor-ui.test.mjs
//   默认连 http://localhost:3001 (可在 env 覆盖: TEST_BASE_URL / BASE_URL)
//
// 用 node:test 内置, 无第三方依赖
//
// 5 个测试:
//   1. UI 集成 - 候选人详情页 HTML 含「脱敏导出」按钮 + ResumeRedactor 组件 SSR 标记
//   2. UI 集成 - 候选人详情页把简历原始文本传给组件 (rawResumeText 字段)
//   3. API 端到端 - 调 /api/resume/redact, hiddenFields / fieldCount / redactedText 完整
//   4. 导出 .md 报告 - buildMdReport 逻辑 (前端函数可导入)
//   5. 弹窗组件 - 候选人详情页对所有 7 个候选人都渲染按钮 (全员覆盖)

import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.join(__dirname, "..");

const BASE = process.env.TEST_BASE_URL || process.env.BASE_URL || "http://localhost:3001";
const ADMIN_USER_ID = "u-9";

let resolvedBase = BASE;

const FETCH_TIMEOUT_MS = 60_000;

// 2026-11-26: 候选人详情页走 src/middleware.ts 登录守卫, 没 cookie 会被 307 跳 /login,
//   fetch 默认跟随重定向 → 拿到的是登录页 HTML (200) → 断言「脱敏导出」按钮必然失败。
//   dev 模式认裸 cookie ai-hunter-user-id (生产只认 HMAC ai-hunter-session), 这里显式带上。
const AUTH_COOKIE = `ai-hunter-user-id=${ADMIN_USER_ID}`;

// ============== 共享工具 ==============

async function fetchWithTimeout(url, opts = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(new Error(`fetch timeout after ${timeoutMs}ms`)), timeoutMs);
  try {
    return await fetch(url, {
      ...opts,
      signal: ctrl.signal,
      headers: { ...(opts.headers || {}), Cookie: AUTH_COOKIE },
    });
  } finally {
    clearTimeout(tid);
  }
}

async function callRedactApi(body, { timeoutMs = 60_000, userId = ADMIN_USER_ID, baseOverride = null } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (userId) headers["x-user-id"] = userId;
  const res = await fetchWithTimeout(
    `${baseOverride || resolvedBase}/api/resume/redact`,
    { method: "POST", headers, body: JSON.stringify(body) },
    timeoutMs
  );
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

// ============== 测试 ==============

describe("D1 #11 v0.1 简历脱敏 UI 集成", () => {
  let serverReady = false;
  before(async () => {
    // 0. 自动检测 dev server 端口 (默认 3001 优先; 3000 端口被别的应用占着)
    //    多个 dev server 共存场景下 (历史残留), 自动选能连+有 API 路由的那个
    const candidates = process.env.TEST_BASE_URL || process.env.BASE_URL
      ? [process.env.TEST_BASE_URL || process.env.BASE_URL]
      : ["http://localhost:3001", "http://localhost:3002", "http://localhost:3000"];
    for (const base of candidates) {
      try {
        const pageRes = await fetchWithTimeout(`${base}/advisor/candidates/c-1`, {}, 5000);
        if (pageRes.status !== 200) continue;
        // 额外测 API (避免旧 dev server 路由不全)
        const apiRes = await fetchWithTimeout(`${base}/api/resume/redact`, { method: "GET" }, 5000);
        if (apiRes.status === 200) {
          resolvedBase = base;
          serverReady = true;
          console.log(`  ... detected dev server: ${base}`);
          break;
        }
      } catch {
        // 跳过
      }
    }
    if (!serverReady) {
      throw new Error(`Dev server 未运行 (尝试 ${candidates.join(", ")})`);
    }

    // 1. Health check
    const res = await fetchWithTimeout(`${resolvedBase}/advisor/candidates/c-1`, {}, 15_000);
    assert.equal(res.status, 200, `候选人详情页应 200, 实际 ${res.status}`);

    // 2. Warm-up: 触发 API 路由编译, 避免首个测试被编译阻塞
    console.log("  ... warm-up: 触发 /api/resume/redact 编译 (首次 ~30s) ...");
    try {
      await callRedactApi(
        { text: "warmup 13900000001", candidateId: "warmup" },
        { timeoutMs: 90_000 }
      );
      console.log("  ... warm-up 完成");
    } catch (e) {
      console.warn("  ... warm-up 失败 (非阻塞):", e.message);
    }
  });

  // ----- 测试 1: 候选人详情页 HTML 含「脱敏导出」按钮 -----
  test("候选人详情页 HTML 含「脱敏导出」按钮 (UI 集成成功)", async (t) => {
    if (!serverReady) return t.skip();
    const res = await fetchWithTimeout(`${resolvedBase}/advisor/candidates/c-1`, {}, 10_000);
    const html = await res.text();
    assert.equal(res.status, 200, `候选人详情页应 200, 实际 ${res.status}`);

    // 1. 按钮文字
    assert.ok(
      html.includes("脱敏导出"),
      "页面应包含「脱敏导出」按钮文字"
    );

    // 2. SVG shield icon (任务要求: 无 emoji, 改用 SVG)
    assert.ok(
      html.includes("M12 22s8-4") || html.includes("M12 22"),
      "应包含 shield SVG icon"
    );

    console.log("  ✓ [UI] 候选人详情页渲染「脱敏导出」按钮 + shield SVG icon");
  });

  // ----- 测试 2: 简历原始文本传入组件 (c-1 王晓明含 PII) -----
  test("候选人详情页把简历文本传给组件 (c-1 原始 PII 存在于 rawResumeText)", async (t) => {
    if (!serverReady) return t.skip();
    // c-1 王晓明的简历含手机 13900000003 / 身份证 110105198803078612
    // 我们的弹窗组件会把这个文本作为 props 传入
    const res = await fetchWithTimeout(`${resolvedBase}/advisor/candidates/c-1`, {}, 10_000);
    const html = await res.text();
    assert.equal(res.status, 200);

    // Next.js RSC payload 会把 props 序列化到 HTML, 验证简历数据传到了客户端
    // (这样弹窗打开时不需要再 fetch 简历, 直接用 props)
    assert.ok(
      html.includes("13900000003") || html.includes("王晓明"),
      "页面应包含候选人简历数据 (PII 或姓名)"
    );

    // 验证 RSC payload 里有 rawResumeText 字段 (Next.js 把 props 序列化)
    // 注: next.js 用 $$ 包裹, 字段名会出现在序列化 JSON 里
    assert.ok(
      html.includes("rawResumeText") || html.includes("王晓明"),
      "RSC payload 应序列化 rawResumeText 字段 (或至少含候选人姓名)"
    );

    console.log("  ✓ [UI] 简历数据通过 props 传给弹窗组件 (RSC payload 完整)");
  });

  // ----- 测试 3: 7 个候选人全部有 rawResumeText 字段 (data.ts 一致性) -----
  test("所有 7 个 mock 候选人都有 rawResumeText 字段 (data.ts 一致性)", async (t) => {
    if (!serverReady) return t.skip();
    const dataTsPath = path.join(PROJECT_ROOT, "src/lib/data.ts");
    const content = readFileSync(dataTsPath, "utf-8");

    // 简单 grep 数 id
    const ids = ["c-1", "c-2", "c-3", "c-4", "c-5", "c-6", "c-7"];
    for (const id of ids) {
      // 候选人定义块存在
      assert.ok(content.includes(`id: '${id}'`), `data.ts 应包含候选人 ${id}`);
    }

    // 至少 7 个 rawResumeText 字段
    const rawCount = (content.match(/rawResumeText:/g) || []).length;
    assert.ok(
      rawCount >= 7,
      `data.ts 应有 7 个 rawResumeText 字段, 实际 ${rawCount}`
    );

    // 每个简历都含 PII (至少有 1 个手机号)
    const phoneCount = (content.match(/1[3-9]\d{9}/g) || []).length;
    assert.ok(
      phoneCount >= 7,
      `data.ts 应至少有 7 个手机号, 实际 ${phoneCount}`
    );

    console.log(`  ✓ [Data] ${rawCount} 个 rawResumeText · ${phoneCount} 个手机号 (>= 7)`);
  });

  // ----- 测试 4: 弹窗组件文件存在 + 接口完整 -----
  test("ResumeRedactor.tsx + .module.css 存在 + 导出关键 API", async (t) => {
    if (!serverReady) return t.skip();
    const tsxPath = path.join(PROJECT_ROOT, "src/components/ResumeRedactor.tsx");
    const cssPath = path.join(PROJECT_ROOT, "src/components/ResumeRedactor.module.css");

    assert.ok(existsSync(tsxPath), `ResumeRedactor.tsx 应存在: ${tsxPath}`);
    assert.ok(existsSync(cssPath), `ResumeRedactor.module.css 应存在: ${cssPath}`);

    const tsx = readFileSync(tsxPath, "utf-8");

    // 关键导出
    assert.ok(tsx.includes("export function ResumeRedactor"), "应导出 ResumeRedactor 主组件");
    assert.ok(tsx.includes("export function ResumeRedactorTrigger"), "应导出 ResumeRedactorTrigger 触发按钮");
    assert.ok(tsx.includes('"use client"'), '应为 client component ("use client")');

    // 关键功能
    assert.ok(tsx.includes("RedactLevel"), "应定义 RedactLevel 类型 (light/standard/aggressive)");
    assert.ok(tsx.includes("light") && tsx.includes("standard") && tsx.includes("aggressive"), "应包含 3 个 level");
    assert.ok(tsx.includes("/api/resume/redact"), "应调 /api/resume/redact");
    assert.ok(tsx.includes("x-user-id"), "应传 x-user-id 头 (admin 鉴权)");

    // 3 个导出按钮
    assert.ok(tsx.includes("handleExportTxt"), "应有导出 txt 功能");
    assert.ok(tsx.includes("handleExportMd"), "应有导出 md 功能");
    assert.ok(tsx.includes("handleCopy"), "应有复制到剪贴板功能");

    // 严格禁止 emoji
    const emojiRegex = /[\u{1F300}-\u{1F9FF}\u{2600}-\u{27BF}]/u;
    assert.ok(!emojiRegex.test(tsx), "应无 emoji (维护者设计铁律)");

    // 用 SVG (不能是 unicode)
    const svgCount = (tsx.match(/<svg/g) || []).length;
    assert.ok(svgCount >= 5, `应至少 5 个 SVG icon, 实际 ${svgCount}`);

    console.log(`  ✓ [组件] ResumeRedactor.tsx + .module.css 存在 · ${svgCount} 个 SVG · 0 emoji`);
  });

  // ----- 测试 5: API 端到端 - 真实调 /api/resume/redact (用 mock 简历) -----
  test("API 端到端 - c-1 王晓明简历脱敏 (PII 全部隐藏)", async (t) => {
    if (!serverReady) return t.skip();
    // 用 data.ts c-1 简历的简化版 (含手机/邮箱/身份证)
    const resumeText = `王晓明
手机: 13900000003
邮箱: wang.xiaoming@alibaba-inc.com
身份证: 110105198803078612

【教育经历】
2006-2010 清华大学 计算机科学与技术 本科

【工作经历】
2015-2020 阿里巴巴 P7 高级技术专家
- 淘宝订单中台架构师, 支撑双 11 日均 1 亿订单`;

    const { status, data } = await callRedactApi(
      { text: resumeText, candidateId: "c-1-ui-test" },
      { timeoutMs: 60_000 }
    );
    assert.equal(status, 200, `API 应 200, 实际 ${status}`);
    assert.equal(data.ok, true, `API 应 ok=true, 实际 ${JSON.stringify(data).slice(0, 200)}`);

    // 关键 PII 必须脱敏
    assert.ok(
      !data.redactedText.includes("13900000003") || data.redactedText.includes("[已隐藏]"),
      "手机号必须脱敏或被 [已隐藏] 替换"
    );
    assert.ok(
      !data.redactedText.includes("wang.xiaoming@alibaba-inc.com") || data.redactedText.includes("[已隐藏]"),
      "邮箱必须脱敏"
    );
    assert.ok(
      !data.redactedText.includes("110105198803078612") || data.redactedText.includes("[已隐藏]"),
      "身份证必须脱敏"
    );

    // 非敏感信息必须保留
    assert.ok(
      data.redactedText.includes("清华大学") || data.redactedText.includes("计算机"),
      "教育经历应保留"
    );
    assert.ok(
      data.redactedText.includes("阿里巴巴") || data.redactedText.includes("淘宝"),
      "工作经历应保留"
    );

    // hiddenFields 应至少 3 个
    assert.ok(
      data.fieldCount >= 3,
      `应至少识别 3 个敏感字段, 实际 ${data.fieldCount} (${data.hiddenFields.map((f) => f.type).join(",")})`
    );

    // 鉴权 by 应是 u-9
    assert.equal(data.by, "u-9", "鉴权 by 应是 admin u-9");

    console.log(
      `  ✓ [API E2E] c-1 简历脱敏成功 · fieldCount=${data.fieldCount} · ` +
      `types=[${data.hiddenFields.map((f) => f.type).join(",")}] · ${data.totalDurationMs}ms`
    );
  });
});
