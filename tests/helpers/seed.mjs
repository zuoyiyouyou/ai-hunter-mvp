// tests/helpers/seed.mjs
// 把 tests/fixtures/candidates.json 灌入 dev.db
// 测试前清空再灌, 保证幂等
//
// 用法:
//   import { seedFixtures, clearCandidates, getTestUser } from "./helpers/seed.mjs";

import { PrismaClient } from "@prisma/client";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES_PATH = join(__dirname, "..", "fixtures", "candidates.json");

let _prisma = null;
export function getPrisma() {
  if (!_prisma) _prisma = new PrismaClient();
  return _prisma;
}

/**
 * 清空 candidate 表 (保留 user / workspace)
 * 级联删除会自动处理 ProjectCandidate / Communication / Assessment (它们指向 candidate)
 */
export async function clearCandidates() {
  const prisma = getPrisma();
  // SQLite 没有 CASCADE by default; 手动按依赖顺序删
  await prisma.assessment.deleteMany({});
  await prisma.projectCandidate.deleteMany({});
  await prisma.communication.deleteMany({});
  await prisma.candidate.deleteMany({});
}

/**
 * 取 test workspace / user (从 seed-defaults 来的 ws-default-001 / user-default-001)
 */
export async function getTestContext() {
  const prisma = getPrisma();
  const user = await prisma.user.findFirst({ where: { id: "user-default-001" } });
  if (!user) {
    throw new Error("[test seed] user-default-001 不存在, 请先跑 pnpm prisma db seed 或 init-db.mjs");
  }
  return { workspaceId: user.workspaceId, userId: user.id };
}

/**
 * 灌入 fixtures
 */
export async function seedFixtures() {
  const prisma = getPrisma();
  const { workspaceId, userId } = await getTestContext();

  const raw = await readFile(FIXTURES_PATH, "utf-8");
  const fixtures = JSON.parse(raw);

  const created = [];
  for (const f of fixtures) {
    const { _key, _scenario, ...data } = f;
    const c = await prisma.candidate.create({
      data: {
        ...data,
        workspaceId,
        ownerId: userId,
        // 数组字段 JSON 化 (SQLite 兼容)
        skills: data.skills ? JSON.stringify(data.skills) : "[]",
        languages: data.languages ? JSON.stringify(data.languages) : "[]",
        certifications: data.certifications ? JSON.stringify(data.certifications) : "[]",
        workExperiences: data.workExperiences ? JSON.stringify(data.workExperiences) : null,
        industryExp: "[]",
        companyTierHistory: "[]",
        businessFocus: "[]",
        softSkillsSignals: "[]",
        potentialSignals: "[]",
        redFlagSignals: "[]",
        techStack: null,
        education: null,
        careerTimeline: null,
        careerGaps: null,
        managementExp: null,
      },
    });
    created.push({ key: _key, id: c.id, scenario: _scenario });
  }
  return created;
}

export async function teardown() {
  if (_prisma) {
    await _prisma.$disconnect();
    _prisma = null;
  }
}
