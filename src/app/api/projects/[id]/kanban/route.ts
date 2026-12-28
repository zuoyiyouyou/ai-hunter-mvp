// AI Hunter · P2 #7 项目 5 列看板 API (v0.8.43 新增)
// GET /api/projects/[id]/kanban
//   → 按 5 列分组返回项目候选人 (sourced/contacted/interviewing/offered/placed)
//   → 兼容老 11 stage (mapLegacyToKanban 兜底)
//   → 鉴权: requireUser + 项目可见 (admin/boss 看所有, 顾问看自己参与的)
//
// Response: { ok, project: {id, title, total}, grouped: { sourced: [...], contacted: [...], ... } }

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { getProjectAccess } from "@/lib/project-visibility";
import { prisma } from "@/lib/prisma";
import { KANBAN_STAGES, mapLegacyToKanban, type KanbanStage } from "@/lib/kanban-stages";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  let user;
  try {
    user = requireUser(_req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const projectId = params.id;

  try {
    const project = await (prisma as any).project.findUnique({
      where: { id: projectId },
      select: { id: true, title: true, workspaceId: true, ownerId: true, mainConsultantId: true },
    });
    if (!project) {
      return NextResponse.json({ error: "project_not_found" }, { status: 404 });
    }

    // 2026-12-24: 项目看板仅项目成员可见 (admin 例外)
    const access = await getProjectAccess(user.id, projectId);
    if (!access.canView) {
      return NextResponse.json(
        { error: "forbidden", message: "无权查看该项目（仅项目成员可见）" },
        { status: 403 }
      );
    }

    // 拉所有 ProjectCandidate (含 candidate 关键字段 + stageEvent 最新时间)
    const items = await (prisma as any).projectCandidate.findMany({
      where: { projectId },
      orderBy: { updatedAt: "desc" },
      include: {
        candidate: {
          select: {
            id: true, name: true, currentCompany: true, currentPosition: true,
            currentLevel: true, location: true, totalWorkYears: true,
          },
        },
        stageEvents: {
          orderBy: { at: "desc" },
          take: 1,
          select: { at: true, toStage: true },
        },
      },
    });

    // 分组 (5 列兜底, 老 stage 自动映射)
    const grouped: Record<KanbanStage, any[]> = {
      sourced: [],
      contacted: [],
      interviewing: [],
      offered: [],
      placed: [],
    };

    for (const pc of items) {
      const col = mapLegacyToKanban(pc.stage);
      const lastEvent = pc.stageEvents?.[0];
      grouped[col].push({
        pcId: pc.id,
        candidateId: pc.candidateId,
        name: pc.candidate?.name || "(已删除)",
        currentCompany: pc.candidate?.currentCompany || "",
        currentPosition: pc.candidate?.currentPosition || "",
        currentLevel: pc.candidate?.currentLevel || "",
        location: pc.candidate?.location || "",
        yearsExp: pc.candidate?.totalWorkYears ?? null,
        stage: pc.stage,
        lastStageAt: lastEvent?.at || pc.updatedAt,
      });
    }

    return NextResponse.json({
      ok: true,
      project: {
        id: project.id,
        title: project.title,
        total: items.length,
      },
      stages: KANBAN_STAGES,
      grouped,
      counts: {
        sourced: grouped.sourced.length,
        contacted: grouped.contacted.length,
        interviewing: grouped.interviewing.length,
        offered: grouped.offered.length,
        placed: grouped.placed.length,
      },
    });
  } catch (e: any) {
    return NextResponse.json(
      { error: "fetch_failed", message: e?.message || String(e) },
      { status: 500 }
    );
  }
}
