// AI Hunter · 我的项目 列表页 (顾问端)
// 2026-12-28 品聘借鉴: 项目关注 + 状态分类筛选 + 每行关注切换
//   - 服务端按登录用户可见性 (visibleProjectWhere) 取项目, 带出 ProjectCandidate / Offer 投影
//   - 状态分类口径统一在 ./project-status-categories.ts (进展中 / 已Offer待上岗 / 上岗保证期中 / 成功 / 暂停 / 失败)
//   - 列表 + 左侧分类 + 关注切换由 ./ProjectsBoard.tsx (客户端) 渲染
// 视觉: 设计系统 (PageHeader)

import Link from "next/link";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { visibleProjectWhere } from "@/lib/project-visibility";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { PROJECT_STAGE_LABEL, PROJECT_STATUS_LABEL, labelOf } from "@/lib/labels";
import { normalizeReviewStatus } from "@/lib/review-shared";
import { canReviewProject } from "@/lib/review";
import { PageHeader } from "@/components/ds";
import { classifyProjectStatus, type ProjectStatusCategoryKey } from "./project-status-categories";
import { ProjectsBoard, type ProjectListItem } from "./ProjectsBoard";

export const dynamic = "force-dynamic";

export default async function AdvisorProjectsPage() {
  const session = await getSessionFromCookiesAsync().catch(() => null);
  if (!session) redirect("/login");

  const workspaceId = (session as any).workspaceId || (await resolveDefaultWorkspaceId());
  const where: any = {
    workspaceId,
    ...(await visibleProjectWhere(session.id)),
  };

  const projects = await (prisma as any).project.findMany({
    where,
    include: {
      client: { select: { id: true, name: true, tag: true } },
      candidates: { select: { candidateId: true, stage: true, probationEndDate: true } },
      offers: { select: { candidateId: true, status: true, startDate: true } },
    },
    orderBy: { updatedAt: "desc" },
    take: 50,
  });

  const now = new Date();
  const items: ProjectListItem[] = await Promise.all(
    projects.map(async (p: any) => {
      const candByStage: Record<string, number> = {};
      for (const pc of p.candidates || []) {
        candByStage[pc.stage] = (candByStage[pc.stage] || 0) + 1;
      }
      const recommendedCount = [
        "recommended",
        "screened",
        "interview",
        "negotiating",
        "offered",
        "hired",
        "onJob",
      ].reduce((n, k) => n + (candByStage[k] || 0), 0);
      const interviewedCount = ["interview", "negotiating", "offered", "hired", "onJob"].reduce(
        (n, k) => n + (candByStage[k] || 0),
        0,
      );
      const category = classifyProjectStatus(p, now) as ProjectStatusCategoryKey;
      let canReview = false;
      try {
        canReview = await canReviewProject(p, session.id);
      } catch {
        canReview = false;
      }
      return {
        id: p.id,
        title: p.title,
        clientName: p.client?.name || "(无客户)",
        clientTag: p.client?.tag || null,
        stage: p.stage || "sourced",
        stageLabel: labelOf(PROJECT_STAGE_LABEL, p.stage || "sourced"),
        status: p.status || "active",
        statusLabel: labelOf(PROJECT_STATUS_LABEL, p.status || "active"),
        favorite: !!p.favorite,
        category,
        stalledDays: p.stalledDays || 0,
        budget: p.budget ?? null,
        feePercent: p.feePercent ?? null,
        candidatesTotal: (p.candidates || []).length,
        recommendedCount,
        interviewedCount,
        offeredCount: candByStage.offered || 0,
        hiredCount: (candByStage.hired || 0) + (candByStage.onJob || 0),
        reviewStatus: normalizeReviewStatus(p.reviewStatus),
        reviewNote: p.reviewNote ?? null,
        canReview,
        updatedAt: p.updatedAt ? new Date(p.updatedAt).toISOString() : null,
      };
    }),
  );

  return (
    <div className="adv-page">
      <PageHeader
        title="我的项目"
        description="参加的项目汇总 · 按状态分类筛选 · 可关注常用项目 · 按更新时间倒序"
        actions={
          <Link href="/projects/new" className="ds-btn ds-btn--primary ds-btn--md">
            新建项目
          </Link>
        }
      />
      <ProjectsBoard projects={items} />
    </div>
  );
}
