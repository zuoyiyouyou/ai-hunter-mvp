import { PrismaClient } from '@prisma/client';
const prisma = new PrismaClient();
const DEFAULT_WORKSPACE_ID = "ws-default-001";
const DEFAULT_USER_ID = "user-default-001";
try {
  const ws = await prisma.workspace.upsert({
    where: { id: DEFAULT_WORKSPACE_ID },
    update: {},
    create: { id: DEFAULT_WORKSPACE_ID, name: "上海示例企业管理有限公司" },
  });
  console.log("✓ Workspace:", ws.id, ws.name);
  const user = await prisma.user.upsert({
    where: { id: DEFAULT_USER_ID },
    update: {},
    create: {
      id: DEFAULT_USER_ID,
      email: "",
      name: "示例用户",
      role: "boss",
      workspaceId: DEFAULT_WORKSPACE_ID,
      feishuUserId: null,
    },
  });
  console.log("✓ User:", user.id, user.name);
  const project = await prisma.project.upsert({
    where: { id: "proj-demo-001" },
    update: {},
    create: {
      id: "proj-demo-001",
      workspaceId: DEFAULT_WORKSPACE_ID,
      title: "HDI 生产总监 (深圳)",
      stage: "sourced",
      status: "active",
      ownerId: DEFAULT_USER_ID,
    },
  });
  console.log("✓ Project:", project.id, project.title);
} catch (e) {
  console.error("seed failed:", e);
  process.exit(1);
} finally {
  await prisma.$disconnect();
}
