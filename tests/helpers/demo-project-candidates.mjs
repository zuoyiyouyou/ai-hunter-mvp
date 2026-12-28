// demo ProjectCandidate fixture —— 幂等自建 (2026-11-26)
//
// 背景: greet-agent/m4-2、followup-agent/m4-3、im-trigger-agent/m4-4 三个测试
//   都依赖 proj-test-001 下的 4 行 ProjectCandidate (M4-x 画像/阶段相关)。
//   共享 dev.db 会被其它测试的 deleteMany 清掉 ⇒ 依赖外部 seed 必然偶发红。
//   这里的做法: 测试自己幂等补齐, 不指望外部状态。
//
// 同时解决一个路径陷阱:
//   Prisma 的 `file:` 相对路径按 **schema 所在目录** 解析,
//   `file:./prisma/dev.db` → prisma/prisma/dev.db (另一个库!)
//   而 Next runtime 按项目根解析 → prisma/dev.db (dev server 真正用的库)
//   ⇒ 测试必须用绝对路径, 否则读的根本不是同一个库。
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, "../..");

/** dev server 实际使用的库 (绝对路径) */
export const TEST_DB_URL =
  process.env.DATABASE_URL || `file:${path.join(PROJECT_ROOT, "prisma/dev.db")}`;

export const DEMO_PROJECT_ID = "proj-test-001";

/** 4 个 demo 候选人 + 对应 stage / assessment */
export const DEMO_PC_SPECS = [
  {
    pcId: "pc-demo-001",
    candidateId: "cand-cross-ws-e2e",
    name: "跨WS测试候选人",
    workspaceId: "ws-default-001",
    stage: "screened",
    assessmentId: "asm-demo-001",
    overallScore: 80,
  },
  {
    pcId: "pc-demo-002",
    candidateId: "cand-journal-test-003",
    name: "其他工作区-李明",
    workspaceId: "ws-default-001",
    stage: "sourced",
    assessmentId: "asm-demo-002",
    overallScore: 56,
  },
  {
    pcId: "pc-demo-003",
    candidateId: "cand-journal-test-002",
    name: "测试候选人-王芳",
    workspaceId: "ws-demo-001",
    stage: "offered",
    assessmentId: "asm-demo-003",
    overallScore: 90,
  },
  {
    pcId: "pc-demo-004",
    candidateId: "cand-journal-test-001",
    name: "测试候选人-张伟",
    workspaceId: "ws-demo-001",
    // 张伟必须是 interviewed —— m4-3 断言 fetchInterviewStage 返 interviewed
    stage: "interviewed",
    assessmentId: "asm-demo-004",
    overallScore: 64,
  },
];

const NOW = () => new Date();

/**
 * 幂等补齐 Project → Candidate → Assessment → ProjectCandidate 四层 fixture。
 * 任何一层已存在就只更新, 不删已有数据。
 */
export async function ensureDemoProjectCandidates(prisma) {
  const now = NOW();

  await prisma.project.upsert({
    where: { id: DEMO_PROJECT_ID },
    create: {
      id: DEMO_PROJECT_ID,
      workspaceId: "ws-demo-001",
      title: "蚂蚁集团·高级Java工程师",
      stage: "sourcing",
      status: "active",
      stalledDays: 0,
      priority: "P1",
      exclusivity: false,
      ownerId: "u-9",
      createdAt: now,
      updatedAt: now,
    },
    update: {},
  });

  for (const s of DEMO_PC_SPECS) {
    await prisma.candidate.upsert({
      where: { id: s.candidateId },
      create: {
        id: s.candidateId,
        workspaceId: s.workspaceId,
        name: s.name,
        skills: "Java,Spring",
        languages: "中文",
        certifications: "",
        industryExp: "",
        companyTierHistory: "",
        businessFocus: "",
        softSkillsSignals: "",
        potentialSignals: "",
        redFlagSignals: "",
        status: "active",
        favorite: false,
        autoRegenerateOnJoin: false,
        ownerId: "u-9",
        createdAt: now,
        updatedAt: now,
      },
      update: {},
    });

    await prisma.assessment.upsert({
      where: { id: s.assessmentId },
      create: {
        id: s.assessmentId,
        candidateId: s.candidateId,
        projectId: DEMO_PROJECT_ID,
        skillMatchScore: s.overallScore,
        experienceMatchScore: s.overallScore,
        techDepthScore: s.overallScore,
        educationScore: s.overallScore,
        potentialScore: s.overallScore,
        overallScore: s.overallScore,
        recommendationLevel: "B",
        matchBreakdown: "{}",
        keySignalHits: "[]",
        redFlagHits: "[]",
        strengths: "[]",
        weaknesses: "[]",
        createdAt: now,
      },
      update: { overallScore: s.overallScore },
    });

    await prisma.projectCandidate.upsert({
      where: { id: s.pcId },
      create: {
        id: s.pcId,
        projectId: DEMO_PROJECT_ID,
        candidateId: s.candidateId,
        stage: s.stage,
        assessmentId: s.assessmentId,
        createdAt: now,
        updatedAt: now,
      },
      update: { stage: s.stage, assessmentId: s.assessmentId, updatedAt: now },
    });
  }

  return DEMO_PC_SPECS.length;
}
