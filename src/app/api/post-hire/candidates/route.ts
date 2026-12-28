// AI Hunter · P1-8 入职候选人列表 API (v0.8.43 新增)
//
// GET /api/post-hire/candidates
//   拉所有 stage="hired" | "onJob" | "placed" 的 ProjectCandidate
//   + 入职日期 (从 stageEvent 或 Communication 推断)
//   + 月数 + 最近 feedback
//
// 鉴权: requireUser (5 角色都可见, 但 workspace 隔离)
//
// 用途: /post-hire 页面 (替代老 CANDIDATES mock 数据)

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function inferHireDateFromEvent(events: any[]): Date | null {
  const event = events.find((e) => ["hired", "onJob", "placed"].includes(e.toStage));
  return event?.at ? new Date(event.at) : null;
}

function daysSince(d: Date | null): number {
  if (!d) return -1;
  return Math.floor((Date.now() - d.getTime()) / 86400000);
}

// 2026-12-22 品聘借鉴: 用结构化保证期 (projectCandidate.probationEndDate) 判转正;
//   没有保证期结束日时退回老的 90 天口径。
function inferStatus(daysSinceHire: number, probationEndDate?: Date | null): "试用期中" | "已转正" | "待回访" {
  if (probationEndDate) {
    return probationEndDate.getTime() < Date.now() ? "已转正" : "试用期中";
  }
  if (daysSinceHire < 0) return "待回访";
  if (daysSinceHire <= 90) return "试用期中";
  return "已转正";
}

