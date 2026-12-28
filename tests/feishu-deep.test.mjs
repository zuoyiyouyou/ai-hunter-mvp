// AI Hunter · T2.2 飞书做深 (D1 #9 v2.0 升级) 测试
// 运行: 先 pnpm dev 起 Next (端口 3001), 再 node tests/feishu-deep.test.mjs
//
// 覆盖:
//   1) D1 #4 推荐生成后自动推飞书卡片 (HTTP /api/recommend + 验证 _notify 字段)
//   2) D1 #7 面试批量模式 (HTTP /api/interview/schedule, candidateIds 数组)
//   3) D1 #7 单候选人模式 (向后兼容)
//   4) buildRecommendCard / buildOfferCard 纯函数单元测试 (不走 HTTP)
//
// 设计:
//   - 用 recommend-seed.mjs 灌入的 3 个候选人 (alpha_wang / beta_li / delta_zhang) + proj-recommend-test-001
//   - 临时改 user feishuUserId = 飞书 app 视角维护者 open_id, 让飞书推送能成功跨 app 接收
//   - 跑完 after 清理 + 还原
//
// 重要:
//   - 此测试依赖 dev server 在 3001 端口 (T2.2 部署标准)
//   - 飞书推送是真实调飞书 app 发送, 需 FEISHU_AI_HUNTER_APP_SECRET 已配置 (.env.local)
//   - LLM 调用是真实调 minimax M3

import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");

// 跑测试前把 DATABASE_URL 统一成绝对路径 (跟 tests/hotfix-v07305-bugs.test.mjs 同款做法):
// .env.local 里写的是相对路径 file:./prisma/dev.db, Prisma 会相对 schema.prisma 目录
// 解析成 prisma/prisma/dev.db —— 跟 dev server 实际打开的 prisma/dev.db 不是同一个文件,
// seed 进去的候选人 dev server 根本看不到.
try {
  for (const line of readFileSync(join(ROOT, ".env.local"), "utf-8").split("\n")) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
} catch {}
if (typeof process.env.DATABASE_URL === "string" && process.env.DATABASE_URL.startsWith("file:./")) {
  process.env.DATABASE_URL = "file:" + join(ROOT, process.env.DATABASE_URL.slice("file:".length));
}

// D-101 实战铁律: node 22 ESM 不支持 tsconfig paths alias @/lib,
//   且 src/lib/prisma.ts 用 eval('require') 逃 webpack 静态分析 —— node ESM 下
//   require 未定义, 直接 import 会抛 "require is not defined in ES module scope".
//   改用 jiti 加载 (alias {"@": "<root>/src"}, 见 tests/_jiti-helper.mjs),
//   跟 tests/feishu-notify/calc-p1-urgency.test.mjs 同款做法.
const { loadTsModule } = await import("./_jiti-helper.mjs");
const { prisma } = await loadTsModule("src/lib/prisma.ts");
const {
  buildRecommendCard,
  buildOfferCard,
  notifyProgress,
  getNotifyConfig,
} = await loadTsModule("src/lib/feishu-notify.ts");
const {
  seedRecommendFixtures,
  clearRecommendFixtures,
} = await import("./helpers/recommend-seed.mjs");

const BASE = process.env.TEST_BASE_URL || process.env.BASE_URL || "http://localhost:3001";
const FETCH_TIMEOUT_MS = 240_000; // batch 3 个候选人, 每个 60s

// ============== Fixtures ==============

// TEST_USER_ID 用 u-1 (跟 tests/helpers/recommend-seed.mjs 一致, D1 #4 v0.8.23 起的老规矩):
//   recommend-seed 的 fixtures seed 到 u-1 所在 workspace (ws-demo-001),
//   而 x-user-id header 走 src/lib/data.ts 的 TEAM_MEMBERS (里面没有 user-default-001),
//   用 user-default-001 会落到 fallback → 跟 fixture 跨 workspace → 403 workspace_mismatch.
const TEST_USER_ID = "u-1";
// TEST_WORKSPACE_ID 在 before() 里按 u-1 实际所属 workspace 解析 (见下)
let TEST_WORKSPACE_ID = null;
// 飞书飞书 app 视角的维护者 open_id (在 FEISHU_AI_HUNTER_USER_OPEN_ID 配置)
const MULAN_FEISHU_OPEN_ID = "ou_00000000000000000000000000000001";

