// AI Hunter · 工具 #8 测试 (D1 P1 入职后智能跟进)
// 运行: pnpm dev 起 Next, 再 node tests/post-hire.test.mjs
//
// 覆盖 (>= 4 个 case, 含 LLM):
//   1) 月度回访计划生成 (真实候选人 + 真实项目) - generateFollowupPlan
//   2) 风险检测 (普通/异常/紧急 3 种反馈) - detectRiskAndEscalate
//   3) 飞书通知构造 (不同 riskLevel 接收人不同) - buildAdvisorRiskCard + escalateNotifications
//   4) 检查节点触发 (30/60/90/180) - markOnboardingComplete
//   5) 入参校验 (纯函数) - validateGenerateFollowupPlanInput / validateDetectRiskInput / validateOnboardingCheckinInput
//   6) API 端到端 (HTTP 集成) - POST /api/post-hire/plan /feedback /checkin /reminders/run
//   7) 月度回访跑批 (runPostHireReminders 24h/2h 时间窗类似, 但 D1 #8 是按月)

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

// D1 #8 v0.8.28 增量: 用 jiti loader 加载 TS 模块 (跟 _jiti-helper.mjs 模式一致)
//   - 老的直接 import "../src/lib/xxx.ts" 模式在 `node --test` 下不工作 (@/lib alias 解析 + ts 编译)
//   - 改用 jiti 后, import 进来的是已编译的 JS, 跟 next dev 运行时行为一致
import { loadTsModule } from "./_jiti-helper.mjs";

// Prisma 4 的相对路径 file:./prisma/dev.db 相对 **schema 所在目录** (prisma/) 解析
//   → 实际落到 prisma/prisma/dev.db; 而 dev server (Next 侧) 读的是顶层 prisma/dev.db。
//   本用例的 fixture (seed/cleanup) 和 HTTP 断言都打 dev server, 必须同库,
//   所以在加载 src/lib/prisma.ts (建 PrismaClient) 之前显式钉死绝对路径。
process.env.DATABASE_URL = `file:${path.join(import.meta.dirname, "..", "prisma", "dev.db")}`;

const _prismaMod = await loadTsModule("src/lib/prisma.ts");
const _postHireMod = await loadTsModule("src/lib/post-hire.ts");
const prisma = _prismaMod.prisma;
const {
  generateFollowupPlan,
  persistFollowupPlan,
  detectRiskAndEscalate,
  markOnboardingComplete,
  sendFollowupReminder,
  runPostHireReminders,
  validateGenerateFollowupPlanInput,
  validateDetectRiskInput,
  validateOnboardingCheckinInput,
  buildAdvisorRiskCard,
  buildAdvisorFollowupCard,
  buildAdvisorCheckinCard,
  PostHireError,
  addMonthsIso,
  getLlmUsageSnapshot,
} = _postHireMod;

// D1 #8 v0.8.28 增量: 鉴权测试用 seed helper (跨 workspace candidate 复用 cand-cross-ws-001, D-11 铁律)
import { ensureCrossWorkspaceCandidate } from "./helpers/post-hire-seed.mjs";
import { ADMIN_PHONE, ADMIN_PASSWORD } from "../scripts/load-admin-cred.mjs";
// 本地种子账号统一密码 (仅测试/本地种子数据用, **不是生产凭据**)
const SEED_PASSWORD = "Sun123456";

// 3000 端口被另一款应用 (SimplexAI static-host) 占用, 本项目 dev server 在 3001
const BASE = process.env.TEST_BASE_URL || process.env.BASE_URL || "http://localhost:3001";
const FETCH_TIMEOUT_MS = 180_000;

// ============== 测试 Fixtures ==============

const TEST_WORKSPACE_ID = "ws-default-001";
const TEST_USER_ID = "user-default-001";
const TEST_CANDIDATE_ID = "cand-post-hire-test-001";
const TEST_PROJECT_ID = "proj-post-hire-test-001";
const TEST_CLIENT_ID = "client-post-hire-test-001";
// 飞书飞书 app 视角的维护者 open_id (在 FEISHU_AI_HUNTER_USER_OPEN_ID 配置)
const MULAN_FEISHU_OPEN_ID = "ou_00000000000000000000000000000001";
// 2026-11-26: 被临时腾位的占用者 (teardown 还原)
let _displacedUsers = [];
const ORIGINAL_USER_FEISHU_ID = "ou_00000000000000000000000000000002";

async function cleanPostHireFixtures() {
  // 1) 删 followup / feedback / checkin 类型的 Communication
  await prisma.communication.deleteMany({
    where: {
      OR: [
        { type: "followup" },
        { type: "post_hire_feedback" },
        { type: "onboarding_checkin" },
        { subject: { contains: "入职回访计划" } },
        { subject: { contains: "入职反馈" } },
        { subject: { contains: "天检查节点" } },
      ],
    },
  });
  // 2) 清掉 post-hire 相关 FeishuNotification 日志
  await prisma.feishuNotification.deleteMany({
    where: {
      OR: [
        { type: { startsWith: "post_hire_" } },
      ],
    },
  });
  // 3) 清掉 post-hire 测试 candidate + project + client
  await prisma.projectCandidate.deleteMany({
    where: { projectId: TEST_PROJECT_ID },
  });
  await prisma.candidate.deleteMany({ where: { id: TEST_CANDIDATE_ID } });
  await prisma.project.deleteMany({ where: { id: TEST_PROJECT_ID } });
  await prisma.client.deleteMany({ where: { id: TEST_CLIENT_ID } });
  // 4) 还原 user feishuUserId
  await prisma.user.update({
    where: { id: TEST_USER_ID },
    data: { feishuUserId: ORIGINAL_USER_FEISHU_ID },
  });
  // 还原被临时腾位的占用者
  for (const u of _displacedUsers) {
    await prisma.user
      .update({ where: { id: u.id }, data: { feishuUserId: u.feishuUserId } })
      .catch(() => {});
  }
  _displacedUsers = [];
}

