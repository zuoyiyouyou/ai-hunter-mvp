// tests/helpers/offer-decision-seed.mjs
// 灌入 offer-decision 工具测试用的 fixtures:
//   - 3 个候选人 (覆盖 3 种 verdict: low / fair / high)
//   - 3 个项目 (不同预算)
//
// 用法:
//   import { seedOfferDecisionFixtures, clearOfferDecisionFixtures } from "./helpers/offer-decision-seed.mjs";

import { PrismaClient } from "@prisma/client";

let _prisma = null;
function getPrisma() {
  if (!_prisma) _prisma = new PrismaClient();
  return _prisma;
}

// 测试 fixture ID (固定, 便于复用 + 清理, 跟 offer-advisor-seed 不冲突)
export const OFFER_DECISION_FIXTURE_PROJECT_IDS = {
  // 案例 1: LOW  (期望 50 / 预算 40) - proposed 30 (60% 期望) → severely_low
  LOW: "proj-offer-decision-low-001",
  // 案例 2: FAIR (期望 50 / 预算 50) - proposed 48 (96% 期望) → fair
  FAIR: "proj-offer-decision-fair-001",
  // 案例 3: HIGH (期望 50 / 预算 60) - proposed 65 (130% 期望) → high
  HIGH: "proj-offer-decision-high-001",
};

export const OFFER_DECISION_FIXTURE_CANDIDATE_IDS = {
  LOW: "cand-offer-decision-low-001",
  FAIR: "cand-offer-decision-fair-001",
  HIGH: "cand-offer-decision-high-001",
};

/**
 * 清空 offer-decision 测试相关数据
 *
 * D1 #6 v0.8.26 修: 失败吞错, 不 throw (D-3 老问题, Offer FK constraint failed — fixtures 已经是 upsert 安全,
 *   清不清不重要, 失败只 warning, 让 seed 继续跑)
 */
export async function clearOfferDecisionFixtures() {
  const prisma = getPrisma();
  const projectIds = Object.values(OFFER_DECISION_FIXTURE_PROJECT_IDS);
  const candidateIds = Object.values(OFFER_DECISION_FIXTURE_CANDIDATE_IDS);

  // 各 step 单独 try/catch, 失败只 warning, 不断后续 step
  const steps = [
    ["offer", () => prisma.offer.deleteMany({ where: { projectId: { in: projectIds } } })],
    ["assessment", () => prisma.assessment.deleteMany({ where: { candidateId: { in: candidateIds } } })],
    ["projectCandidate", () => prisma.projectCandidate.deleteMany({ where: { projectId: { in: projectIds } } })],
    ["candidate", () => prisma.candidate.deleteMany({ where: { id: { in: candidateIds } } })],
    ["project", () => prisma.project.deleteMany({ where: { id: { in: projectIds } } })],
  ];
  for (const [name, fn] of steps) {
    try {
      await fn();
    } catch (e) {
      console.warn(`[clearOfferDecisionFixtures] ${name} 清失败 (D-3 老问题, 忽略): ${e?.message?.slice(0, 100)}`);
    }
  }
}

/**
 * 灌入 fixtures, 返回 { candidateIds, projectIds }
 */