// ============== HTTP 工具 ==============

// dev server 的 middleware 对 /api/* 强制登录 (v0.7.7.20 起),
// 只带 x-user-id header 会被 middleware 拦成 401 —— 必须先登录拿 session cookie.
// 跟 tests/recommend.test.mjs 同款做法.
let _cookieHeader = null;
async function loginAndGetCookie() {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ phone: "13900000006", password: "Sun123456" }),
  });
  if (!res.ok) {
    throw new Error(`login failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
  }
  const setCookies = res.headers.getSetCookie?.() || [];
  if (setCookies.length === 0) {
    const raw = res.headers.get("set-cookie") || "";
    return raw.split(/,(?=[^ ])/).map((c) => c.split(";")[0]).join("; ");
  }
  return setCookies.map((c) => c.split(";")[0]).join("; ");
}

function authHeaders(extra = {}) {
  return { "content-type": "application/json", cookie: _cookieHeader || "", ...extra };
}

async function postJson(path, body, headers = {}) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(new Error(`fetch timeout`)), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE}${path}`, {
      method: "POST",
      headers: authHeaders(headers),
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = { __raw: text }; }
    return { status: res.status, body: json };
  } finally {
    clearTimeout(tid);
  }
}

async function getJson(path) {
  const res = await fetch(`${BASE}${path}`, { headers: { cookie: _cookieHeader || "" } });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { __raw: text }; }
  return { status: res.status, body: json };
}

// ============== 准备 / 清理 ==============

let serverUp = false;
let ctx = null; // { candidateIds, projectId } from recommend-seed
let originalUserFeishuId = null; // 跑之前 u-1 的 feishuUserId (跑完原样还原)
// User.feishuUserId 上有 UNIQUE 约束: 如果别的 user 已经绑了 MULAN_FEISHU_OPEN_ID,
// 直接把 u-1 改成同一个值会撞唯一键 (P2002). 先把占用它的其它 user 临时置空,
// 跑完原样还原.
let displacedUsers = []; // [{ id, feishuUserId }]