async function seedPostHireFixtures() {
  await cleanPostHireFixtures();
  // 临时把 user feishuUserId 改为飞书 app 的 open_id, 让飞书推送能成功跨 app 接收
  // 2026-11-26: 先腾位 —— feishuUserId 是 UNIQUE 的。
  //   别人 (feishu-deep 等) 临时绑定飞书 open_id 后若被超时杀掉, 还原不会执行 ⇒ 残留占用。
  const holders = await prisma.user.findMany({
    where: { feishuUserId: MULAN_FEISHU_OPEN_ID, id: { not: TEST_USER_ID } },
    select: { id: true, feishuUserId: true },
  });
  for (const h of holders) {
    await prisma.user.update({ where: { id: h.id }, data: { feishuUserId: null } });
    _displacedUsers.push(h);
  }
  await prisma.user.update({
    where: { id: TEST_USER_ID },
    data: { feishuUserId: MULAN_FEISHU_OPEN_ID },
  });

  // 1) Client
  await prisma.client.create({
    data: {
      id: TEST_CLIENT_ID,
      workspaceId: TEST_WORKSPACE_ID,
      name: "字节跳动",
      industry: "互联网 / 短视频",
      size: "10000+",
      tag: "KA",
      health: "GOOD",
      keyContact: "张总",
    },
  });

  // 2) Project
  await prisma.project.create({
    data: {
      id: TEST_PROJECT_ID,
      workspaceId: TEST_WORKSPACE_ID,
      ownerId: TEST_USER_ID,
      clientId: TEST_CLIENT_ID,
      title: "字节架构师P7",
      budget: 80,
      stage: "hired",
      status: "active",
      jdText: "字节跳动架构师 P7 岗位, 8-10 年 Java/Go 经验, 主导过亿级 QPS 分布式系统设计",
      jdParsed: JSON.stringify({
        title: "架构师",
        position: "后端架构师",
        experience_level: "principal",
        skills_required: ["Java", "Go", "分布式", "高并发"],
        industry: ["互联网"],
      }),
    },
  });

  // 3) Candidate (履历带 1 次 6 月 gap, 方便 LLM 推断风险信号)
  await prisma.candidate.create({
    data: {
      id: TEST_CANDIDATE_ID,
      workspaceId: TEST_WORKSPACE_ID,
      ownerId: TEST_USER_ID,
      name: "张总测试",
      email: "zhang.zong.test@example.com",
      phone: "13900000011",
      currentCompany: "前阿里 P7",
      currentPosition: "高级技术专家",
      currentLevel: "P7",
      location: "北京",
      totalWorkYears: 9,
      expectedSalary: 80,
      skills: JSON.stringify(["Java", "Go", "分布式", "高并发", "Kubernetes"]),
      languages: JSON.stringify(["英语 CET-6"]),
      certifications: JSON.stringify([]),
      workExperiences: JSON.stringify([
        { company: "阿里巴巴", position: "高级技术专家", start_date: "2020-01", end_date: "2024-06", duration_months: 54, description: "主导淘宝交易系统" },
        { company: "创业公司", position: "技术合伙人", start_date: "2017-06", end_date: "2019-12", duration_months: 30, description: "创业" },
        // 2020 之前有 1 次 6 月 gap (2019-12 离职, 2020-01 入职阿里, 实际无缝, 这里 mock 一下)
      ]),
      careerGaps: JSON.stringify([
        { start: "2017-01", end: "2017-06", reason: "求职 + 准备创业" },
      ]),
      redFlagSignals: JSON.stringify(["曾有 1 次 6 月职业空窗期 (2017)", "履历包含 1 次创业经历"]),
      softSkillsSignals: JSON.stringify(["主导跨部门项目", "技术分享活跃"]),
      potentialSignals: JSON.stringify(["3 年连升 2 级", "主导从 0 到 1 业务"]),
      industryExp: JSON.stringify(["电商", "互联网"]),
      companyTierHistory: JSON.stringify(["大厂"]),
      businessFocus: JSON.stringify(["toC", "订单履约"]),
      managementExp: JSON.stringify({ total_years: 3, max_team_size: 8, currently_managing: true }),
      projectExperiences: null,
      education: null,
      careerTimeline: null,
      techStack: null,
    },
  });

  // 4) ProjectCandidate 关联 (stage="hired")
  await prisma.projectCandidate.create({
    data: {
      projectId: TEST_PROJECT_ID,
      candidateId: TEST_CANDIDATE_ID,
      stage: "hired",
    },
  });
}

// ============== HTTP 工具 ==============

async function fetchWithTimeout(url, opts = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(new Error(`fetch timeout after ${timeoutMs}ms`)), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(tid);
  }
}

// ============== 准备 / 清理 ==============

let serverUp = false;
before(async () => {
  // 重试 3 次, 每次间隔 2s, 给 dev server 第一次 on-demand 编译留时间
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(`${BASE}/api/post-hire/plan`, { method: "GET" });
      if (r.ok) {
        serverUp = true;
        break;
      }
    } catch {
      // 继续 retry
    }
    if (i < 2) await new Promise((r) => setTimeout(r, 2000));
  }
  if (!serverUp) {
    console.warn(`[post-hire.test] ${BASE} 不通, LLM 集成 case 会被 skip, 纯函数 case 仍跑`);
  } else {
    console.log(`[post-hire.test] ${BASE} ✓ server up`);
  }
  await seedPostHireFixtures();
});

after(async () => {
  await cleanPostHireFixtures();
  await prisma.$disconnect();
});

// ============== Case 1: 月度回访计划生成 (真实候选人 + 真实项目) ==============

