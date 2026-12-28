import { PrismaClient } from "@prisma/client";
const p = new PrismaClient();

// 1. 在 ws-demo-001 建一个 project
const projHappy = await p.project.upsert({
  where: { id: "proj-demo-001-happy" },
  update: {},
  create: {
    id: "proj-demo-001-happy",
    title: "Happy Path 测试项目",
    workspaceId: "ws-demo-001",
    status: "active",
    ownerId: "u-1",
  },
});
console.log("proj happy:", projHappy.id);

// 2. PC 关联 c-1 + proj-demo-001-happy (同 ws)
const pcHappy = await p.projectCandidate.upsert({
  where: { id: "pc-e2e-happy" },
  update: {},
  create: {
    id: "pc-e2e-happy",
    projectId: "proj-demo-001-happy",
    candidateId: "c-1",
    stage: "sourced",
  },
});
console.log("pc happy:", pcHappy.id, "stage:", pcHappy.stage);

await p.$disconnect();
