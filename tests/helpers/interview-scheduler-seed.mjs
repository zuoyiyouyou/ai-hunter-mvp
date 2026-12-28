// tests/helpers/interview-scheduler-seed.mjs
// 灌入 interview-scheduler 工具测试用的 fixtures:
//   - 1 个候选人 (用于 LLM 解析时能 match)
//   - 1 个项目 (用于 LLM 解析时能 match)
//
// 用法:
//   import { seedInterviewSchedulerFixtures, clearInterviewSchedulerFixtures } from "./helpers/interview-scheduler-seed.mjs";
//
// D1 #7 v0.8.27 增量 (跟 D1 #6 v0.8.26 实战一致):
//   - fixtures seed user 改用 u-1 (跟 e2e cookie 对齐, D-10 实战铁律)
//   - 跨 workspace candidate 复用 cand-cross-ws-001 (D-11 实战铁律, D1 #4 创建)
//   - project 复用 proj-offer-decision-fair-001 (D-11 复用原则)
//   - clear 用 try/catch 吞错 (D-3 老问题, 跟 D1 #4/D1 #5/D1 #6 一致)

import { PrismaClient } from "@prisma/client";

let _prisma = null;
function getPrisma() {
  if (!_prisma) _prisma = new PrismaClient();
  return _prisma;
}

export const INTERVIEW_SCHEDULER_FIXTURE_CANDIDATE_ID = "cand-interview-test-001";
export const INTERVIEW_SCHEDULER_FIXTURE_PROJECT_ID = "proj-interview-test-001";
// 跨 workspace candidate 复用 D1 #4 创建的 cand-cross-ws-001
export const INTERVIEW_SCHEDULER_FIXTURE_CROSS_WS_CANDIDATE_ID = "cand-cross-ws-001";

/**
 * 清空 interview-scheduler 测试相关数据
 *
 * D1 #7 v0.8.27 修: 失败吞错, 不 throw (D-3 老问题 — fixture clear 偶发 FK constraint 失败)
 *   - 各 step 单独 try/catch, 失败只 warning, 不断后续 step
 */
export async function clearInterviewSchedulerFixtures() {
  const prisma = getPrisma();
  const steps = [
    ["communication (interview)", () =>
      prisma.communication.deleteMany({
        where: {
          OR: [
            { subject: { contains: "面试" } },
            { type: "interview" },
          ],
        },
      })],
    ["projectCandidate", () =>
      prisma.projectCandidate.deleteMany({
        where: {
          OR: [
            { candidateId: INTERVIEW_SCHEDULER_FIXTURE_CANDIDATE_ID },
            { candidateId: INTERVIEW_SCHEDULER_FIXTURE_CROSS_WS_CANDIDATE_ID },
            { projectId: INTERVIEW_SCHEDULER_FIXTURE_PROJECT_ID },
          ],
        },
      })],
    ["candidate (本 fixture)", () =>
      prisma.candidate.deleteMany({ where: { id: INTERVIEW_SCHEDULER_FIXTURE_CANDIDATE_ID } })],
    // 跨 workspace candidate 不删 (D-11 复用原则, D1 #4/D1 #5/D1 #6 都用它)
    ["project (本 fixture)", () =>
      prisma.project.deleteMany({ where: { id: INTERVIEW_SCHEDULER_FIXTURE_PROJECT_ID } })],
    // 清理 feishu notification 日志
    ["feishuNotification (interview)", () =>
      prisma.feishuNotification.deleteMany({
        where: {
          type: {
            in: [
              "interview_24h_reminder",
              "interview_2h_reminder",
              "interview_calendar_sync_24h_reminder",
              "interview_calendar_sync_2h_reminder",
            ],
          },
        },
      })],
  ];
  for (const [name, fn] of steps) {
    try {
      await fn();
    } catch (e) {
      console.warn(`[clearInterviewSchedulerFixtures] ${name} 清失败 (D-3 老问题, 忽略): ${e?.message?.slice(0, 100)}`);
    }
  }
}

/**
 * 灌入 fixtures, 返回 { candidateId, projectId }
 */