export async function GET(_req: NextRequest) {
  let user;
  try {
    user = requireUser(_req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
  void user;

  // 1) 拉所有 hired/onJob/placed 的 ProjectCandidate
  const pcs = await (prisma as any).projectCandidate.findMany({
    where: { stage: { in: ["hired", "onJob", "placed"] } },
    orderBy: { updatedAt: "desc" },
    include: {
      candidate: {
        select: {
          id: true, name: true, currentCompany: true, currentPosition: true,
          currentLevel: true, location: true, totalWorkYears: true,
        },
      },
      project: {
        select: {
          id: true, title: true, ownerId: true, mainConsultantId: true,
          owner: { select: { id: true, name: true, openId: true } },
          mainConsultant: { select: { id: true, name: true, openId: true } },
        },
      },
      stageEvents: {
        orderBy: { at: "asc" },
        select: { at: true, toStage: true },
      },
    },
  });

  // 2) 批量拉最近 feedback / checkin (按 candidateId)
  const candidateIds = pcs.map((p: any) => p.candidateId);
  const recentComms = candidateIds.length
    ? await prisma.communication.findMany({
        where: { candidateId: { in: candidateIds }, type: { in: ["post_hire_feedback", "onboarding_checkin"] } },
        orderBy: { occurredAt: "desc" },
      })
    : [];
  const lastCommByCand = new Map<string, any>();
  for (const c of recentComms) {
    if (!lastCommByCand.has(c.candidateId)) lastCommByCand.set(c.candidateId, c);
  }

  // 3) 拼装
  const items = pcs.map((pc: any) => {
    const candidate = pc.candidate;
    if (!candidate) return null;
    // 2026-12-22: 优先用结构化的 onboardDate, 再退回 stage event 推断
    const hireDate = pc.onboardDate || inferHireDateFromEvent(pc.stageEvents || []);
    const probationEndDate = pc.probationEndDate || null;
    const d = daysSince(hireDate);
    const lastComm = lastCommByCand.get(pc.candidateId);
    return {
      pcId: pc.id,
      candidateId: candidate.id,
      name: candidate.name,
      position: candidate.currentPosition || "-",
      currentCompany: candidate.currentCompany || "-",
      title: candidate.currentLevel || "",
      location: candidate.location || "",
      yearsExp: candidate.totalWorkYears ?? null,
      stage: pc.stage,
      hireDate: hireDate?.toISOString() || null,
      probationEndDate: probationEndDate ? new Date(probationEndDate).toISOString() : null,
      daysSinceHire: d,
      monthsEmployed: d >= 0 ? Math.floor(d / 30) + 1 : 0,
      status: inferStatus(d, probationEndDate ? new Date(probationEndDate) : null),
      projectId: pc.project?.id || "",
      projectTitle: pc.project?.title || "(未知项目)",
      advisor: pc.project?.mainConsultant ? { id: pc.project.mainConsultant.id, name: pc.project.mainConsultant.name } : null,
      owner: pc.project?.owner ? { id: pc.project.owner.id, name: pc.project.owner.name } : null,
      lastFeedbackAt: lastComm?.occurredAt?.toISOString() || null,
      lastFeedbackDays: lastComm ? daysSince(lastComm.occurredAt) : null,
    };
  }).filter((x: any) => x !== null);

  // 4) 2026-12-25 预计上班: Offer 已接受 (accepted) 但还没入职的候选人
  //    - 排除同一 (projectId, candidateId) 已有 ProjectCandidate 且 stage 在 hired/onJob 的
  //    - 按 startDate 升序 (没有日期的排最后)
  const acceptedOffers = await (prisma as any).offer.findMany({
    where: { status: "accepted" },
    select: {
      id: true,
      candidateId: true,
      projectId: true,
      position: true,
      salary: true,
      startDate: true,
      // 2026-12-27 优化项 3: 离职办理子状态
      resignStatus: true,
      candidate: { select: { id: true, name: true } },
      project: { select: { id: true, title: true } },
    },
  });
  let upcoming: any[] = [];
  if (acceptedOffers.length > 0) {
    const acceptedCandidateIds = Array.from(new Set(acceptedOffers.map((o: any) => o.candidateId))) as string[];
    const hiredPairs = await (prisma as any).projectCandidate.findMany({
      where: {
        candidateId: { in: acceptedCandidateIds },
        stage: { in: ["hired", "onJob", "placed"] },
      },
      select: { projectId: true, candidateId: true },
    });
    const hiredSet = new Set<string>(hiredPairs.map((p: any) => p.projectId + ":" + p.candidateId));
    upcoming = acceptedOffers
      .filter((o: any) => !hiredSet.has(o.projectId + ":" + o.candidateId))
      .sort((a: any, b: any) => {
        const ta = a.startDate ? new Date(a.startDate).getTime() : Number.POSITIVE_INFINITY;
        const tb = b.startDate ? new Date(b.startDate).getTime() : Number.POSITIVE_INFINITY;
        if (ta === tb) return 0;
        return ta - tb;
      })
      .map((o: any) => {
        // 2026-12-27 优化项 3: 逾期未入职判定 + 距入职天数
        const startMs = o.startDate ? new Date(o.startDate).getTime() : null;
        const nowMs = Date.now();
        const overdue = startMs !== null && startMs < nowMs;
        const daysToStart = startMs === null ? null : Math.ceil((startMs - nowMs) / 86400000);
        return {
          offerId: o.id,
          candidateId: o.candidateId,
          name: o.candidate?.name || "",
          position: o.position,
          salary: o.salary,
          startDate: o.startDate ? new Date(o.startDate).toISOString() : null,
          projectId: o.projectId,
          projectTitle: o.project?.title || "",
          resignStatus: o.resignStatus ?? null,
          overdue,
          daysToStart,
        };
      });
  }
  const overdueCount = upcoming.filter((u: any) => u.overdue).length;

  return NextResponse.json({
    ok: true,
    total: items.length,
    byStatus: {
      total: items.length,
      trial: items.filter((i: any) => i.status === "试用期中").length,
      converted: items.filter((i: any) => i.status === "已转正").length,
      pending: items.filter((i: any) => i.status === "待回访").length,
    },
    items,
    overdueCount,
    upcoming,
  });
}
