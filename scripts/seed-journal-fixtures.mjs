#!/usr/bin/env node
// AI Hunter · M2-5 (P1-3 小有随手记) e2e fixture seed 脚本
// 跟 tests/e2e/xiaoyou-e2e.test.mjs 用的 fixture 对齐, 加 journal 测试需要的 candidate
//
// 用法:
//   DATABASE_URL="file:~/ai-hunter-mvp/prisma/dev.db" \
//     node scripts/seed-journal-fixtures.mjs
//
// 幂等: 重复跑不报错 (upsert), 老数据保留
// 配套清理: node scripts/clear-journal-fixtures.mjs

import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const WS_DEMO = "ws-demo-001";
const WS_DEFAULT = "ws-default-001";

const USERS = [
  { id: "u-1", name: "张伟", role: "advisor", ws: WS_DEMO, email: "advisor@demo.com" },
  { id: "u-2", name: "刘洋", role: "advisor", ws: WS_DEMO, email: "liuyang@demo.com" },
  { id: "u-7", name: "张伟", role: "leader", ws: WS_DEMO, email: "leader@demo.com" },
  { id: "u-8", name: "张伟", role: "boss", ws: WS_DEMO, email: "boss@demo.com" },
  { id: "u-9", name: "张伟", role: "admin", ws: WS_DEMO, email: "admin@demo.com" },
  { id: "u-10", name: "财务", role: "finance", ws: WS_DEFAULT, email: "finance@example.com" },
];

const CANDIDATES = [
  { id: "c-1", name: "王晓明", ws: WS_DEMO, owner: "u-1" },
  { id: "cand-cross-ws-e2e", name: "跨WS候选人", ws: WS_DEFAULT, owner: "u-10" },
  { id: "cand-journal-test-001", name: "随手记测试候选人", ws: WS_DEMO, owner: "u-1" },
  { id: "cand-journal-test-002", name: "另一顾问候选人", ws: WS_DEMO, owner: "u-2" },
];

const PROJECTS = [
  { id: "proj-demo-001-happy", title: "P7架构师-Happy", ws: WS_DEMO, owner: "u-1" },
  { id: "proj-cross-ws-001", title: "跨WS项目", ws: WS_DEFAULT, owner: "u-10" },
  { id: "proj-journal-test-001", title: "随手记测试项目", ws: WS_DEMO, owner: "u-1" },
];

const PCS = [
  { id: "pc-journal-test-001", proj: "proj-journal-test-001", cand: "cand-journal-test-001" },
  { id: "pc-e2e-happy", proj: "proj-demo-001-happy", cand: "c-1" },
];

async function main() {
  console.log("[seed-journal-fixtures] 开始");

  // 1. Workspace
  for (const wsId of [WS_DEMO, WS_DEFAULT]) {
    await prisma.workspace.upsert({
      where: { id: wsId },
      update: {},
      create: { id: wsId, name: wsId === WS_DEMO ? "AI Hunter Demo" : "AI Hunter Default" },
    });
    console.log(`  ✓ Workspace ${wsId}`);
  }

  // 2. User
  for (const u of USERS) {
    await prisma.user.upsert({
      where: { id: u.id },
      update: { role: u.role, workspaceId: u.ws, name: u.name },
      create: {
        id: u.id,
        email: u.email,
        name: u.name,
        role: u.role,
        workspaceId: u.ws,
        status: "active",
      },
    });
    console.log(`  ✓ User ${u.id} (${u.role}, ${u.ws})`);
  }

  // 3. Candidate
  for (const c of CANDIDATES) {
    await prisma.candidate.upsert({
      where: { id: c.id },
      update: { workspaceId: c.ws, ownerId: c.owner, name: c.name },
      create: {
        id: c.id,
        workspaceId: c.ws,
        name: c.name,
        ownerId: c.owner,
        skills: "[]",
        industryExp: "[]",
        companyTierHistory: "[]",
        businessFocus: "[]",
        softSkillsSignals: "[]",
        potentialSignals: "[]",
        redFlagSignals: "[]",
        languages: "[]",
        certifications: "[]",
        status: "active",
      },
    });
    console.log(`  ✓ Candidate ${c.id} (${c.name}, owner=${c.owner})`);
  }

  // 4. Project
  for (const p of PROJECTS) {
    await prisma.project.upsert({
      where: { id: p.id },
      update: { workspaceId: p.ws, ownerId: p.owner, title: p.title },
      create: {
        id: p.id,
        workspaceId: p.ws,
        title: p.title,
        ownerId: p.owner,
        stage: "sourced",
        status: "active",
        priority: "P1",
      },
    });
    console.log(`  ✓ Project ${p.id} (${p.title})`);
  }

  // 5. ProjectCandidate
  for (const pc of PCS) {
    await prisma.projectCandidate.upsert({
      where: { id: pc.id },
      update: {},
      create: {
        id: pc.id,
        projectId: pc.proj,
        candidateId: pc.cand,
        stage: "sourced",
      },
    });
    console.log(`  ✓ ProjectCandidate ${pc.id} (${pc.proj} + ${pc.cand})`);
  }

  console.log("[seed-journal-fixtures] 全部完成");
}

main()
  .catch((e) => {
    console.error("seed failed:", e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
