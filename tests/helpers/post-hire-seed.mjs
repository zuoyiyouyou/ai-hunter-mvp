// tests/helpers/post-hire-seed.mjs
// 灌入 post-hire 工具测试用的 fixtures:
//   - 1 个候选人 (张总测试, ws-default-001, owner=user-default-001)
//   - 1 个项目 (字节架构师P7, ws-default-001, owner=user-default-001)
//   - ProjectCandidate 关联 stage="hired"
//   - 1 个跨 workspace 候选人 (cand-cross-ws-001, 复用 D1 #4 创建的)
//
// 用法:
//   import {
//     seedPostHireFixtures,
//     clearPostHireFixtures,
//     ensureCrossWorkspaceCandidate,
//     POST_HIRE_FIXTURE_CANDIDATE_ID,
//     POST_HIRE_FIXTURE_PROJECT_ID,
//     POST_HIRE_FIXTURE_CROSS_WS_CANDIDATE_ID,
//   } from "./helpers/post-hire-seed.mjs";
//
// D1 #8 v0.8.28 增量 (跟 D1 #4/#5/#6/#7 实战一致):
//   - fixtures seed user 改用 u-1 (跟 e2e cookie 对齐, D-10 实战铁律)
//   - 跨 workspace candidate 复用 cand-cross-ws-001 (D-11 实战铁律, D1 #4 创建)
//   - clear 用 try/catch 吞错 (D-3 老问题, 跟 D1 #4/D1 #5/D1 #6/D1 #7 一致)

import { PrismaClient } from "@prisma/client";

let _prisma = null;
function getPrisma() {
  if (!_prisma) _prisma = new PrismaClient();
  return _prisma;
}

// 测试 fixture ID (固定, 便于复用 + 清理)
export const POST_HIRE_FIXTURE_CANDIDATE_ID = "cand-post-hire-test-001";
export const POST_HIRE_FIXTURE_PROJECT_ID = "proj-post-hire-test-001";
export const POST_HIRE_FIXTURE_CLIENT_ID = "client-post-hire-test-001";
// 跨 workspace candidate 复用 D1 #4 创建的 cand-cross-ws-001
export const POST_HIRE_FIXTURE_CROSS_WS_CANDIDATE_ID = "cand-cross-ws-001";

/**
 * 清空 post-hire 测试相关数据
 *
 * D1 #8 v0.8.28 修: 失败吞错, 不 throw (D-3 老问题 — fixture clear 偶发 FK constraint 失败)
 *   - 各 step 单独 try/catch, 失败只 warning, 不断后续 step
 */
export async function clearPostHireFixtures() {
  const prisma = getPrisma();
  const steps = [
    ["communication (post-hire)", () =>
      prisma.communication.deleteMany({
        where: {
          OR: [
            { type: "followup" },
            { type: "post_hire_feedback" },
            { type: "onboarding_checkin" },
            { subject: { contains: "入职回访计划" } },
            { subject: { contains: "入职反馈" } },
            { subject: { contains: "天检查节点" } },
            { candidateId: POST_HIRE_FIXTURE_CROSS_WS_CANDIDATE_ID },
          ],
        },
      })],
    ["feishuNotification (post-hire)", () =>
      prisma.feishuNotification.deleteMany({
        where: { type: { startsWith: "post_hire_" } },
      })],
    ["projectCandidate (本 fixture)", () =>
      prisma.projectCandidate.deleteMany({
        where: {
          OR: [
            { candidateId: POST_HIRE_FIXTURE_CANDIDATE_ID },
            { projectId: POST_HIRE_FIXTURE_PROJECT_ID },
          ],
        },
      })],
    ["candidate (本 fixture)", () =>
      prisma.candidate.deleteMany({ where: { id: POST_HIRE_FIXTURE_CANDIDATE_ID } })],
    ["project (本 fixture)", () =>
      prisma.project.deleteMany({ where: { id: POST_HIRE_FIXTURE_PROJECT_ID } })],
    ["client (本 fixture)", () =>
      prisma.client.deleteMany({ where: { id: POST_HIRE_FIXTURE_CLIENT_ID } })],
  ];
  for (const [name, fn] of steps) {
    try {
      await fn();
    } catch (e) {
      console.warn(`[clearPostHireFixtures] ${name} 清失败 (D-3 老问题, 忽略): ${e?.message?.slice(0, 100)}`);
    }
  }
}

/**
 * 灌入 fixtures
 * 返回 { candidateId, projectId, crossWsCandidateId, workspaceId }
 */