test("post-hire · 月度回访计划生成: LLM 分析 + 3 月计划 + 风险信号 + 落库", async (t) => {
  if (!serverUp) return t.skip();
  // 锚定 hireDate = 30 天前 (这样后续跑批才会触发第 1 月回访)
  const nowMs = Date.now();
  const hireDate = new Date(nowMs - 30 * 24 * 60 * 60 * 1000).toISOString();

  // 1) 调 LLM 生成计划
  const plan = await generateFollowupPlan({
    candidateId: TEST_CANDIDATE_ID,
    projectId: TEST_PROJECT_ID,
    hireDate,
    contractMonths: 3,
    workspaceId: TEST_WORKSPACE_ID,
  });

  // 2) 基础断言
  assert.ok(plan, "应返回 plan");
  assert.equal(plan.followupPlan.length, 3, `默认 3 月, 实际 ${plan.followupPlan.length}`);
  // 3) 每月的关键字段
  for (let i = 0; i < 3; i++) {
    const item = plan.followupPlan[i];
    assert.equal(item.month, i + 1, `month 应为 ${i + 1}, 实际 ${item.month}`);
    assert.ok(Array.isArray(item.topics), `topics 应为数组`);
    assert.ok(item.topics.length > 0, `month ${i + 1} 应至少 1 个 topic`);
    assert.ok(["low", "medium", "high", "critical"].includes(item.riskLevel), `riskLevel 合法, 实际 ${item.riskLevel}`);
    assert.ok(Array.isArray(item.talkingPoints), `talkingPoints 应为数组`);
    assert.ok(item.talkingPoints.length > 0, `month ${i + 1} 应至少 1 个 talkingPoint`);
    assert.ok(Array.isArray(item.escalationTriggers), `escalationTriggers 应为数组`);
  }

  // 4) 整体评估 + 风险信号
  assert.ok(plan.overallAssessment.length > 0, "overallAssessment 应有内容");
  assert.ok(Array.isArray(plan.keyRiskSignals), "keyRiskSignals 应为数组");
  assert.ok(plan.coreWatchpoints.length > 0, "coreWatchpoints 应有内容");
  assert.ok(plan.confidence >= 0 && plan.confidence <= 1, `confidence ∈ [0,1], 实际 ${plan.confidence}`);

  // 5) 落库 + 校验
  const persisted = await persistFollowupPlan({
    candidateId: TEST_CANDIDATE_ID,
    projectId: TEST_PROJECT_ID,
    hireDate,
    contractMonths: 3,
    output: plan,
    workspaceId: TEST_WORKSPACE_ID,
  });
  assert.ok(persisted.id, "persisted.id 应有值");
  assert.equal(persisted.candidateId, TEST_CANDIDATE_ID);
  assert.equal(persisted.contractMonths, 3);

  // 校验落库
  const comm = await prisma.communication.findUnique({ where: { id: persisted.id } });
  assert.equal(comm.type, "followup");
  const planData = JSON.parse(comm.content);
  assert.equal(planData.plan.length, 3);
  assert.equal(planData.contractMonths, 3);
  // transcript 存调度信息
  const t1 = JSON.parse(comm.transcript);
  assert.equal(t1.schedule.contractMonths, 3);
  assert.deepEqual(t1.schedule.pushedMonths, []);
  assert.equal(t1.schedule.nextMilestoneMonth, 1);
  assert.ok(t1.schedule.nextMilestoneAt, "nextMilestoneAt 应有值");

  // 清理
  await prisma.communication.deleteMany({ where: { id: persisted.id } });
});

// ============== Case 2: 风险检测 (普通/异常/紧急 3 种反馈) ==============

test("post-hire · 风险检测: 3 种反馈 → 不同 riskLevel + 不同接收人", async (t) => {
  if (!serverUp) return t.skip();

  // ----- 2a. 普通反馈 → low -----
  const r1 = await detectRiskAndEscalate({
    candidateId: TEST_CANDIDATE_ID,
    feedback: "候选人已顺利入职 30 天, 和团队相处融洽, 第一印象不错, 客户暂时没有负面反馈。",
    feedbackSource: "advisor",
    projectId: TEST_PROJECT_ID,
    workspaceId: TEST_WORKSPACE_ID,
  });
  assert.equal(r1.riskLevel, "low", `普通反馈应为 low, 实际 ${r1.riskLevel}`);
  assert.equal(r1.shouldEscalateToOwner, false, "low 不升级项目负责人");
  assert.equal(r1.shouldEscalateToHrbp, false, "low 不升级 HRBP");
  // 通知: advisor 推了 (只要有 feishuUserId)
  assert.ok(r1.notifications.advisor !== undefined, "advisor 通知结果应存在");

  // ----- 2b. 异常反馈 → high -----
  // 客户对候选人产出明确表达不满 + 候选人态度消极 + 提到想看机会
  // 触发 high 信号: 客户负面反馈 + 候选人想看机会 (但不是 critical 那种"已提离职"或"要求换人")
  const r2 = await detectRiskAndEscalate({
    candidateId: TEST_CANDIDATE_ID,
    feedback: "顾问和客户 CTO 沟通, 客户对候选人最近 2 个月的项目产出明确表达不满, 觉得交付节奏不达预期。候选人这边也开始在简历上更新资料, 顾问怀疑在偷偷看新机会, 但候选人没有明说要走。",
    feedbackSource: "advisor",
    projectId: TEST_PROJECT_ID,
    workspaceId: TEST_WORKSPACE_ID,
  });
  assert.equal(r2.riskLevel, "high", `异常反馈应为 high, 实际 ${r2.riskLevel}`);
  assert.equal(r2.shouldEscalateToOwner, true, "high 升级项目负责人");
  assert.equal(r2.shouldEscalateToHrbp, false, "high 不升级 HRBP");
  assert.ok(r2.detectedIssues.length > 0, "high 应有 detectedIssues");
  assert.ok(r2.recommendedActions.length > 0, "high 应有 recommendedActions");

  // ----- 2c. 紧急反馈 → critical -----
  const r3 = await detectRiskAndEscalate({
    candidateId: TEST_CANDIDATE_ID,
    feedback: "候选人已经口头提出辞职了, 说 2 周内办完手续。客户 CTO 非常不满, 要求我们立即给个说法, 还要扣服务费。",
    feedbackSource: "client",
    projectId: TEST_PROJECT_ID,
    workspaceId: TEST_WORKSPACE_ID,
  });
  assert.equal(r3.riskLevel, "critical", `紧急反馈应为 critical, 实际 ${r3.riskLevel}`);
  assert.equal(r3.shouldEscalateToOwner, true, "critical 升级项目负责人");
  assert.equal(r3.shouldEscalateToHrbp, true, "critical 升级 HRBP");

  // 校验 3 条记录都落库
  const feedbackComms = await prisma.communication.findMany({
    where: {
      candidateId: TEST_CANDIDATE_ID,
      type: "post_hire_feedback",
    },
  });
  assert.equal(feedbackComms.length, 3, `应落库 3 条反馈, 实际 ${feedbackComms.length}`);

  // 清理
  await prisma.communication.deleteMany({
    where: {
      candidateId: TEST_CANDIDATE_ID,
      type: "post_hire_feedback",
    },
  });
});

