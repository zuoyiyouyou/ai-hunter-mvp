// 2026-09-11 交接优化: 本地测试库最小 seed
// 交接 zip 不含 dev.db (设计如此), 本地跑 prisma db push 后是空库,
// xiaoyou 测试套件依赖 u-1/u-2 等 TEAM_MEMBERS 用户 + workspace。
// 用法: node --env-file=.env.local prisma/seed-test-minimal.mjs
import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();

const WS = "ws-demo-001";
const USERS = [
  { id: "u-1", email: "u-1@demo.local", name: "维护者", role: "advisor" },
  { id: "u-2", email: "u-2@demo.local", name: "测试顾问2", role: "advisor" },
  { id: "u-7", email: "u-7@demo.local", name: "测试Leader", role: "leader" },
  { id: "u-8", email: "u-8@demo.local", name: "测试老板", role: "boss" },
  { id: "u-9", email: "u-9@demo.local", name: "测试Admin", role: "admin" },
  { id: "u-10", email: "u-10@demo.local", name: "测试财务", role: "finance" },
];

async function main() {
  await prisma.workspace.upsert({
    where: { id: WS },
    update: {},
    create: { id: WS, name: "测试Workspace" },
  });
  for (const u of USERS) {
    await prisma.user.upsert({
      where: { id: u.id },
      update: { workspaceId: WS, status: "active" },
      create: { ...u, workspaceId: WS, status: "active" },
    });
  }
  console.log("seed-test-minimal done:", USERS.length, "users + 1 workspace");
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());
