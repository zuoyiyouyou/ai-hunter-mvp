// AI Hunter · M2-6 P1-4 猎头知识库 测试 fixture seed
// 用途: 给 tests/xiaoyou/knowledge-base.test.mjs + tests/e2e/p1-4-knowledge.test.mjs 准备基础数据
// 用法: DATABASE_URL=file:./prisma/test.db node tests/fixtures/seed-knowledge-test.mjs
// (走 tests/fixtures/ 而不是 scripts/ 因为 .gitignore 排除了 scripts/)
//
// 数据: 5 角色用户 (u-1 / u-7 / u-8 / u-9 / u-10) + 2 workspace
//  + c-1 候选人 (王晓明) + 必要 project
// idempotent: 用 upsert, 重复跑不会重复创建

import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();

async function main() {
  // 1. 2 个 workspace
  const ws1 = await prisma.workspace.upsert({
    where: { id: "ws-demo-001" },
    update: { name: "M2-6 测试 WS 1" },
    create: { id: "ws-demo-001", name: "M2-6 测试 WS 1" },
  });
  console.log("✓ workspace ws-demo-001:", ws1.name);

  const ws2 = await prisma.workspace.upsert({
    where: { id: "ws-default-001" },
    update: { name: "M2-6 测试 WS 2" },
    create: { id: "ws-default-001", name: "M2-6 测试 WS 2" },
  });
  console.log("✓ workspace ws-default-001:", ws2.name);

  // 2. 5 个用户 (维护者 4 角色 + 1 finance)
  const users = [
    { id: "u-1", role: "advisor", workspaceId: "ws-demo-001" },
    { id: "u-7", role: "leader", workspaceId: "ws-demo-001" },
    { id: "u-8", role: "boss", workspaceId: "ws-demo-001" },
    { id: "u-9", role: "admin", workspaceId: "ws-demo-001" },
    { id: "u-10", role: "finance", workspaceId: "ws-default-001" },
  ];
  for (const u of users) {
    await prisma.user.upsert({
      where: { id: u.id },
      update: { role: u.role, workspaceId: u.workspaceId },
      create: {
        id: u.id,
        email: `${u.id}@test.local`,
        name: `Test User ${u.id}`,
        role: u.role,
        workspaceId: u.workspaceId,
      },
    });
  }
  console.log("✓ 5 users:", users.map((u) => u.id).join(", "));

  // 3. 候选人 c-1 (王晓明, ws-demo-001, owner=u-1)
  await prisma.candidate.upsert({
    where: { id: "c-1" },
    update: { name: "王晓明", workspaceId: "ws-demo-001", ownerId: "u-1" },
    create: {
      id: "c-1",
      name: "王晓明",
      workspaceId: "ws-demo-001",
      ownerId: "u-1",
      skills: "Java,Spring,Kubernetes",
      languages: "中文,English",
      certifications: "",
      industryExp: "{}",
      companyTierHistory: "[]",
      businessFocus: "[]",
      softSkillsSignals: "[]",
      potentialSignals: "[]",
      redFlagSignals: "[]",
    },
  });
  console.log("✓ candidate c-1: 王晓明 (ws-demo-001, owner=u-1)");

  // 4. 跨 ws candidate (cmrkpu5u70019u0i50b3ho5ja, ws-default-001)
  await prisma.candidate.upsert({
    where: { id: "cmrkpu5u70019u0i50b3ho5ja" },
    update: { name: "跨 ws 候选人", workspaceId: "ws-default-001", ownerId: "u-10" },
    create: {
      id: "cmrkpu5u70019u0i50b3ho5ja",
      name: "跨 ws 候选人",
      workspaceId: "ws-default-001",
      ownerId: "u-10",
      skills: "",
      languages: "中文",
      certifications: "",
      industryExp: "{}",
      companyTierHistory: "[]",
      businessFocus: "[]",
      softSkillsSignals: "[]",
      potentialSignals: "[]",
      redFlagSignals: "[]",
    },
  });
  console.log("✓ candidate cmrkpu5u70019u0i50b3ho5ja (ws-default-001, owner=u-10)");

  // 5. 1 个 project (proj-demo-001-happy, ws-demo-001)
  await prisma.project.upsert({
    where: { id: "proj-demo-001-happy" },
    update: { title: "M2-6 测试项目", workspaceId: "ws-demo-001", ownerId: "u-1" },
    create: {
      id: "proj-demo-001-happy",
      title: "M2-6 测试项目",
      workspaceId: "ws-demo-001",
      status: "active",
      stage: "sourced",
      ownerId: "u-1",
    },
  });
  console.log("✓ project proj-demo-001-happy (ws-demo-001, owner=u-1)");

  console.log("\n=== 全部 fixture 创建完成 ===");
}

try {
  await main();
} catch (e) {
  console.error("seed failed:", e);
  process.exit(1);
} finally {
  await prisma.$disconnect();
}