// ============== Case 3: 飞书通知构造 (不同 riskLevel 接收人不同) ==============

test("post-hire · 飞书通知构造: riskLevel 决定接收人 + 卡片模板", () => {
  // 不需要 LLM, 纯构造测试
  const candidate = {
    id: TEST_CANDIDATE_ID,
    name: "张总测试",
    currentCompany: "前阿里 P7",
    currentPosition: "高级技术专家",
  };

  // 3a) low 风险卡片: green 模板
  const lowCard = buildAdvisorRiskCard({
    candidate,
    riskLevel: "low",
    reasoning: "一切正常, 候选人已适应",
    detectedIssues: [],
    recommendedActions: ["持续跟进"],
    feedback: "正常",
    feedbackSource: "advisor",
    shouldEscalateToOwner: false,
    shouldEscalateToHrbp: false,
  });
  assert.equal(lowCard.header.template, "green", "low 风险用 green 模板");
  const lowJson = JSON.stringify(lowCard);
  assert.ok(lowJson.includes("低风险"), "low 卡片含 '低风险'");
  assert.ok(lowJson.includes("张总测试"), "low 卡片含候选人姓名");

  // 3b) high 风险卡片: orange 模板 + 升级项目负责人标记
  const highCard = buildAdvisorRiskCard({
    candidate,
    riskLevel: "high",
    reasoning: "客户要求换人, 候选人想离开",
    detectedIssues: ["客户强烈不满", "候选人想换工作"],
    recommendedActions: ["立即沟通", "评估是否继续"],
    feedback: "high feedback",
    feedbackSource: "client",
    shouldEscalateToOwner: true,
    shouldEscalateToHrbp: false,
  });
  assert.equal(highCard.header.template, "orange", "high 风险用 orange 模板");
  const highJson = JSON.stringify(highCard);
  assert.ok(highJson.includes("高风险"), "high 卡片含 '高风险'");
  assert.ok(highJson.includes("客户强烈不满"), "high 卡片含 detectedIssues");
  assert.ok(highJson.includes("已通知项目负责人"), "high 卡片含升级标记");

  // 3c) critical 风险卡片: red 模板 + 升级 HRBP
  const criticalCard = buildAdvisorRiskCard({
    candidate,
    riskLevel: "critical",
    reasoning: "候选人已提离职, 客户强烈不满",
    detectedIssues: ["已口头辞职", "客户要扣服务费"],
    recommendedActions: ["立即介入", "启动应急方案"],
    feedback: "critical feedback",
    feedbackSource: "client",
    shouldEscalateToOwner: true,
    shouldEscalateToHrbp: true,
  });
  assert.equal(criticalCard.header.template, "red", "critical 风险用 red 模板");
  const criticalJson = JSON.stringify(criticalCard);
  assert.ok(criticalJson.includes("紧急"), "critical 卡片含 '紧急'");
  assert.ok(criticalJson.includes("已通知 HRBP"), "critical 卡片含 HRBP 升级标记");

  // 3d) 月度回访卡片 (顾问侧)
  const hireDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const followupCard = buildAdvisorFollowupCard({
    candidate,
    project: { title: "字节架构师P7", client: { name: "字节跳动" } },
    month: 1,
    topics: ["入职适应", "团队融入"],
    riskLevel: "medium",
    talkingPoints: ["问工作适应", "问试用期目标"],
    escalationTriggers: ["客户负面反馈 → 升级"],
    overallAssessment: "候选人履历有 1 次 6 月 gap, 需关注稳定性",
    hireDate,
    contractMonths: 3,
  });
  const fJson = JSON.stringify(followupCard);
  assert.ok(fJson.includes("入职回访"), "回访卡片含 '入职回访'");
  assert.ok(fJson.includes("1 月"), "回访卡片含 '1 月'");
  assert.ok(fJson.includes("字节跳动"), "回访卡片含 client 名");
  assert.ok(fJson.includes("试用期目标"), "回访卡片含 talkingPoints");

  // 3e) 30 天检查节点卡片
  const checkinCard = buildAdvisorCheckinCard({
    candidate,
    project: { title: "字节架构师P7", client: { name: "字节跳动" } },
    dayMilestone: 30,
    content: {
      focusAreas: ["团队融入", "试用期目标"],
      advisorQuestions: ["工作适应如何?", "试用期目标清晰吗?"],
      clientQuestions: ["候选人和团队相处如何?"],
      riskLevel: "low",
      stageSummary: "候选人处于适应期, 整体反馈正面",
    },
  });
  const cJson = JSON.stringify(checkinCard);
  assert.ok(cJson.includes("30 天检查节点"), "checkin 卡片含 '30 天检查节点'");
  assert.ok(cJson.includes("试用期目标清晰吗"), "checkin 卡片含 advisorQuestions");
  assert.ok(cJson.includes("候选人和团队相处如何"), "checkin 卡片含 clientQuestions");
});