export async function seedOfferDecisionFixtures() {
  const prisma = getPrisma();
  const { workspaceId, userId } = await getTestContext();

  // ---- 1. 创建测试项目 ----
  const projects = [
    {
      id: OFFER_DECISION_FIXTURE_PROJECT_IDS.LOW,
      title: "蚂蚁集团 · 后端架构师 (P7) [LOW 案例]",
      budget: 40, // 40 万/年
      jdText: "蚂蚁集团支付后端架构师, 7+ 年 Java 经验, 主导过亿级 TPS 系统...",
      jdParsed: JSON.stringify({
        title: "后端架构师",
        experience_level: "principal",
        skills_required: ["Java", "分布式", "高并发", "支付系统"],
        industry: ["互联网", "金融科技"],
      }),
    },
    {
      id: OFFER_DECISION_FIXTURE_PROJECT_IDS.FAIR,
      title: "字节跳动 · 高级前端工程师 (P6) [FAIR 案例]",
      budget: 50, // 50 万/年
      jdText: "字节跳动抖音前端核心业务, 5-8 年 React/Vue 经验...",
      jdParsed: JSON.stringify({
        title: "高级前端工程师",
        experience_level: "senior",
        skills_required: ["React", "Vue", "TypeScript", "Webpack", "性能优化"],
        industry: ["互联网", "短视频"],
      }),
    },
    {
      id: OFFER_DECISION_FIXTURE_PROJECT_IDS.HIGH,
      title: "美团 · 高级后端工程师 (P7) [HIGH 案例]",
      budget: 60, // 60 万/年
      jdText: "美团外卖后端核心, 5-8 年 Java, 分布式/高并发经验...",
      jdParsed: JSON.stringify({
        title: "高级后端工程师",
        experience_level: "senior",
        skills_required: ["Java", "分布式", "高并发", "Kafka", "Spring Cloud"],
        industry: ["互联网", "本地生活"],
      }),
    },
  ];

  for (const proj of projects) {
    await prisma.project.upsert({
      where: { id: proj.id },
      update: {
        budget: proj.budget,
        jdText: proj.jdText,
        jdParsed: proj.jdParsed,
        title: proj.title,
      },
      create: {
        id: proj.id,
        workspaceId,
        ownerId: userId,
        title: proj.title,
        budget: proj.budget,
        jdText: proj.jdText,
        jdParsed: proj.jdParsed,
        profileRaw: "测试项目 (offer-decision)",
        stage: "offered",
        status: "active",
      },
    });
  }

  // ---- 2. 灌入 3 个候选人 ----
  // LOW: 期望 50, 客户预算 40, proposed 30 (60% 期望 → severely_low)
  // FAIR: 期望 50, 客户预算 50, proposed 48 (96% 期望 → fair)
  // HIGH: 期望 50, 客户预算 60, proposed 65 (130% 期望 → high)
  const candidates = [
    {
      id: OFFER_DECISION_FIXTURE_CANDIDATE_IDS.LOW,
      name: "王红梅",
      currentCompany: "京东数科",
      currentPosition: "高级 Java 工程师",
      currentLevel: "P7",
      totalWorkYears: 7,
      expectedSalary: 50, // 期望 50 万
      email: "decision-low@example.com",
      phone: "13900000018",
    },
    {
      id: OFFER_DECISION_FIXTURE_CANDIDATE_IDS.FAIR,
      name: "陈志强",
      currentCompany: "小米",
      currentPosition: "高级前端工程师",
      currentLevel: "P6",
      totalWorkYears: 5,
      expectedSalary: 50, // 期望 50 万
      email: "decision-fair@example.com",
      phone: "13900000019",
    },
    {
      id: OFFER_DECISION_FIXTURE_CANDIDATE_IDS.HIGH,
      name: "刘思雨",
      currentCompany: "字节跳动",
      currentPosition: "高级后端工程师",
      currentLevel: "P7",
      totalWorkYears: 6,
      expectedSalary: 50, // 期望 50 万
      email: "decision-high@example.com",
      phone: "13900000020",
    },
  ];

  for (const c of candidates) {
    const dataForPrisma = {
      ...c,
      skills: JSON.stringify(["Java", "Python", "分布式", "高并发", "Spring Cloud"]),
      languages: JSON.stringify(["英语 CET-6"]),
      certifications: JSON.stringify([]),
      workExperiences: JSON.stringify([]),
      projectExperiences: JSON.stringify([]),
      education: JSON.stringify([]),
      managementExp: JSON.stringify({ total_years: 0, max_team_size: 0, currently_managing: false }),
      industryExp: JSON.stringify(["互联网"]),
      companyTierHistory: JSON.stringify(["大厂"]),
      businessFocus: JSON.stringify(["toC"]),
      softSkillsSignals: JSON.stringify([]),
      potentialSignals: JSON.stringify([]),
      redFlagSignals: JSON.stringify([]),
      techStack: null,
    };
    await prisma.candidate.upsert({
      where: { id: c.id },
      update: dataForPrisma,
      create: {
        ...dataForPrisma,
        workspaceId,
        ownerId: userId,
      },
    });
  }

  return {
    candidateIds: { ...OFFER_DECISION_FIXTURE_CANDIDATE_IDS },
    projectIds: { ...OFFER_DECISION_FIXTURE_PROJECT_IDS },
  };
}

async function getTestContext() {
  const prisma = getPrisma();
  // D1 #6 v0.8.26 修: 改用 u-1 (跟 e2e 测试 cookie 一致)
  //   原 user-default-001 在 ws-default-001, 但 dev 端 cookie 用的 u-1 在 ws-demo-001
  //   导致 D-3 老问题 (M1.5 决策点): fixtures 跟测试登录的 user 跨 workspace
  //   改后: fixtures seed 到 u-1 的 workspace, e2e 测试 workspace 隔离通过
  const user = await prisma.user.findFirst({ where: { id: "u-1" } });
  if (!user) {
    throw new Error(
      "[offer-decision seed] u-1 不存在, 请先跑 pnpm prisma db seed 或 init-db.mjs"
    );
  }
  return { workspaceId: user.workspaceId, userId: user.id };
}
