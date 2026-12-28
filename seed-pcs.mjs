// 测试 fixture seed: 创建 2 个 PC + 1 个跨 ws candidate + 1 个跨 ws project
// 用法: DATABASE_URL=file:$(pwd)/prisma/dev.db node seed-pcs.mjs
import { PrismaClient } from "@prisma/client";
const p = new PrismaClient();

const pc1 = await p.projectCandidate.upsert({
  where: { id: "pc-e2e-001" },
  update: {},
  create: {
    id: "pc-e2e-001",
    projectId: "proj-demo-001",
    candidateId: "c-1",
    stage: "sourced",
  },
});
console.log("pc1:", pc1.id, "stage:", pc1.stage);

const pc2 = await p.projectCandidate.upsert({
  where: { id: "pc-e2e-002" },
  update: {},
  create: {
    id: "pc-e2e-002",
    projectId: "proj-cross-ws-001",
    candidateId: "c-1",
    stage: "sourced",
  },
});
console.log("pc2:", pc2.id, "stage:", pc2.stage);

const candCross = await p.candidate.upsert({
  where: { id: "cand-cross-ws-e2e" },
  update: {},
  create: {
    id: "cand-cross-ws-e2e",
    name: "跨 ws 测试候选人",
    workspaceId: "ws-default-001",
    addedById: "u-2",
  },
});
console.log("cand cross:", candCross.id);

const projCross = await p.project.upsert({
  where: { id: "proj-cross-ws-001" },
  update: {},
  create: {
    id: "proj-cross-ws-001",
    title: "跨 ws 测试项目",
    workspaceId: "ws-default-001",
    status: "active",
    ownerId: "u-2",
  },
});
console.log("proj cross:", projCross.id);

await p.$disconnect();