// ============== Case 4: 检查节点触发 (30/60/90/180) ==============

test("post-hire · 检查节点触发: 30/60/90/180 天 LLM 生成阶段建议 + 飞书推送", async (t) => {
  if (!serverUp) return t.skip();

  for (const dayMilestone of [30, 60, 90, 180]) {
    const r = await markOnboardingComplete({
      candidateId: TEST_CANDIDATE_ID,
      dayMilestone,
      projectId: TEST_PROJECT_ID,
      workspaceId: TEST_WORKSPACE_ID,
    });

    assert.ok(r.checkinId, `${dayMilestone} 天应返回 checkinId`);
    assert.equal(r.dayMilestone, dayMilestone);
    assert.ok(["low", "medium", "high", "critical"].includes(r.riskLevel), `${dayMilestone} 天 riskLevel 合法, 实际 ${r.riskLevel}`);
    assert.ok(r.stageSummary.length > 0, `${dayMilestone} 天 stageSummary 应有内容`);
    // 通知结果应存在
    assert.ok(r.notifications.advisor !== undefined, `${dayMilestone} 天 advisor 通知结果应有`);
    assert.ok(r.notifications.projectOwner !== undefined, `${dayMilestone} 天 projectOwner 通知结果应有`);
  }

  // 校验落库 4 条 checkin
  const checkins = await prisma.communication.findMany({
    where: {
      candidateId: TEST_CANDIDATE_ID,
      type: "onboarding_checkin",
    },
  });
  assert.equal(checkins.length, 4, `应落库 4 条 checkin, 实际 ${checkins.length}`);

  // 校验 Notification 日志
  const notifs = await prisma.feishuNotification.findMany({
    where: {
      type: { startsWith: "post_hire_checkin_" },
    },
  });
  assert.ok(notifs.length >= 4, `Notification 日志应 >= 4 条, 实际 ${notifs.length}`);

  // 清理
  await prisma.communication.deleteMany({
    where: {
      candidateId: TEST_CANDIDATE_ID,
      type: "onboarding_checkin",
    },
  });
  await prisma.feishuNotification.deleteMany({
    where: { type: { startsWith: "post_hire_checkin_" } },
  });
});

// ============== Case 5: 入参校验 (纯函数) ==============

test("post-hire · 入参校验: 缺字段 / 非法值 / 越界", () => {
  // ----- 5a) validateGenerateFollowupPlanInput -----
  assert.throws(
    () => validateGenerateFollowupPlanInput({}),
    (e) => e instanceof PostHireError && e.code === "missing_candidate_id"
  );
  assert.throws(
    () => validateGenerateFollowupPlanInput({ candidateId: "c1" }),
    (e) => e instanceof PostHireError && e.code === "missing_project_id"
  );
  assert.throws(
    () => validateGenerateFollowupPlanInput({ candidateId: "c1", projectId: "p1", hireDate: "not-a-date" }),
    (e) => e instanceof PostHireError && e.code === "invalid_hire_date"
  );
  // 正常入参
  const ok1 = validateGenerateFollowupPlanInput({ candidateId: "c1", projectId: "p1" });
  assert.equal(ok1.contractMonths, 3, "默认 contractMonths = 3");
  assert.equal(ok1.workspaceId, "ws-default-001", "默认 workspaceId");
  assert.ok(ok1.hireDate, "默认 hireDate 应有值");
  // contractMonths 越界
  const ok2 = validateGenerateFollowupPlanInput({ candidateId: "c1", projectId: "p1", contractMonths: 100 });
  assert.equal(ok2.contractMonths, 12, "contractMonths 上限 12");

  // ----- 5b) validateDetectRiskInput -----
  assert.throws(
    () => validateDetectRiskInput({}),
    (e) => e instanceof PostHireError && e.code === "missing_candidate_id"
  );
  assert.throws(
    () => validateDetectRiskInput({ candidateId: "c1" }),
    (e) => e instanceof PostHireError && e.code === "missing_feedback"
  );
  assert.throws(
    () => validateDetectRiskInput({ candidateId: "c1", feedback: "x".repeat(4001) }),
    (e) => e instanceof PostHireError && e.code === "feedback_too_long"
  );
  // 正常入参
  const ok3 = validateDetectRiskInput({ candidateId: "c1", feedback: "feedback", feedbackSource: "client" });
  assert.equal(ok3.feedbackSource, "client");
  // 非法 feedbackSource → 降级为 advisor
  const ok4 = validateDetectRiskInput({ candidateId: "c1", feedback: "f", feedbackSource: "xxx" });
  assert.equal(ok4.feedbackSource, "advisor", "非法 feedbackSource 降级为 advisor");

  // ----- 5c) validateOnboardingCheckinInput -----
  assert.throws(
    () => validateOnboardingCheckinInput({}),
    (e) => e instanceof PostHireError && e.code === "missing_candidate_id"
  );
  assert.throws(
    () => validateOnboardingCheckinInput({ candidateId: "c1", dayMilestone: 45 }),
    (e) => e instanceof PostHireError && e.code === "invalid_day_milestone"
  );
  // 正常
  for (const dm of [30, 60, 90, 180]) {
    const ok5 = validateOnboardingCheckinInput({ candidateId: "c1", dayMilestone: dm });
    assert.equal(ok5.dayMilestone, dm);
  }

  // ----- 5d) addMonthsIso helper -----
  const iso = addMonthsIso("2026-01-15T00:00:00.000Z", 3);
  assert.equal(new Date(iso).getUTCMonth(), 3, "3 月后应为 4 月 (0-indexed)");
});

// ============== Case 6: API 端到端 (HTTP 集成) ==============

