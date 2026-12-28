// tests/helpers/offer-advisor-seed.mjs
// 灌入 offer-advisor 工具测试用的 fixtures:
//   - 3 个候选人 (不同期望薪资, 验证不同 gap)
//   - 3 个项目 (不同预算)
//   - 默认走 user-default-001 / ws-default-001
//
// 用法:
//   import { seedOfferAdvisorFixtures, clearOfferAdvisorFixtures } from "./helpers/offer-advisor-seed.mjs";

import { PrismaClient } from "@prisma/client";

let _prisma = null;
function getPrisma() {
  if (!_prisma) _prisma = new PrismaClient();
  return _prisma;
}

// 测试 fixture ID (固定, 便于复用 + 清理)
export const OFFER_FIXTURE_PROJECT_IDS = {
  // 期望 < 预算: 期望 30 / 预算 40 → gap = -10
  EASY: "proj-offer-easy-001",
  // 期望 > 预算 30%: 期望 52 / 预算 40 → gap = +12 (30% 超出)
  HARD: "proj-offer-hard-001",
  // 多竞争 offer: 期望 60 / 预算 50 → gap = +10, 但候选人已有 3 个其他 offer
  COMPETITIVE: "proj-offer-competitive-001",
};

export const OFFER_FIXTURE_CANDIDATE_IDS = {
  EASY: "cand-offer-easy-001",
  HARD: "cand-offer-hard-001",
  COMPETITIVE: "cand-offer-competitive-001",
};

/**
 * 清空 offer-advisor 测试相关数据
 * 不动其他 candidate/project
 *
 * D1 #6 v0.8.26 修: 失败吞错, 不 throw (D-3 老问题, Offer FK constraint failed — fixtures 已经是 upsert 安全,
 *   清不清不重要, 失败只 warning, 让 seed 继续跑)
 */
export async function clearOfferAdvisorFixtures() {
  const prisma = getPrisma();
  const projectIds = Object.values(OFFER_FIXTURE_PROJECT_IDS);
  const candidateIds = Object.values(OFFER_FIXTURE_CANDIDATE_IDS);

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
      console.warn(`[clearOfferAdvisorFixtures] ${name} 清失败 (D-3 老问题, 忽略): ${e?.message?.slice(0, 100)}`);
    }
  }
}

/**
 * 灌入 fixtures, 返回 { candidateIds, projectIds }
 */
export async function seedOfferAdvisorFixtures() {
  const prisma = getPrisma();
  const { workspaceId, userId } = await getTestContext();

  // ---- 1. 创建测试项目 ----
  const projects = [
    {
      id: OFFER_FIXTURE_PROJECT_IDS.EASY,
      title: "字节跳动 · 高级前端工程师 (P6)",
      budget: 40, // 40 万/年
      jdText: "负责字节跳动抖音前端核心业务, 5-8 年 React/Vue 经验, 熟悉性能优化...",
      jdParsed: JSON.stringify({
        title: "高级前端工程师",
        experience_level: "senior",
        skills_required: ["React", "Vue", "TypeScript", "Webpack", "性能优化"],
        industry: ["互联网", "短视频"],
      }),
    },
    {
      id: OFFER_FIXTURE_PROJECT_IDS.HARD,
      title: "美团 · 高级后端工程师 (P7)",
      budget: 40, // 40 万/年
      jdText: "美团外卖后端核心, 5-8 年 Java, 分布式/高并发经验, 985 本科...",
      jdParsed: JSON.stringify({
        title: "高级后端工程师",
        experience_level: "senior",
        skills_required: ["Java", "分布式", "高并发", "Kafka", "Spring Cloud"],
        industry: ["互联网", "本地生活"],
      }),
    },
    {
      id: OFFER_FIXTURE_PROJECT_IDS.COMPETITIVE,
      title: "拼多多 · 后端架构师 (P7)",
      budget: 50, // 50 万/年
      jdText: "拼多多核心交易系统架构师, 7+ 年 Java/Go, 主导过亿级 QPS 系统...",
      jdParsed: JSON.stringify({
        title: "后端架构师",
        experience_level: "principal",
        skills_required: ["Java", "Go", "分布式", "Service Mesh", "云原生"],
        industry: ["电商"],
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
        profileRaw: "测试项目 (offer-advisor)",
        stage: "offered", // 已经在 offer 阶段
        status: "active",
      },
    });
  }

  // ---- 2. 灌入 3 个候选人 ----
  const candidates = [
    {
      id: OFFER_FIXTURE_CANDIDATE_IDS.EASY,
      name: "张小岚",
      currentCompany: "小米",
      currentPosition: "高级前端工程师",
      currentLevel: "P5",
      totalWorkYears: 4.5,
      expectedSalary: 30, // 30 万 (期望 < 预算 40 万, gap = -10)
      email: "offer-easy@example.com",
      phone: "13900000015",
    },
    {
      id: OFFER_FIXTURE_CANDIDATE_IDS.HARD,
      name: "李建国",
      currentCompany: "字节跳动",
      currentPosition: "高级后端工程师",
      currentLevel: "P6",
      totalWorkYears: 6,
      expectedSalary: 52, // 52 万 (期望 > 预算 40 万 30%, gap = +12)
      email: "offer-hard@example.com",
      phone: "13900000016",
    },
    {
      id: OFFER_FIXTURE_CANDIDATE_IDS.COMPETITIVE,
      name: "维护者",
      currentCompany: "阿里巴巴",
      currentPosition: "高级技术专家",
      currentLevel: "P7",
      totalWorkYears: 8,
      expectedSalary: 60, // 60 万 (期望 > 预算 50 万 20%, 但手握 3 个 offer)
      email: "offer-competitive@example.com",
      phone: "13900000017",
    },
  ];

  for (const c of candidates) {
    const dataForPrisma = {
      ...c,
      skills: JSON.stringify(["Java", "Go", "Python", "分布式", "高并发"]),
      languages: JSON.stringify(["英语 CET-6"]),
      certifications: JSON.stringify([]),
      workExperiences: JSON.stringify([]),
      projectExperiences: JSON.stringify([]),
      education: JSON.stringify([]),
      managementExp: JSON.stringify({ total_years: 0, max_team_size: 0, currently_managing: false }),
      industryExp: JSON.stringify(["互联网", "电商"]),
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
    candidateIds: { ...OFFER_FIXTURE_CANDIDATE_IDS },
    projectIds: { ...OFFER_FIXTURE_PROJECT_IDS },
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
      "[offer-advisor seed] u-1 不存在, 请先跑 pnpm prisma db seed 或 init-db.mjs"
    );
  }
  return { workspaceId: user.workspaceId, userId: user.id };
}