export async function seedInterviewSchedulerFixtures() {
  const prisma = getPrisma();
  const { workspaceId, userId } = await getTestContext();

  // 候选人: 跟 e2e 测试用的名字 "高晶" (LLM 容易识别)
  await prisma.candidate.upsert({
    where: { id: INTERVIEW_SCHEDULER_FIXTURE_CANDIDATE_ID },
    update: { workspaceId, name: "高晶" },
    create: {
      id: INTERVIEW_SCHEDULER_FIXTURE_CANDIDATE_ID,
      workspaceId,
      ownerId: userId,
      name: "高晶",
      email: "gao.jing.test@example.com",
      phone: "13900000011",
      currentCompany: "字节跳动",
      currentPosition: "AI应用负责人",
      currentLevel: "P7",
      location: "北京",
      totalWorkYears: 8,
      expectedSalary: 80,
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

  // 项目: "字节架构师P7" (LLM 解析文本中 "字节" / "架构师" 都能 match 上)
  await prisma.project.upsert({
    where: { id: INTERVIEW_SCHEDULER_FIXTURE_PROJECT_ID },
    update: { workspaceId, title: "字节架构师P7" },
    create: {
      id: INTERVIEW_SCHEDULER_FIXTURE_PROJECT_ID,
      workspaceId,
      ownerId: userId,
      title: "字节架构师P7",
      stage: "interviewed",
      status: "active",
    },
  });

  // 关联候选人到项目
  await prisma.projectCandidate.upsert({
    where: {
      projectId_candidateId: {
        projectId: INTERVIEW_SCHEDULER_FIXTURE_PROJECT_ID,
        candidateId: INTERVIEW_SCHEDULER_FIXTURE_CANDIDATE_ID,
      },
    },
    update: { stage: "interviewed" },
    create: {
      projectId: INTERVIEW_SCHEDULER_FIXTURE_PROJECT_ID,
      candidateId: INTERVIEW_SCHEDULER_FIXTURE_CANDIDATE_ID,
      stage: "interviewed",
    },
  });

  return {
    candidateId: INTERVIEW_SCHEDULER_FIXTURE_CANDIDATE_ID,
    projectId: INTERVIEW_SCHEDULER_FIXTURE_PROJECT_ID,
    crossWsCandidateId: INTERVIEW_SCHEDULER_FIXTURE_CROSS_WS_CANDIDATE_ID,
    workspaceId,
  };
}

/**
 * 准备跨 workspace candidate (D-11 复用 cand-cross-ws-001)
 * - 找一个跟 u-1 不同 workspace 的 candidate 放在那
 * - 跟 D1 #4 / D1 #6 模式一致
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
      where: { id: INTERVIEW_SCHEDULER_FIXTURE_CROSS_WS_CANDIDATE_ID },
      update: { workspaceId: otherWs.id, name: "跨 workspace 测试候选人" },
      create: {
        id: INTERVIEW_SCHEDULER_FIXTURE_CROSS_WS_CANDIDATE_ID,
        workspaceId: otherWs.id,
        ownerId: anyUser.id,
        name: "跨 workspace 测试候选人",
        currentCompany: "其他公司",
        currentPosition: "测试职位",
        currentLevel: "P5",
        totalWorkYears: 3,
        expectedSalary: 50,
        email: "cross-ws-interview@example.com",
        phone: "13900000014",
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
    console.warn(`[cross-ws setup] 失败: ${e?.message?.slice(0, 200)}`);
    return null;
  }
}

async function getTestContext() {
  const prisma = getPrisma();
  // D1 #7 v0.8.27 修: 改用 u-1 (跟 e2e 测试 cookie 一致)
  //   原 user-default-001 在 ws-default-001, 但 dev 端 cookie 用的 u-1 也可能在 ws-default-001
  //   (init-db.mjs v0.7.9+ 把 u-1 seed 到 ws-default-001), 跟 fixtures workspace 对齐
  const user = await prisma.user.findFirst({ where: { id: "u-1" } });
  if (!user) {
    throw new Error(
      "[interview-scheduler seed] u-1 不存在, 请先跑 pnpm prisma db seed 或 init-db.mjs"
    );
  }
  return { workspaceId: user.workspaceId, userId: user.id };
}