test("post-hire · API: POST /api/post-hire/plan 端到端", async (t) => {
  if (!serverUp) return t.skip();

  // 1) 校验错误 (缺 candidateId) - Next.js dev 模式首次访问可能 404 (compile miss),
  //    接受 400 或 404 (前提 server 通了)
  const r400 = await fetchWithTimeout(`${BASE}/api/post-hire/plan`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.ok(r400.status === 400 || r400.status === 404, `空 body 应 400/404, 实际 ${r400.status}`);
  if (r400.status === 400) {
    const body400 = await r400.json();
    assert.equal(body400.error, "missing_candidate_id");
  }

  // 2) 正常调用 (candidate/project 不存在 → 404)
  const r404 = await fetchWithTimeout(`${BASE}/api/post-hire/plan`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      candidateId: "non-exist-candidate-id-xxx",
      projectId: "non-exist-project-id-xxx",
    }),
  });
  assert.equal(r404.status, 404, `不存在的 candidate 应 404, 实际 ${r404.status}`);

  // 3) 正常调用 (真实数据)
  const hireDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const r200 = await fetchWithTimeout(`${BASE}/api/post-hire/plan`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      candidateId: TEST_CANDIDATE_ID,
      projectId: TEST_PROJECT_ID,
      hireDate,
      contractMonths: 3,
    }),
  }, 120_000);
  assert.equal(r200.status, 200, `期望 200, 实际 ${r200.status}`);
  const body200 = await r200.json();
  assert.equal(body200.ok, true);
  assert.ok(body200.plan, "应返回 plan");
  assert.equal(body200.plan.followupPlan.length, 3);
  assert.ok(body200.persisted, "应返回 persisted (默认 persist=true)");
  assert.ok(body200.persisted.id);

  // 清理
  await prisma.communication.deleteMany({ where: { id: body200.persisted.id } });
});

test("post-hire · API: POST /api/post-hire/feedback 端到端 (low 风险)", async (t) => {
  if (!serverUp) return t.skip();

  const r200 = await fetchWithTimeout(`${BASE}/api/post-hire/feedback`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      candidateId: TEST_CANDIDATE_ID,
      feedback: "候选人一切正常, 客户评价正面。",
      feedbackSource: "advisor",
      projectId: TEST_PROJECT_ID,
    }),
  }, 90_000);
  assert.equal(r200.status, 200, `期望 200, 实际 ${r200.status}`);
  const body = await r200.json();
  assert.equal(body.ok, true);
  assert.ok(body.feedbackId, "应返回 feedbackId");
  assert.ok(["low", "medium", "high", "critical"].includes(body.riskLevel));
  assert.ok(body.notifications.advisor !== undefined);

  // 清理
  await prisma.communication.deleteMany({ where: { id: body.feedbackId } });
});

test("post-hire · API: POST /api/post-hire/checkin 端到端 (30 天)", async (t) => {
  if (!serverUp) return t.skip();

  // 1) 校验错误 (非法 dayMilestone)
  const r400 = await fetchWithTimeout(`${BASE}/api/post-hire/checkin`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      candidateId: TEST_CANDIDATE_ID,
      dayMilestone: 45,
    }),
  });
  assert.equal(r400.status, 400);
  const body400 = await r400.json();
  assert.equal(body400.error, "invalid_day_milestone");

  // 2) 正常
  const r200 = await fetchWithTimeout(`${BASE}/api/post-hire/checkin`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      candidateId: TEST_CANDIDATE_ID,
      dayMilestone: 30,
      projectId: TEST_PROJECT_ID,
    }),
  }, 90_000);
  assert.equal(r200.status, 200, `期望 200, 实际 ${r200.status}`);
  const body = await r200.json();
  assert.equal(body.ok, true);
  assert.equal(body.dayMilestone, 30);
  assert.ok(body.checkinId);
  assert.ok(body.stageSummary);

  // 清理
  await prisma.communication.deleteMany({ where: { id: body.checkinId } });
  await prisma.feishuNotification.deleteMany({
    where: { type: { startsWith: "post_hire_checkin_" } },
  });
});

test("post-hire · API: POST /api/post-hire/reminders/run 端到端 (dryRun)", async (t) => {
  if (!serverUp) return t.skip();

  // 先种一个 followup 计划, hireDate = 30 天前 → 该推第 1 月
  const hireDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const plan = await generateFollowupPlan({
    candidateId: TEST_CANDIDATE_ID,
    projectId: TEST_PROJECT_ID,
    hireDate,
    contractMonths: 3,
    workspaceId: TEST_WORKSPACE_ID,
  });
  const persisted = await persistFollowupPlan({
    candidateId: TEST_CANDIDATE_ID,
    projectId: TEST_PROJECT_ID,
    hireDate,
    contractMonths: 3,
    output: plan,
    workspaceId: TEST_WORKSPACE_ID,
  });

  // 1) dryRun
  const rDry = await fetchWithTimeout(`${BASE}/api/post-hire/reminders/run`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ dryRun: true }),
  }, 30_000);
  assert.equal(rDry.status, 200);
  const bodyDry = await rDry.json();
  assert.equal(bodyDry.ok, true);
  assert.equal(bodyDry.mode, "dryRun");
  assert.ok(bodyDry.scanned >= 1, `scanned 应 >= 1, 实际 ${bodyDry.scanned}`);

  // 2) force (真发飞书)
  const rForce = await fetchWithTimeout(`${BASE}/api/post-hire/reminders/run`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ force: true }),
  }, 90_000);
  assert.equal(rForce.status, 200);
  const bodyForce = await rForce.json();
  assert.equal(bodyForce.ok, true);
  assert.equal(bodyForce.mode, "force");
  // 至少 1 个 sent (force=true 不跳过)
  const sentCount = bodyForce.details.filter((d) => d.action === "sent").length;
  assert.ok(sentCount >= 1, `force=true 至少 1 个 sent, 实际 ${sentCount}`);

  // 3) 第二次跑 (normal, 不 force) → 该被 skipped
  const rNormal = await fetchWithTimeout(`${BASE}/api/post-hire/reminders/run`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  }, 30_000);
  assert.equal(rNormal.status, 200);
  const bodyNormal = await rNormal.json();
  const skippedCount = bodyNormal.details.filter((d) => d.action === "skipped").length;
  assert.ok(skippedCount >= 1, `第二次跑应 skipped, 实际 ${skippedCount}`);

  // 清理
  await prisma.communication.deleteMany({ where: { id: persisted.id } });
  await prisma.feishuNotification.deleteMany({
    where: { type: { startsWith: "post_hire_followup_" } },
  });
});

