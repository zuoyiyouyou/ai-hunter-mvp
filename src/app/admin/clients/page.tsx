// AI Hunter · Admin 客户管理页
// 实战第一视角:
//   - 客户列表 (真实读客户库)
//   - 顶部"添加客户"按钮 → POST /api/admin/clients
// 视觉: 设计系统 v2 (ds-* 组件) + pages/admin.css

import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { PageHeader } from "@/components/ds";
import { prisma } from "@/lib/prisma";
import { ClientsPanel } from "./ClientsPanel";

export const dynamic = "force-dynamic";

const DEFAULT_WORKSPACE_ID = await resolveDefaultWorkspaceId();

export default async function AdminClientsPage() {
  let clients: Array<{
    id: string;
    name: string;
    industry: string | null;
    size: string | null;
    funding: string | null;
    tag: string;
    health: string;
    keyContact: string | null;
    createdAt: Date;
  }> = [];

  try {
    clients = await (prisma as any).client.findMany({
      where: { workspaceId: { in: ["ws-demo-001", DEFAULT_WORKSPACE_ID] } },
      orderBy: { createdAt: "desc" },
      select: {
        id: true, name: true, industry: true, size: true, funding: true,
        tag: true, health: true, keyContact: true, createdAt: true,
      },
    });
  } catch {
    // 数据不可用时返空
  }

  return (
    <div className="adm-page adm-stack">
      <PageHeader
        title="客户管理"
        description={`${clients.length} 个客户 · 来自客户库`}
        actions={
          <a href="/admin" className="ds-btn ds-btn--default ds-btn--md">
            返回总览
          </a>
        }
      />

      <ClientsPanel clients={clients} />
    </div>
  );
}