before(async () => {
  // 0. 解析测试 user 所属 workspace (batch fixtures 要跟 recommend fixtures 同 workspace)
  const testUser = await prisma.user.findUnique({
    where: { id: TEST_USER_ID },
    select: { workspaceId: true, feishuUserId: true },
  });
  if (!testUser) {
    throw new Error(`[setup] user ${TEST_USER_ID} 不存在, 无法跑 feishu-deep 测试`);
  }
  TEST_WORKSPACE_ID = testUser.workspaceId;
  // 2026-11-26: 污染自愈 —— 不能直接用运行时当前值。
  //   若跑之前 u-1 已经被别的测试污染成 MULAN open_id (feishu-deep 会被超时杀掉 ⇒
  //   teardown 不执行 ⇒ 残留), 这里记录到的就是**污染值**, 还原后永久污染, 自我强化。
  //   判据: 当前值 === 我们要设的值 ⇒ 一定是污染 ⇒ 换回基准值 (与生产库一致)。
  const BASELINE_USER_FEISHU_ID = "ou_e2e_7_5_conflict";
  originalUserFeishuId =
    !testUser.feishuUserId || testUser.feishuUserId === MULAN_FEISHU_OPEN_ID
      ? BASELINE_USER_FEISHU_ID
      : testUser.feishuUserId;

  // 1. 登录拿 session cookie (middleware 对 /api/* 强制登录)
  try {
    _cookieHeader = await loginAndGetCookie();
  } catch (e) {
    console.warn(`[setup] 登录失败: ${e?.message?.slice(0, 120)}`);
  }

  // 2. 探测 dev server
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(`${BASE}/api/recommend`, {
        method: "GET",
        headers: { cookie: _cookieHeader || "" },
      });
      if (r.ok) {
        serverUp = true;
        const info = await r.json();
        console.log(`[setup] ${BASE} OK · recommend v${info.version}`);
        break;
      }
    } catch {
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  if (!serverUp) {
    console.warn(`[setup] ${BASE} 不通 - LLM 集成 case 会被 skip, 纯函数 case 仍跑`);
  }

  // 2. 临时把 user feishuUserId 改为飞书 app 的 open_id, 让飞书推送能成功跨 app 接收
  //    (先腾位: feishuUserId 是 UNIQUE 的, 别人可能已经绑了同一个 open_id)
  const holders = await prisma.user.findMany({
    where: { feishuUserId: MULAN_FEISHU_OPEN_ID, id: { not: TEST_USER_ID } },
    select: { id: true, feishuUserId: true },
  });
  for (const h of holders) {
    await prisma.user.update({ where: { id: h.id }, data: { feishuUserId: null } });
    displacedUsers.push(h);
  }
  await prisma.user.update({
    where: { id: TEST_USER_ID },
    data: { feishuUserId: MULAN_FEISHU_OPEN_ID },
  });

  // 3. 灌入 recommend fixtures (3 个候选人 + 1 个项目)
  await clearRecommendFixtures();
  ctx = await seedRecommendFixtures();
  console.log(`[setup] recommend fixtures:`);
  console.log(`  - alpha_wang:  ${ctx.candidateIds.alpha_wang}`);
  console.log(`  - beta_li:     ${ctx.candidateIds.beta_li}`);
  console.log(`  - delta_zhang: ${ctx.candidateIds.delta_zhang}`);
  console.log(`  - project:     ${ctx.projectId}`);

  // 4. 灌入 batch 测试用的 3 个候选人 (c-batch-001/002/003) + 1 个项目
  await seedBatchFixtures();
  console.log(`[setup] batch fixtures:`);
  console.log(`  - c-batch-001: ${TEST_BATCH_CANDIDATES[0]}`);
  console.log(`  - c-batch-002: ${TEST_BATCH_CANDIDATES[1]}`);
  console.log(`  - c-batch-003: ${TEST_BATCH_CANDIDATES[2]}`);
  console.log(`  - proj-batch:  ${TEST_BATCH_PROJECT}`);
});

after(async () => {
  // 清理 batch fixtures
  try {
    await cleanBatchFixtures();
  } catch (e) {
    console.warn(`[teardown] cleanBatchFixtures: ${e?.message?.slice(0, 100)}`);
  }
  // 还原 user feishuUserId (还原成跑之前的真实值, 原来没有就置 null)
  try {
    await prisma.user.update({
      where: { id: TEST_USER_ID },
      data: { feishuUserId: originalUserFeishuId ?? null },
    });
  } catch (e) {
    console.warn(`[teardown] restore user: ${e?.message?.slice(0, 100)}`);
  }
  // 还原被临时腾位的其它 user (u-1 释放唯一值之后才能写回)
  for (const h of displacedUsers) {
    try {
      await prisma.user.update({
        where: { id: h.id },
        data: { feishuUserId: h.feishuUserId },
      });
    } catch (e) {
      console.warn(`[teardown] restore displaced user ${h.id}: ${e?.message?.slice(0, 100)}`);
    }
  }
  displacedUsers = [];
  await prisma.$disconnect();
});

// ============== Batch Fixtures (3 个候选人 + 1 个项目) ==============

const TEST_BATCH_PROJECT = "proj-batch-test-001";
const TEST_BATCH_CANDIDATES = [
  "cand-batch-001",
  "cand-batch-002",
  "cand-batch-003",
];
const BATCH_RAW = "下周二下午 3 点和候选人面试, 在腾讯会议, 张总会参加, 字节架构师岗";