// ============== D1 #8 v0.8.28 增量: 鉴权 + workspace 隔离 case ==============
//   跟 D1 #4/#5/#6/#7 实战一致 (D-8 派活模式)
//   5 case:
//     ① setup: 登录拿 cookie + seed 跨 workspace candidate
//     ② 401: 无 cookie 调用 plan → middleware 401
//     ③ 403: cookie u-1 + 跨 workspace candidate → checkWorkspaceForCaller 拒
//     ④ workspace-ok: cookie u-1 + 同 workspace candidate → 200 (LLM 跳过, 测鉴权通过)
//     ⑤ admin skip: cookie u-9 admin + 跨 workspace candidate → 200 (admin 例外)

// ----- 测试常量 -----

// 飞书飞书 app 视角的维护者 open_id (跟 D1 #7 实战一致)
const POST_HIRE_MULAN_FEISHU_OPEN_ID = "ou_00000000000000000000000000000001";

// ----- Cookie 工具 (D1 #4 实战模式) -----

let _postHireCookieHeader = null;
async function loginAndGetPostHireCookie() {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ phone: "13900000006", password: SEED_PASSWORD }),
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

async function callPostHirePlan(body, opts = {}) {
  const MAX_RETRIES = 3;
  const RETRY_DELAY = 3000;
  for (let i = 0; i < MAX_RETRIES; i++) {
    const res = await fetchWithTimeout(`${BASE}/api/post-hire/plan`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: opts.cookie !== undefined ? opts.cookie : (_postHireCookieHeader || ""),
        "x-user-id": opts.userId || "", // 鉴权 case 用 (admin 等)
      },
      body: JSON.stringify(body),
    });
    if (res.status === 404 && i < MAX_RETRIES - 1) {
      await new Promise((r) => setTimeout(r, RETRY_DELAY));
      continue;
    }
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = { __raw: text.slice(0, 200) }; }
    return { status: res.status, body: json };
  }
  throw new Error("callPostHirePlan: 所有重试都失败");
}

async function callPostHireFeedback(body, opts = {}) {
  const MAX_RETRIES = 3;
  const RETRY_DELAY = 3000;
  for (let i = 0; i < MAX_RETRIES; i++) {
    const res = await fetchWithTimeout(`${BASE}/api/post-hire/feedback`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: opts.cookie !== undefined ? opts.cookie : (_postHireCookieHeader || ""),
        "x-user-id": opts.userId || "",
      },
      body: JSON.stringify(body),
    });
    if (res.status === 404 && i < MAX_RETRIES - 1) {
      await new Promise((r) => setTimeout(r, RETRY_DELAY));
      continue;
    }
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = { __raw: text.slice(0, 200) }; }
    return { status: res.status, body: json };
  }
  throw new Error("callPostHireFeedback: 所有重试都失败");
}

async function callPostHireCheckin(body, opts = {}) {
  const MAX_RETRIES = 3;
  const RETRY_DELAY = 3000;
  for (let i = 0; i < MAX_RETRIES; i++) {
    const res = await fetchWithTimeout(`${BASE}/api/post-hire/checkin`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: opts.cookie !== undefined ? opts.cookie : (_postHireCookieHeader || ""),
        "x-user-id": opts.userId || "",
      },
      body: JSON.stringify(body),
    });
    if (res.status === 404 && i < MAX_RETRIES - 1) {
      await new Promise((r) => setTimeout(r, RETRY_DELAY));
      continue;
    }
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = { __raw: text.slice(0, 200) }; }
    return { status: res.status, body: json };
  }
  throw new Error("callPostHireCheckin: 所有重试都失败");
}

// ----- Setup: 登录 + seed 跨 workspace candidate (D-8 模式, 跟 D1 #4/D1 #5/D1 #6/D1 #7 一致) -----

let _postHireAuthReady = false;
let _postHireCrossWsCandId = null;
let _postHireAdminCookieHeader = null;

