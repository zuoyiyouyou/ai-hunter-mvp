// AI Hunter · P1-2 Fcg AI 推荐报告 E2E 测试 (v0.8.43)

import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { scryptSync, randomBytes } from "node:crypto";

const BASE = process.env.TEST_BASE_URL || process.env.BASE_URL || "http://localhost:3001";
const TIMEOUT_MS = 200_000;
const ROOT = process.env.ROOT || join(import.meta.dirname, "../..");

// ============================================================================
//  本地测试账号 (只写本地 prisma/dev.db, 绝不碰生产库)
// ============================================================================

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
  }, 10_000, false);
  if (!res.ok) throw new Error(`login failed: HTTP ${res.status}`);
  const allCookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [res.headers.get("set-cookie")].filter(Boolean);
  return allCookies.map((c) => c.split(";")[0]).join("; ");
}

const SAMPLE_RESUME = `张三
手机: 13900000001
邮箱: zhangsan@example.com
教育背景:
2014-2018 清华大学 计算机科学与技术 学士
2018-2020 清华大学 软件工程 硕士
工作经历:
2020-2023 字节跳动 高级后端工程师
  汇报对象: 技术总监
  下属: 5人
  主要职责:
  - 负责抖音电商后端核心服务
  - 主导电商订单系统重构
  核心业绩:
  - 系统 QPS 从 5K 提升到 50K
2023-至今 蚂蚁集团 技术专家
  汇报对象: 部门负责人
  下属: 8人
  主要职责:
  - 主导蚂蚁链智能合约平台架构设计
  核心业绩:
  - 平台日交易量突破 1000 万笔
项目经验:
抖音电商后端架构重构 (2021-2022)
  角色: 后端主程
  描述: 将电商系统从单体迁移到 Go + Kubernetes 微服务架构
技能: Go, Python, Java, Kubernetes, Docker, MySQL, Redis, Kafka`;

before(async () => {
  try {
    const res = await fetchWithTimeout(`${BASE}/api/health`, { method: "GET" }, 10_000, false);
    serverReady = res.status === 200;
  } catch {
    serverReady = false;
  }
  if (!serverReady) {
    throw new Error(`Dev server 未运行在 ${BASE}`);
  }
  // 本地库里这个 admin 账号的密码哈希是旧快照 → 幂等重置成已知密码, 再登录
  await ensureTestAccount(ADMIN_ACCOUNT);
  try {
    cookie = await login(ADMIN_ACCOUNT.phone, TEST_PASSWORD);
    console.log("  ... login ok");
  } catch (e) {
    // 登录失败不能再静默跳过 (原来 cookie=null 时所有用例直接 return, 会假绿)
    throw new Error(`login 失败: ${e.message}`);
  }
});

describe("GET /api/fcg-recommend 元信息", () => {
  test("返 200 + ok", async () => {
    if (!serverReady) return;
    // 路由内部要鉴权 (middleware 放行但 route 里 withAuth 要显式凭证) → 必须带 cookie
    const res = await fetchWithTimeout(`${BASE}/api/fcg-recommend`, {}, 5_000, true);
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.equal(j.ok, true);
  });
});

describe("POST /api/fcg-recommend 生成报告", () => {
  test("完整简历生成 7 段报告 (LLM 实跑 ~60-120s)", { timeout: 200_000 }, async () => {
    if (!cookie) return;
    const cRes = await fetchWithTimeout(`${BASE}/api/advisor/candidates?limit=5`, {}, 10_000);
    const cJson = await cRes.json();
    const candId = cJson?.candidates?.[0]?.id;
    if (!candId) {
      console.log("  [skip] 无候选人, 跳过 LLM 实跑");
      return;
    }
    const res = await fetchWithTimeout(
      `${BASE}/api/fcg-recommend`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          candidateId: candId,
          clientName: "字节跳动",
          jobTitle: "高级后端工程师",
          rawResumeText: SAMPLE_RESUME,
        }),
      },
      200_000
    );
    const j = await res.json();
    assert.equal(res.status, 200, JSON.stringify(j).slice(0, 500));
    assert.equal(j.ok, true);
    assert.ok(j.reportId, "缺 reportId");
    assert.ok(j.sections, "缺 sections");
    assert.ok(j.sections.basicInfo, "缺 basicInfo");
    assert.ok(j.sections.selfEvaluation, "缺 selfEvaluation");
    assert.ok(Array.isArray(j.sections.education), "缺 education array");
    assert.ok(j.sections.salary, "缺 salary");
    assert.ok(Array.isArray(j.sections.workExperience), "缺 workExperience array");
    assert.ok(Array.isArray(j.sections.projects), "缺 projects array");
    assert.ok(j.sections.aiRecommendation, "缺 aiRecommendation");
    assert.ok(["strong_recommend", "recommend", "cautious", "not_recommend"].includes(j.recommendation), `recommendation 非法: ${j.recommendation}`);
    assert.ok(j.overallScore >= 0 && j.overallScore <= 100, `overallScore 越界: ${j.overallScore}`);
    assert.ok(j.confidence >= 0 && j.confidence <= 1, `confidence 越界: ${j.confidence}`);
  });
});

