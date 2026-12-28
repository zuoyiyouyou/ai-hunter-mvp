// AI Hunter · Admin 项目管理页
// 实战第一视角:
//   - 项目列表 (真实读项目库, 含 client 关联)
//   - 顶部"添加项目"按钮 → POST /api/admin/projects
// 视觉: 设计系统 v2 (ds-* 组件) + pages/admin.css

import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { PageHeader } from "@/components/ds";
import { prisma } from "@/lib/prisma";
import { ProjectsPanel } from "./ProjectsPanel";

export const dynamic = "force-dynamic";

const DEFAULT_WORKSPACE_ID = await resolveDefaultWorkspaceId();

export default async function AdminProjectsPage() {
  let projects: Array<{
    id: string;
    title: string;
    stage: string;
    status: string;
    stalledDays: number;
    ownerId: string;
    clientId: string | null;
    createdAt: Date;
    client: { id: string; name: string; tag: string } | null;
  }> = [];

  try {
    projects = await (prisma as any).project.findMany({
      where: { workspaceId: { in: ["ws-demo-001", DEFAULT_WORKSPACE_ID] } },
      orderBy: { createdAt: "desc" },
      select: {
        id: true, title: true, stage: true, status: true, stalledDays: true,
        ownerId: true, clientId: true, createdAt: true,
        client: { select: { id: true, name: true, tag: true } },
      },
    });
  } catch {
    // ignore
  }

  // 拉所有客户 (用于添加项目时选 clientId)
  let clients: Array<{ id: string; name: string; tag: string }> = [];
  try {
    clients = await (prisma as any).client.findMany({
      where: { workspaceId: { in: ["ws-demo-001", DEFAULT_WORKSPACE_ID] } },
      select: { id: true, name: true, tag: true },
      orderBy: { createdAt: "desc" },
    });
  } catch {}

  // 拥有者下拉 = 真实用户 (prisma User 表), 不是静态鉴权名单 TEAM_MEMBERS
  let teamMembers: Array<{ id: string; name: string; role: string }> = [];
  try {
    const rows = await (prisma as any).user.findMany({
      where: { workspaceId: { in: ["ws-demo-001", DEFAULT_WORKSPACE_ID] } },
      orderBy: { createdAt: "asc" },
      select: { id: true, name: true, role: true },
    });
    teamMembers = rows.map((u: any) => ({
      id: u.id,
      name: u.name,
      role: u.role || "",
    }));
  } catch {
    // 用户表读不到时下拉为空, 不塞假成员
    teamMembers = [];
  }

  return (
    <div className="adm-page adm-stack">
      <PageHeader
        title="项目管理"
        description={`${projects.length} 个项目 · 来自项目库`}
        actions={
          <a href="/admin" className="ds-btn ds-btn--default ds-btn--md">
            返回总览
          </a>
        }
      />

      <ProjectsPanel
        projects={projects}
        teamMembers={teamMembers}
        clients={clients}
      />
    </div>
  );
}