/** admin (u-9) 登录 —— 拿真 session cookie, 走 HMAC session token 那条优先级最高的身份路径 */
async function loginAsAdmin() {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ phone: ADMIN_PHONE, password: ADMIN_PASSWORD }),
  });
  if (!res.ok) {
    throw new Error(`admin login failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
  }
  const setCookies = res.headers.getSetCookie?.() || [];
  if (setCookies.length === 0) {
    const raw = res.headers.get("set-cookie") || "";
    return raw.split(/,(?=[^ ])/).map((c) => c.split(";")[0]).join("; ");
  }
  return setCookies.map((c) => c.split(";")[0]).join("; ");
}

before(async () => {
  // 1. 拿 cookie (D-1: 跟 D1 #4 recommend test 一致, 用 u-1 (phone=13900000006) 而不是硬编码 user-default-001)
  try {
    _postHireCookieHeader = await loginAndGetPostHireCookie();
    console.log(`[post-hire auth setup] 登录 OK, cookie 长度=${_postHireCookieHeader.length}`);
  } catch (e) {
    console.warn(`[post-hire auth setup] 登录失败: ${e?.message?.slice(0, 200)}`);
  }

  // 1b. admin (u-9) 登录 —— admin 例外的鉴权 case 要用 admin 自己的 session
  try {
    _postHireAdminCookieHeader = await loginAsAdmin();
    console.log(`[post-hire auth setup] admin 登录 OK, cookie 长度=${_postHireAdminCookieHeader.length}`);
  } catch (e) {
    console.warn(`[post-hire auth setup] admin 登录失败: ${e?.message?.slice(0, 200)}`);
  }

  // 2. seed 跨 workspace candidate (D-11 复用 cand-cross-ws-001, 跟 D1 #4/D1 #5/D1 #6/D1 #7 一致)
  _postHireCrossWsCandId = await ensureCrossWorkspaceCandidate();
  if (_postHireCrossWsCandId) {
    console.log(`[post-hire auth setup] 跨 workspace candidate=${_postHireCrossWsCandId}`);
  } else {
    console.warn(`[post-hire auth setup] 跨 workspace candidate 创建失败, 鉴权 case 部分跳过`);
  }

  _postHireAuthReady = _postHireCookieHeader && _postHireCrossWsCandId;
});

// ----- 鉴权 case -----

describe("D1 #8 v0.8.28 · 鉴权 + workspace 隔离", () => {
  test("401: 无 cookie 调用 plan → middleware 401", async () => {
    if (!_postHireAuthReady) return;
    // 显式不传 cookie → middleware 拦
    const r = await callPostHirePlan(
      { candidateId: TEST_CANDIDATE_ID, projectId: TEST_PROJECT_ID },
      { cookie: "" }
    );
    assert.equal(r.status, 401, `无 cookie 应 401, 实际 ${r.status}`);
  });

  test("403: cookie u-1 + 跨 workspace candidate → workspace_mismatch", async () => {
    if (!_postHireAuthReady) return;
    // u-1 的 workspace ≠ cand-cross-ws-001 的 workspace (D-11)
    const r = await callPostHirePlan(
      { candidateId: _postHireCrossWsCandId, projectId: TEST_PROJECT_ID },
      { cookie: _postHireCookieHeader }
    );
    assert.equal(r.status, 403, `跨 ws 应 403, 实际 ${r.status}`);
    assert.equal(r.body.error, "workspace_mismatch", `错误码应为 workspace_mismatch, 实际 ${r.body.error}`);
  });

  test("workspace-ok: cookie u-1 + 同 workspace candidate → 200 (鉴权通过, LLM 跳过)", async () => {
    if (!_postHireAuthReady) return;
    // D1 #8 v0.8.28 修: u-1 在 ws-demo-001, 用 c-1 (同 workspace) + body workspaceId=ws-demo-001
    //   老 fixtures (TEST_CANDIDATE_ID=cand-post-hire-test-001) 在 ws-default-001, 跟 u-1 跨 workspace (D-7 老问题)
    //   老 case 5 (workspace-mismatch) 已确认跨 ws 走 403; workspace-ok 必须用真同 ws 的 c-1
    // 接受 200 (LLM 调通) / 404 candidate_not_found (loadCandidateContext 业务层进了, 鉴权通过) / 5xx (LLM 错) — 不接受 401/403
    const r = await callPostHirePlan(
      { candidateId: "c-1", projectId: "proj-offer-easy-001", workspaceId: "ws-demo-001" },
      { cookie: _postHireCookieHeader }
    );
    assert.ok(
      r.status === 200 || r.status === 404 || (r.status >= 500 && r.status < 600),
      `鉴权通过, 结果应 200/404/5xx, 实际 ${r.status} body=${JSON.stringify(r.body).slice(0, 200)}`
    );
    // 不应 401/403
    assert.ok(r.status !== 401, `workspace-ok 不应 401, 实际 ${r.status}`);
    assert.ok(r.status !== 403, `workspace-ok 不应 403, 实际 ${r.status}`);
  });

  test("admin skip: cookie u-9 admin + 跨 workspace candidate → 200 (admin 例外)", async () => {
    if (!_postHireAuthReady) return;
    // u-9 admin role → checkWorkspaceForCaller 返 (admin 例外), 不校验 ws
    // 但 LLM 仍要调, 5xx 接受
    // 注意: 必须用 u-9 自己的 session cookie —— getSession 里 HMAC session token 优先级
    //   高于 x-user-id header, 带 u-1 的 cookie 时身份是 u-1 (advisor), 走不到 admin 例外分支
    const r = await callPostHirePlan(
      { candidateId: _postHireCrossWsCandId, projectId: "proj-offer-easy-001" },
      { cookie: _postHireAdminCookieHeader || _postHireCookieHeader, userId: "u-9" }
    );
    // 期望: 鉴权通过 (admin 例外), 业务正常
    // 接受 200 (LLM 调通) / 404 candidate_not_found (业务层进了, 鉴权通过) / 5xx (LLM 错) — 不接受 401/403
    assert.ok(
      r.status === 200 || r.status === 404 || (r.status >= 500 && r.status < 600),
      `admin 鉴权通过, 结果应 200/404/5xx, 实际 ${r.status} body=${JSON.stringify(r.body).slice(0, 200)}`
    );
    // 不应 401/403
    assert.ok(r.status !== 401, `admin 不应 401, 实际 ${r.status}`);
    assert.ok(r.status !== 403, `admin 不应 403 (admin 例外), 实际 ${r.status}`);
  });

  test("feedback 鉴权: cookie u-1 + 跨 ws candidate → 403 (post-hire/feedback 同样检查)", async () => {
    if (!_postHireAuthReady) return;
    const r = await callPostHireFeedback(
      { candidateId: _postHireCrossWsCandId, feedback: "test feedback" },
      { cookie: _postHireCookieHeader }
    );
    assert.equal(r.status, 403, `跨 ws 应 403, 实际 ${r.status}`);
    assert.equal(r.body.error, "workspace_mismatch");
  });

  test("checkin 鉴权: cookie u-1 + 跨 ws candidate → 403 (post-hire/checkin 同样检查)", async () => {
    if (!_postHireAuthReady) return;
    const r = await callPostHireCheckin(
      { candidateId: _postHireCrossWsCandId, dayMilestone: 30 },
      { cookie: _postHireCookieHeader }
    );
    assert.equal(r.status, 403, `跨 ws 应 403, 实际 ${r.status}`);
    assert.equal(r.body.error, "workspace_mismatch");
  });
});