describe("POST 入参校验", () => {
  test("缺 candidateId 返 400", {}, async () => {
    if (!cookie) return;
    const res = await fetchWithTimeout(`${BASE}/api/fcg-recommend`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clientName: "x", jobTitle: "y", rawResumeText: "test" }),
    }, 5_000);
    assert.equal(res.status, 400);
    const j = await res.json();
    // D-12 apiError 统一响应体: { ok, category, sub_code, message, traceId } (老版本是 error 字段)
    const code = j.sub_code || j.error;
    assert.equal(code, "missing_candidateId");
  });

  test("缺 clientName 返 400", {}, async () => {
    if (!cookie) return;
    const res = await fetchWithTimeout(`${BASE}/api/fcg-recommend`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ candidateId: "cand-x", jobTitle: "y", rawResumeText: "test" }),
    }, 5_000);
    assert.equal(res.status, 400);
  });

  test("空 resumeText 返 400", {}, async () => {
    if (!cookie) return;
    const res = await fetchWithTimeout(`${BASE}/api/fcg-recommend`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ candidateId: "cand-x", clientName: "x", jobTitle: "y", rawResumeText: "   " }),
    }, 5_000);
    assert.equal(res.status, 400);
  });

  test("超 10000 字符 返 400", {}, async () => {
    if (!cookie) return;
    const res = await fetchWithTimeout(`${BASE}/api/fcg-recommend`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ candidateId: "cand-x", clientName: "x", jobTitle: "y", rawResumeText: "a".repeat(10001) }),
    }, 5_000);
    assert.equal(res.status, 400);
  });
});

describe("GET 列表 + 详情 + 导出", () => {
  test("GET 列表返 items 数组", {}, async () => {
    if (!cookie) return;
    const res = await fetchWithTimeout(`${BASE}/api/fcg-recommend?limit=5`, {}, 10_000);
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.equal(j.ok, true);
    assert.ok(Array.isArray(j.items), "items 应是数组");
  });

  test("GET 详情 + 导出 md + txt", {}, async () => {
    if (!cookie) return;
    const list = await fetchWithTimeout(`${BASE}/api/fcg-recommend?limit=1`, {}, 10_000);
    const lj = await list.json();
    const reportId = lj.items?.[0]?.id;
    if (!reportId) {
      console.log("  [skip] 无报告, 跳过详情+导出");
      return;
    }
    const dRes = await fetchWithTimeout(`${BASE}/api/fcg-recommend/${reportId}`, {}, 10_000);
    assert.equal(dRes.status, 200);
    const dj = await dRes.json();
    assert.equal(dj.ok, true);
    assert.ok(dj.report.sections, "详情缺 sections");

    const mdRes = await fetchWithTimeout(`${BASE}/api/fcg-recommend/${reportId}/export?format=md`, {}, 10_000);
    assert.equal(mdRes.status, 200);
    const md = await mdRes.text();
    assert.ok(md.startsWith("# "), "md 应以 # 开头");
    assert.ok(md.includes("## 一、基本信息"), "md 应含 7 段标题");

    const txtRes = await fetchWithTimeout(`${BASE}/api/fcg-recommend/${reportId}/export?format=txt`, {}, 10_000);
    assert.equal(txtRes.status, 200);
    const txt = await txtRes.text();
    assert.ok(!txt.startsWith("# "), "txt 应去掉 markdown 标记");
  });

  test("GET 不存在的报告 返 404", {}, async () => {
    if (!cookie) return;
    const res = await fetchWithTimeout(`${BASE}/api/fcg-recommend/non-existent-id-xxx`, {}, 10_000);
    assert.equal(res.status, 404);
  });
});

describe("lib/fcg-recommend 静态", () => {
  test("VALID_RECOMMENDATIONS 4 个档", () => {
    const src = readFileSync(join(ROOT, "src/lib/fcg-recommend.ts"), "utf-8");
    assert.ok(src.includes("strong_recommend"));
    assert.ok(src.includes("recommend"));
    assert.ok(src.includes("cautious"));
    assert.ok(src.includes("not_recommend"));
  });

  test("RECOMMENDATION_LABELS 4 个中文 label", () => {
    const src = readFileSync(join(ROOT, "src/lib/fcg-recommend.ts"), "utf-8");
    assert.ok(src.includes("强烈推荐"));
    assert.ok(src.includes("谨慎考虑"));
    assert.ok(src.includes("不推荐"));
  });

  test("7 段 schema 字符串", () => {
    const src = readFileSync(join(ROOT, "src/lib/fcg-recommend.ts"), "utf-8");
    for (const k of ["basicInfo", "selfEvaluation", "education", "salary", "workExperience", "projects", "aiRecommendation"]) {
      assert.ok(src.includes(k), `缺 ${k} schema`);
    }
  });

  test("schema 校验函数 validateSections", () => {
    const src = readFileSync(join(ROOT, "src/lib/fcg-recommend.ts"), "utf-8");
    assert.ok(src.includes("validateSections"), "缺 validateSections 函数");
    assert.ok(src.includes("VALID_RECOMMENDATIONS.includes"), "缺 recommendation 校验");
  });
});
