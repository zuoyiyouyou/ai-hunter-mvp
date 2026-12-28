// AI Hunter · Admin 候选人管理页
// 实战第一视角:
//   - 候选人列表 (真实读候选人库)
//   - 每个候选人行有个 owner 下拉框 (真实用户表里的成员)
//   - 改 ownerId → POST /api/admin/candidates/[id]/owner
//   - 顶部"添加候选人"按钮 → POST /api/admin/candidates
// 视觉: 设计系统 v2 (ds-* 组件) + pages/admin.css

import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { PageHeader } from "@/components/ds";
import { prisma } from "@/lib/prisma";
import { CandidatesPanel } from "./CandidatesPanel";

export const dynamic = "force-dynamic";

const DEFAULT_WORKSPACE_ID = await resolveDefaultWorkspaceId();

export default async function AdminCandidatesPage() {
  // 真实读候选人库 (跨 ws-demo-001 / ws-default-001 一起读, 跟 data seed 一致)
  let candidates: Array<{
    id: string;
    name: string;
    currentCompany: string | null;
    currentPosition: string | null;
    ownerId: string;
    createdAt: Date;
  }> = [];

  try {
    const rows = await (prisma as any).candidate.findMany({
      where: { workspaceId: { in: ["ws-demo-001", DEFAULT_WORKSPACE_ID] } },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        name: true,
        currentCompany: true,
        currentPosition: true,
        ownerId: true,
        createdAt: true,
      },
    });
    candidates = rows;
  } catch {
    // 数据不可用时返空数组
  }

  // 拥有者下拉 = 真实用户 (prisma User 表), 不是静态鉴权名单 TEAM_MEMBERS
  let teamMembers: Array<{
    id: string;
    name: string;
    role: string;
    initials: string;
    avatar: string;
  }> = [];
  try {
    const rows = await (prisma as any).user.findMany({
      where: { workspaceId: { in: ["ws-demo-001", DEFAULT_WORKSPACE_ID] } },
      orderBy: { createdAt: "asc" },
      select: { id: true, name: true, role: true, avatar: true },
    });
    teamMembers = rows.map((u: any) => ({
      id: u.id,
      name: u.name,
      role: u.role || "",
      initials: u.name ? u.name.slice(0, 1) : "",
      // 库里没存头像色时留空, 面板自带 var(--ds-text-3) 兜底
      avatar: u.avatar || "",
    }));
  } catch {
    // 用户表读不到时下拉为空, 不塞假成员
    teamMembers = [];
  }

  return (
    <div className="adm-page adm-stack">
      <PageHeader
        title="候选人管理"
        description={`${candidates.length} 个候选人 · 来自候选人库`}
        actions={
          <a href="/admin" className="ds-btn ds-btn--default ds-btn--md">
            返回总览
          </a>
        }
      />

      <CandidatesPanel
        candidates={candidates}
        teamMembers={teamMembers}
      />
    </div>
  );
}