export async function seedPostHireFixtures() {
  const prisma = getPrisma();
  const { workspaceId, userId } = await getTestContext();

  // ---- 1. Client ----
  await prisma.client.upsert({
    where: { id: POST_HIRE_FIXTURE_CLIENT_ID },
    update: { workspaceId, name: "字节跳动" },
    create: {
      id: POST_HIRE_FIXTURE_CLIENT_ID,
      workspaceId,
      name: "字节跳动",
      industry: "互联网 / 短视频",
      size: "10000+",
      tag: "KA",
      health: "GOOD",
      keyContact: "张总",
    },
  });

  // ---- 2. Project ----
  await prisma.project.upsert({
    where: { id: POST_HIRE_FIXTURE_PROJECT_ID },
    update: { workspaceId, title: "字节架构师P7" },
    create: {
      id: POST_HIRE_FIXTURE_PROJECT_ID,
      workspaceId,
      ownerId: userId,
      clientId: POST_HIRE_FIXTURE_CLIENT_ID,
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

  // ---- 3. Candidate (履历带 1 次 6 月 gap, 方便 LLM 推断风险信号) ----
  await prisma.candidate.upsert({
    where: { id: POST_HIRE_FIXTURE_CANDIDATE_ID },
    update: { workspaceId, name: "张总测试" },
    create: {
      id: POST_HIRE_FIXTURE_CANDIDATE_ID,
      workspaceId,
      ownerId: userId,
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

  // ---- 4. ProjectCandidate 关联 (stage="hired") ----
  await prisma.projectCandidate.upsert({
    where: {
      projectId_candidateId: {
        projectId: POST_HIRE_FIXTURE_PROJECT_ID,
        candidateId: POST_HIRE_FIXTURE_CANDIDATE_ID,
      },
    },
    update: { stage: "hired" },
    create: {
      projectId: POST_HIRE_FIXTURE_PROJECT_ID,
      candidateId: POST_HIRE_FIXTURE_CANDIDATE_ID,
      stage: "hired",
    },
  });

  return {
    candidateId: POST_HIRE_FIXTURE_CANDIDATE_ID,
    projectId: POST_HIRE_FIXTURE_PROJECT_ID,
    crossWsCandidateId: POST_HIRE_FIXTURE_CROSS_WS_CANDIDATE_ID,
    workspaceId,
  };
}

/**
 * 准备跨 workspace candidate (D-11 复用 cand-cross-ws-001)
 * - 找一个跟 u-1 不同 workspace 的 candidate 放在那
 * - 跟 D1 #4 / D1 #5 / D1 #6 / D1 #7 模式一致
 * - 返回 candidate.id, 失败返 null (workspace 只有一个时常见)
 */
export async function ensureCrossWorkspaceCandidate() {
  const prisma = getPrisma();
  try {
    const u1 = await prisma.user.findUnique({ where: { id: "u-1" } });
    if (!u1) {
      console.warn("[cross-ws setup] u-1 不存在, 跳过");
      return null;
    }
    const userWsId = u1.workspaceId;
    // 找一个跟 u-1 不同的 workspace
    const otherWs = await prisma.workspace.findFirst({
      where: { id: { not: userWsId } },
    });
    if (!otherWs) {
      console.warn(`[cross-ws setup] 找不到非 ${userWsId} 的 workspace, 跳过`);
      return null;
    }
    // 拿一个 owner (随便, 跨 workspace 不需要关联 user)
    const anyUser = await prisma.user.findFirst({ where: { status: { not: "offboarded" } } });
    if (!anyUser) {
      console.warn("[cross-ws setup] 找不到非 offboarded user, 跳过");
      return null;
    }
    const cand = await prisma.candidate.upsert({
      where: { id: POST_HIRE_FIXTURE_CROSS_WS_CANDIDATE_ID },
      update: { workspaceId: otherWs.id, name: "跨 workspace 测试候选人" },
      create: {
        id: POST_HIRE_FIXTURE_CROSS_WS_CANDIDATE_ID,
        workspaceId: otherWs.id,
        ownerId: anyUser.id,
        name: "跨 workspace 测试候选人",
        currentCompany: "其他公司",
        currentPosition: "测试职位",
        currentLevel: "P5",
        totalWorkYears: 3,
        expectedSalary: 50,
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
    return cand.id;
  } catch (e) {
    console.warn(`[cross-ws setup] 创建失败: ${e?.message?.slice(0, 100)}`);
    return null;
  }
}

/**
 * 拿测试用 workspace + user (D-10 实战铁律, 跟 D1 #4 recommend seed 一致)
 * - 改用 u-1 (跟 e2e cookie 同 workspace, D-7 修)
 */
async function getTestContext() {
  const prisma = getPrisma();
  // D1 #4 v0.8.23 修: 改用 u-1 (跟 e2e 测试 cookie 一致)
  //   原 user-default-001 在 ws-default-001, 但 dev 端 cookie 用的 u-1 在 ws-demo-001
  //   导致 D-3 老问题 (M1.5 决策点): fixtures 跟测试登录的 user 跨 workspace
  //   改后: fixtures seed 到 u-1 的 workspace, e2e 测试 workspace 隔离通过
  const user = await prisma.user.findFirst({ where: { id: "u-1" } });
  if (!user) {
    throw new Error("[post-hire seed] u-1 不存在, 请先跑 pnpm prisma db seed 或 init-db.mjs");
  }
  return { workspaceId: user.workspaceId, userId: user.id };
}