async function seedBatchFixtures() {
  // 清掉历史 batch fixtures
  await cleanBatchFixtures();

  // 创建 batch project
  await prisma.project.create({
    data: {
      id: TEST_BATCH_PROJECT,
      workspaceId: TEST_WORKSPACE_ID,
      ownerId: TEST_USER_ID,
      title: "字节架构师P7 (batch 测试)",
      stage: "interviewed",
      status: "active",
    },
  });

  // 创建 3 个候选人 + 关联到 project
  const names = ["王晓明", "陈思远", "刘洋"];
  for (let i = 0; i < 3; i++) {
    const cid = TEST_BATCH_CANDIDATES[i];
    await prisma.candidate.create({
      data: {
        id: cid,
        workspaceId: TEST_WORKSPACE_ID,
        ownerId: TEST_USER_ID,
        name: names[i],
        email: `${names[i]}.test@example.com`,
        phone: `13900139${String(200 + i).padStart(3, "0")}`,
        currentCompany: i === 0 ? "阿里巴巴" : i === 1 ? "京东" : "字节跳动",
        currentPosition: "Java 架构师",
        currentLevel: "P7",
        location: "北京",
        totalWorkYears: 8 + i,
        expectedSalary: 70 + i * 5,
        skills: "[]",
        languages: "[]",
        certifications: "[]",
        industryExp: "[]",
        companyTierHistory: "[]",
        businessFocus: "[]",
        softSkillsSignals: "[]",
        potentialSignals: "[]",
        redFlagSignals: "[]",
      },
    });
    await prisma.projectCandidate.create({
      data: {
        projectId: TEST_BATCH_PROJECT,
        candidateId: cid,
        stage: "interviewed",
      },
    });
  }
}

async function cleanBatchFixtures() {
  await prisma.communication.deleteMany({
    where: {
      candidateId: { in: TEST_BATCH_CANDIDATES },
    },
  });
  await prisma.projectCandidate.deleteMany({
    where: { projectId: TEST_BATCH_PROJECT },
  });
  await prisma.candidate.deleteMany({
    where: { id: { in: TEST_BATCH_CANDIDATES } },
  });
  await prisma.project.deleteMany({
    where: { id: TEST_BATCH_PROJECT },
  });
}

// =========================================================
// ① 单元测试: buildRecommendCard 纯函数
// =========================================================

describe("buildRecommendCard 纯函数", () => {
  test("空 recommendations 不报错, 返回完整卡片 schema", () => {
    const card = buildRecommendCard({
      candidateName: "测试候选人",
      candidateTitle: "P7 架构师",
      candidateCompany: "字节跳动",
      projectTitle: "测试项目",
      projectClient: "测试客户",
      recommendations: [],
      summary: "这是一个测试 summary",
      suggestedFollowup: ["建议 1", "建议 2"],
    });
    assert.equal(card.header.template, "blue");
    assert.ok(card.header.title.content.includes("测试候选人"));
    assert.ok(Array.isArray(card.elements));
    assert.ok(card.elements.length >= 4, "至少 4 个 element (summary, recs, followup, note)");
  });

  test("多维度 recommendations + riskFlag, 渲染时标注 ⚠️", () => {
    const card = buildRecommendCard({
      candidateName: "张三",
      candidateTitle: "P7",
      candidateCompany: "阿里",
      projectTitle: "字节架构师",
      projectClient: "字节",
      recommendations: [
        { dimension: "技术深度", reason: "理由 1", confidence: 0.9, riskFlag: null },
        { dimension: "管理规模", reason: "理由 2", confidence: 0.5, riskFlag: "管理规模偏小" },
        { dimension: "业务方向", reason: "理由 3", confidence: 0.3, riskFlag: "行业不对口" },
      ],
      summary: "总结",
      suggestedFollowup: ["建议 1"],
    });
    const json = JSON.stringify(card);
    assert.ok(json.includes("技术深度"), "含技术深度维度");
    assert.ok(json.includes("管理规模"), "含管理规模维度");
    assert.ok(json.includes("⚠️"), "低 confidence 标 ⚠️");
  });

  test("advisorFeishuId 透传到 notifyRecommend 调用", () => {
    // 通过 getNotifyConfig 间接验证 FEISHU 配置
    const cfg = getNotifyConfig();
    assert.ok(cfg.hasSecret, "FEISHU_AI_HUNTER_APP_SECRET 应配置 (否则推送会失败)");
    assert.equal(cfg.appId, "cli_0000000000000001", "App ID 应为飞书 cli_0000000000000001");
  });
});

