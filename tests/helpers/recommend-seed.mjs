// tests/helpers/recommend-seed.mjs
// 灌入 recommend 工具测试用的 fixtures:
//   - 3 个候选人 (来自 tests/fixtures/recommend-candidates.json)
//   - 1 个 project (字节架构师 JD, 含 jdText + profileRaw, 适合 recommend 维度测试)
//
// 用法:
//   import { seedRecommendFixtures, clearRecommendFixtures } from "./helpers/recommend-seed.mjs";

import { PrismaClient } from "@prisma/client";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CANDIDATES_PATH = join(__dirname, "..", "fixtures", "recommend-candidates.json");

let _prisma = null;
function getPrisma() {
  if (!_prisma) _prisma = new PrismaClient();
  return _prisma;
}

const RECOMMEND_PROJECT_ID = "proj-recommend-test-001";

/**
 * 清空 recommend 测试相关数据 (3 个 fixture 候选人 + 测试项目)
 * 不动其他 candidate/project
 *
 * D1 #5 v0.8.24 修: 失败吞错, 不 throw (D-3 老问题, c-1 + proj-demo-001 跨 workspace
 *   跟 fixtures 关联, 删 candidate 偶发 FK constraint failed — fixtures 已经是 upsert 安全,
 *   清不清不重要, 失败只 warning, 让 seed 继续跑)
 */
export async function clearRecommendFixtures() {
  const prisma = getPrisma();
  const candidatePhones = [
    "13900000007", // alpha_wang
    "13900000010", // beta_li
    "13900000012", // delta_zhang
  ];

  // 各 step 单独 try/catch, 失败只 warning, 不断后续 step
  const steps = [
    ["assessment", () => prisma.assessment.deleteMany({ where: { candidateId: { in: [] } } })],
    ["projectCandidate", () => prisma.projectCandidate.deleteMany({})],
    ["communication", () => prisma.communication.deleteMany({})],
    [
      "candidate",
      () => prisma.candidate.deleteMany({ where: { phone: { in: candidatePhones } } }),
    ],
    ["project", () => prisma.project.deleteMany({ where: { id: RECOMMEND_PROJECT_ID } })],
  ];
  for (const [name, fn] of steps) {
    try {
      await fn();
    } catch (e) {
      console.warn(`[clearRecommendFixtures] ${name} 清失败 (D-3 老问题, 忽略): ${e?.message?.slice(0, 100)}`);
    }
  }
}

/**
 * 灌入 fixtures, 返回 { candidateIds: { alpha_wang, beta_li, delta_zhang }, projectId }
 */
export async function seedRecommendFixtures() {
  const prisma = getPrisma();
  const { workspaceId, userId } = await getTestContext();

  // ---- 1. 创建测试项目 ----
  const project = await prisma.project.upsert({
    where: { id: RECOMMEND_PROJECT_ID },
    update: {
      jdText: RECOMMEND_JD_TEXT,
      profileRaw: RECOMMEND_PROFILE_RAW,
    },
    create: {
      id: RECOMMEND_PROJECT_ID,
      workspaceId,
      title: "字节跳动 · 高级后端架构师 (P7)",
      jdText: RECOMMEND_JD_TEXT,
      profileRaw: RECOMMEND_PROFILE_RAW,
      stage: "sourced",
      status: "active",
      ownerId: userId,
    },
  });

  // ---- 2. 灌入 3 个候选人 ----
  const raw = await readFile(CANDIDATES_PATH, "utf-8");
  const fixtures = JSON.parse(raw);
  const candidateIds = {};
  for (const f of fixtures) {
    const { _key, _scenario, ...data } = f;
    // Prisma 不支持 array, 需要 JSON 化 (对齐 tests/helpers/seed.mjs 模式)
    const dataForPrisma = {
      ...data,
      // 数组字段 → JSON 字符串
      skills: Array.isArray(data.skills) ? JSON.stringify(data.skills) : (data.skills || "[]"),
      languages: Array.isArray(data.languages) ? JSON.stringify(data.languages) : (data.languages || "[]"),
      certifications: Array.isArray(data.certifications) ? JSON.stringify(data.certifications) : (data.certifications || "[]"),
      workExperiences: data.workExperiences ? JSON.stringify(data.workExperiences) : null,
      projectExperiences: data.projectExperiences ? JSON.stringify(data.projectExperiences) : null,
      education: data.education ? JSON.stringify(data.education) : null,
      careerTimeline: data.careerTimeline ? JSON.stringify(data.careerTimeline) : null,
      careerGaps: data.careerGaps ? JSON.stringify(data.careerGaps) : null,
      // fixtures 里这些已经是 JSON 字符串, 保留
      managementExp: data.managementExp || null,
      industryExp: data.industryExp || "{}",
      companyTierHistory: data.companyTierHistory || "[]",
      businessFocus: data.businessFocus || "[]",
      softSkillsSignals: data.softSkillsSignals || "[]",
      potentialSignals: data.potentialSignals || "[]",
      redFlagSignals: data.redFlagSignals || "[]",
      techStack: data.techStack || null,
    };
    // 用 upsert 避免重复
    const existing = await prisma.candidate.findFirst({
      where: { phone: data.phone },
    });
    let c;
    if (existing) {
      c = await prisma.candidate.update({
        where: { id: existing.id },
        data: dataForPrisma,
      });
    } else {
      c = await prisma.candidate.create({
        data: { ...dataForPrisma, workspaceId, ownerId: userId },
      });
    }
    candidateIds[_key] = c.id;
  }

  return { candidateIds, projectId: project.id };
}

async function getTestContext() {
  const prisma = getPrisma();
  // D1 #4 v0.8.23 修: 改用 u-1 (跟 e2e 测试 cookie 一致)
  //   原 user-default-001 在 ws-default-001, 但 dev 端 cookie 用的 u-1 在 ws-demo-001
  //   导致 D-3 老问题 (M1.5 决策点): fixtures 跟测试登录的 user 跨 workspace
  //   改后: fixtures seed 到 u-1 的 workspace, e2e 测试 workspace 隔离通过
  const user = await prisma.user.findFirst({ where: { id: "u-1" } });
  if (!user) {
    throw new Error("[recommend seed] u-1 不存在, 请先跑 pnpm prisma db seed 或 init-db.mjs");
  }
  return { workspaceId: user.workspaceId, userId: user.id };
}

// =========================================================
// 真实 JD 文本 (字节架构师)
// =========================================================
const RECOMMEND_JD_TEXT = `【岗位职责】
1. 主导字节跳动抖音电商后端服务架构设计, 支撑亿级 QPS, 负责核心交易/支付/履约链路
2. 负责技术选型与系统演进, 推动微服务/Service Mesh/云原生落地
3. 带 10-20 人技术团队, 跨部门协调 30+ 协作方
4. Code Review、技术布道、人才培养

【任职要求】
- 计算机/软件工程硕士及以上, 985/211 优先
- 10+ 年互联网大厂后端经验, 至少 5 年架构师经验
- Java/Go 任一主流语言精通, 熟悉分布式/高并发/微服务/消息队列/数据库
- 有亿级用户系统从 0 到 1 经验
- 互联网/电商行业背景, 字节/阿里/美团/拼多多系优先
- 30-40 岁, 年包 80-150W
- 频繁跳槽者勿投 (平均 < 2 年)`;

const RECOMMEND_PROFILE_RAW = `30-40 岁, 985/211 硕士, 10+ 年 Java/Go 后端, 亿级架构经验, 大厂电商背景, 带 10-20 人技术团队, 年包 80-150W, 创业经历优先 (auto-extracted)`;
