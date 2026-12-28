// Seed 3 个测试项目 + 7 个 ProjectCandidate
const { PrismaClient } = require("@prisma/client");
const p = new PrismaClient({ datasources: { db: { url: "file:/opt/ai-hunter/ai-hunter-mvp/data/ai-hunter.db" } } });

(async () => {
  // 1. 创建 3 个 client
  const clients = [
    { id: "蚂蚁集团", name: "蚂蚁集团", tag: "KA" },
    { id: "字节跳动", name: "字节跳动", tag: "PRO" },
    { id: "美团", name: "美团", tag: "PS" },
  ];
  for (const c of clients) {
    const existing = await p.client.findUnique({ where: { id: c.id } });
    if (!existing) {
      await p.client.create({ data: { id: c.id, workspaceId: "ws-default-001", name: c.name, tag: c.tag, health: "GOOD" } });
    }
  }
  console.log("clients OK");

  // 2. 创建 3 个项目
  const projects = [
    { id: "proj-test-001", title: "蚂蚁集团 · 高级架构师", stage: "interview", status: "active", budget: 80, feePercent: 25, clientId: "蚂蚁集团" },
    { id: "proj-test-002", title: "字节跳动 · 前端 P5", stage: "screened", status: "active", budget: 40, feePercent: 25, clientId: "字节跳动" },
    { id: "proj-test-003", title: "美团 · 算法工程师", stage: "offered", status: "active", budget: 60, feePercent: 25, clientId: "美团" },
  ];
  for (const proj of projects) {
    const existing = await p.project.findUnique({ where: { id: proj.id } });
    if (!existing) {
      await p.project.create({ data: { id: proj.id, workspaceId: "ws-default-001", title: proj.title, clientId: proj.clientId, stage: proj.stage, status: proj.status, budget: proj.budget, feePercent: proj.feePercent, stalledDays: 0, ownerId: "user-default-001" } });
    } else {
      await p.project.update({ where: { id: proj.id }, data: { title: proj.title, clientId: proj.clientId, stage: proj.stage, status: proj.status, budget: proj.budget } });
    }
  }
  console.log("projects OK");

  // 3. 创建 ProjectCandidate (c-1~c-7 分配到 3 个 project)
  const candidates = await p.candidate.findMany({ take: 7, orderBy: { id: "asc" } });
  const pcMapping = [
    { projectId: "proj-test-001", stage: "interview" },  // c-1
    { projectId: "proj-test-001", stage: "sourced" },    // c-2
    { projectId: "proj-test-001", stage: "interview" },  // c-3
    { projectId: "proj-test-002", stage: "screened" },   // c-4
    { projectId: "proj-test-002", stage: "sourced" },     // c-5
    { projectId: "proj-test-003", stage: "offered" },    // c-6
    { projectId: "proj-test-003", stage: "hired" },       // c-7
  ];
  for (let i = 0; i < pcMapping.length && i < candidates.length; i++) {
    const m = pcMapping[i];
    const cand = candidates[i];
    const existing = await p.projectCandidate.findUnique({ where: { projectId_candidateId: { projectId: m.projectId, candidateId: cand.id } } });
    if (!existing) {
      await p.projectCandidate.create({ data: { projectId: m.projectId, candidateId: cand.id, stage: m.stage, stageHistory: JSON.stringify([{ stage: m.stage, at: new Date().toISOString() }]) } });
    }
  }
  console.log("pcs OK, candidates:", candidates.map(c => c.id).join(", "));

  await p.$disconnect();
})();