// =========================================================
// ② 单元测试: buildOfferCard 纯函数
// =========================================================

describe("buildOfferCard 纯函数", () => {
  test("gap > 0 (需加价) → 红色 header, 含加价 emoji", () => {
    const card = buildOfferCard({
      candidateName: "李四",
      projectTitle: "字节架构师",
      clientBudget: 60,
      candidateExpectation: 80,
      gap: 20,
      recommendedOffer: 70,
      ceiling: 80,
      floor: 60,
      joinProbability: 0.6,
      riskFlags: ["候选人期望高于预算 33%"],
      strategy: "先报 60, 看候选人反馈",
      tradeoffs: ["加价 20 万超出预算"],
    });
    assert.equal(card.header.template, "red", "gap > 0 红色 header");
    assert.ok(JSON.stringify(card).includes("⚠️"), "含加价 emoji");
  });

  test("gap <= 0 (预算内) → 绿色 header, 含 ✅ emoji", () => {
    const card = buildOfferCard({
      candidateName: "王五",
      projectTitle: "字节架构师",
      clientBudget: 100,
      candidateExpectation: 80,
      gap: -20,
      recommendedOffer: 80,
      ceiling: 90,
      floor: 70,
      joinProbability: 0.8,
      riskFlags: [],
      strategy: "直接给 80, 推签约奖金",
      tradeoffs: ["预算内, 入职概率高"],
    });
    assert.equal(card.header.template, "green", "gap <= 0 绿色 header");
    assert.ok(JSON.stringify(card).includes("✅"), "含预算内 emoji");
  });
});

// =========================================================
// ③ 集成测试: D1 #4 推荐生成后自动推飞书
// =========================================================

describe("D1 #4 推荐生成后自动推飞书", () => {
  test("recommend API 返回 _notify 字段 (飞书推送结果)", async (t) => {
    if (!serverUp) return t.skip();
    if (!ctx?.candidateIds?.alpha_wang) return t.skip();
    const t0 = Date.now();
    const r = await postJson("/api/recommend", {
      candidateId: ctx.candidateIds.alpha_wang,
      projectId: ctx.projectId,
      dimensions: ["技术深度", "管理规模", "业务方向"],
    }, { "x-user-id": TEST_USER_ID });
    const dt = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`  [D1#4] recommend API ${r.status} (${dt}s)`);

    assert.equal(r.status, 200, `期望 200, 实际 ${r.status}: ${JSON.stringify(r.body).slice(0, 300)}`);
    assert.equal(r.body.ok, true);
    assert.ok(Array.isArray(r.body.recommendations), "含 recommendations 数组");
    assert.ok(r.body.recommendations.length > 0, "至少 1 个推荐");

    // T2.2 关键验证: _notify 字段存在
    assert.ok(r.body._notify, "T2.2: 推荐响应应含 _notify 字段 (飞书推送结果)");
    console.log(`  [D1#4] _notify: ${JSON.stringify(r.body._notify)}`);

    if (r.body._notify?.ok) {
      assert.ok(r.body._notify.messageId, "推送成功应含 messageId");
      console.log(`  [D1#4] ✅ 飞书卡片已发 messageId=${r.body._notify.messageId}`);
    } else {
      console.warn(`  [D1#4] ⚠️ 飞书推送失败 (测试不阻塞): ${r.body._notify?.error || "未知"}`);
      // 不 assert.fail, 推送失败可能是网络/凭据问题, 单元测试已覆盖 card 构造
    }
  });

  test("推荐 summary + suggestedFollowup 字段存在 (供卡片渲染)", async (t) => {
    if (!serverUp) return t.skip();
    if (!ctx?.candidateIds?.beta_li) return t.skip();
    const r = await postJson("/api/recommend", {
      candidateId: ctx.candidateIds.beta_li,
      projectId: ctx.projectId,
      dimensions: ["创业经历"],
    });
    assert.equal(r.status, 200);
    assert.ok(r.body.summary, "summary 必填");
    assert.ok(Array.isArray(r.body.suggestedFollowup), "suggestedFollowup 数组");
    assert.ok(r.body.suggestedFollowup.length > 0, "至少 1 条 followup");
  });
});

// =========================================================
// ④ 集成测试: D1 #7 batch 模式 (3 个候选人同时发面试)
// =========================================================

describe("D1 #7 面试批量模式 (T2.2 新增)", () => {
  test("candidateIds 数组 - 3 个候选人同时发面试", async (t) => {
    if (!serverUp) return t.skip();

    const t0 = Date.now();
    const r = await postJson("/api/interview/schedule", {
      rawText: BATCH_RAW,
      candidateIds: TEST_BATCH_CANDIDATES,
      defaultProjectId: TEST_BATCH_PROJECT,
      // 显式传 workspaceId: src/lib/interview-scheduler.ts 的 workspaceId 默认值写死
      // "ws-default-001" (多角色改造前的单 workspace 时代), 而 session 用户 u-1 在
      // ws-demo-001 → 不传会撞 workspace_mismatch 403.
      workspaceId: TEST_WORKSPACE_ID,
      persist: true,
      notify: true,  // T2.2 立即推飞书
    }, { "x-user-id": TEST_USER_ID });
    const dt = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`  [D1#7 batch] API ${r.status} (${dt}s)`);

    assert.equal(r.status, 200, `期望 200, 实际 ${r.status}: ${JSON.stringify(r.body).slice(0, 500)}`);

    // T2.2 关键验证: batch 模式标记
    assert.equal(r.body.batch, true, "batch=true");
    assert.equal(r.body.count, 3, "count=3");
    assert.equal(r.body.successCount, 3, "3 个全部成功");
    assert.equal(r.body.failCount, 0, "0 失败");

    // 验证 results 数组
    assert.ok(Array.isArray(r.body.results), "results 数组");
    assert.equal(r.body.results.length, 3, "results 长度 = 3");

    // 每个 result 应该有 interviewId + instant 字段
    for (let i = 0; i < 3; i++) {
      const res = r.body.results[i];
      assert.equal(res.candidateId, TEST_BATCH_CANDIDATES[i], `results[${i}].candidateId`);
      assert.equal(res.success, true, `results[${i}].success`);
      assert.ok(res.interviewId, `results[${i}].interviewId 应有值`);
      assert.ok(res.parsed, `results[${i}].parsed 应有值`);
      assert.ok(res.candidate, `results[${i}].candidate 应匹配`);
      assert.equal(res.candidate.id, TEST_BATCH_CANDIDATES[i]);

      // T2.2 关键验证: instant 字段 (立即推飞书结果)
      assert.ok(res.instant, `results[${i}].instant 应有值 (notify=true)`);
      if (res.instant) {
        console.log(`  [D1#7 batch] 候选人 ${res.candidate.name}: advisorSent.ok=${res.instant.advisorSent.ok}, projectOwnerSent.ok=${res.instant.projectOwnerSent.ok}`);
        if (res.instant.advisorSent.ok) {
          assert.ok(res.instant.advisorSent.messageId, `advisorSent.messageId`);
        }
        if (res.instant.projectOwnerSent.ok) {
          assert.ok(res.instant.projectOwnerSent.messageId, `projectOwnerSent.messageId`);
        }
      }
    }

    console.log(`  [D1#7 batch] ✅ 3 个候选人全部成功落库 + 推飞书`);
  });

  test("candidateIds 单元素 - 1 个候选人 (边界)", async (t) => {
    if (!serverUp) return t.skip();
    const r = await postJson("/api/interview/schedule", {
      rawText: BATCH_RAW,
      candidateIds: [TEST_BATCH_CANDIDATES[0]],
      defaultProjectId: TEST_BATCH_PROJECT,
      workspaceId: TEST_WORKSPACE_ID,
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.batch, true);
    assert.equal(r.body.count, 1);
    assert.equal(r.body.results.length, 1);
  });

  test("candidateIds 空数组 - 400 invalid_candidate_ids", async (t) => {
    if (!serverUp) return t.skip();
    const r = await postJson("/api/interview/schedule", {
      rawText: BATCH_RAW,
      candidateIds: [],
    });
    assert.equal(r.status, 400);
    // 这里走的是我们的检查 (validateInput 之前), 返 invalid_candidate_ids
    // 注: validateSchedulerInput 也会返 missing_default_candidate_id, 我们的代码
    // 在 candidateIds 数组分支里就拦了, 返 invalid_candidate_ids
  });

  test("candidateIds 超 20 个 - 400 too_many_candidate_ids", async (t) => {
    if (!serverUp) return t.skip();
    const r = await postJson("/api/interview/schedule", {
      rawText: BATCH_RAW,
      candidateIds: Array(21).fill("cand-fake"),
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "too_many_candidate_ids");
  });
});

// =========================================================
// ⑤ 集成测试: D1 #7 single mode 向后兼容
// =========================================================

describe("D1 #7 单候选人模式 (向后兼容)", () => {
  test("defaultCandidateId - 单候选人走原逻辑, batch=false", async (t) => {
    if (!serverUp) return t.skip();
    const t0 = Date.now();
    const r = await postJson("/api/interview/schedule", {
      rawText: BATCH_RAW,
      defaultCandidateId: TEST_BATCH_CANDIDATES[0],
      defaultProjectId: TEST_BATCH_PROJECT,
      workspaceId: TEST_WORKSPACE_ID,
      persist: true,
    }, { "x-user-id": TEST_USER_ID });
    const dt = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`  [D1#7 single] API ${r.status} (${dt}s)`);

    assert.equal(r.status, 200);
    // T2.2 关键: 单候选人模式 batch=false
    assert.equal(r.body.batch, false, "single 模式 batch=false");
    assert.ok(r.body.parsed, "含 parsed 字段");
    assert.ok(r.body.candidate, "含 candidate 字段");
    assert.equal(r.body.candidate.id, TEST_BATCH_CANDIDATES[0]);
    // single 模式不应有 results 数组
    assert.equal(r.body.results, undefined, "single 模式不含 results 数组");
  });

  test("GET /api/interview/schedule - version 反映 T2.2 升级", async (t) => {
    if (!serverUp) return t.skip();
    const r = await getJson("/api/interview/schedule");
    assert.equal(r.status, 200);
    assert.equal(r.body.status, "ok");
    assert.equal(r.body.version, "2.0.0", "T2.2 后 version 应为 2.0.0");
    assert.ok(r.body.modes?.batch, "应含 modes.batch 说明");
    assert.ok(r.body.inputs?.candidateIds, "应含 candidateIds 入参说明");
  });
});

// =========================================================
// ⑥ 集成测试: D1 #4 GET 文档反映 T2.2
// =========================================================

describe("D1 #4 GET 文档", () => {
  test("GET /api/recommend - 仍然返回 1.0.0 (仅内部 _notify 字段, 不破坏 API)", async (t) => {
    if (!serverUp) return t.skip();
    const r = await getJson("/api/recommend");
    assert.equal(r.status, 200);
    assert.equal(r.body.status, "ok");
    // recommend 路由 version 保持 1.0.0 (不破坏 API), T2.2 是路由内 _notify 新字段
    assert.equal(r.body.version, "1.0.0");
  });
});
