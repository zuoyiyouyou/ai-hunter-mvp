// AI Hunter · 入职后汇总 API (2026-12-27 优化项 5 新增)
//
// GET /api/post-hire/summary?status=&projectId=&advisorId=
//   返回 { ok: true, stats, rows }
//
// 统计口径:
//   probationing     = PC.stage === "hired" 且 outcome 为空
//   passed           = PC.stage === "onJob" 或 outcome === "passed_probation"
//   failed           = PC.outcome === "failed_probation"
//   overdueOnboard   = Offer accepted 且 startDate < now 且对应 PC 未到 hired/onJob/left
//   overdueGuarantee = PC.stage === "hired" 且 probationEndDate < now (仍在保证期中未收尾)
//
// rows 字段: candidateId / candidateName / projectId / projectTitle / advisorName /
//   statusKey ("probationing" | "passed" | "failed" | "overdue") /
//   statusLabel (保证期中 / 已通过保证期 / 未通过保证期 / 逾期未入职) /
//   onboardDate / probationEndDate / outcome / startDate
// 排序: 失败 / 逾期行优先。

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type StatusKey = "probationing" | "passed" | "failed" | "overdue";

const STATUS_LABEL: Record<StatusKey, string> = {
  probationing: "保证期中",
  passed: "已通过保证期",
  failed: "未通过保证期",
  overdue: "逾期未入职",
};

interface SummaryRow {
  candidateId: string;
  candidateName: string;
  projectId: string;
  projectTitle: string;
  advisorName: string;
  statusKey: StatusKey;
  statusLabel: string;
  onboardDate: string | null;
  probationEndDate: string | null;
  outcome: string | null;
  startDate: string | null;
}

function toIso(d: any): string | null {
  if (!d) return null;
  const dt = new Date(d);
  return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
}

export async function GET(req: NextRequest) {
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
  void user;

  const sp = req.nextUrl.searchParams;
  const statusFilter = sp.get("status") || "";
  const projectFilter = sp.get("projectId") || "";
  const advisorFilter = sp.get("advisorId") || "";

  const now = new Date();
  const w = prisma as any;

  // 1) 拉 hired / onJob / 有通过/未通过结局的 ProjectCandidate
  let pcs: any[] = [];
  try {
    pcs = await w.projectCandidate.findMany({
      where: {
        OR: [
          { stage: { in: ["hired", "onJob"] } },
          { outcome: { in: ["passed_probation", "failed_probation"] } },
        ],
      },
      orderBy: { updatedAt: "desc" },
      include: {
        candidate: {
          select: {
            id: true,
            name: true,
            ownerId: true,
            owner: { select: { id: true, name: true } },
          },
        },
        project: {
          select: {
            id: true,
            title: true,
            ownerId: true,
            mainConsultantId: true,
            owner: { select: { id: true, name: true } },
            mainConsultant: { select: { id: true, name: true } },
          },
        },
      },
    });
  } catch (e: any) {
    console.error("[post-hire/summary] 查 ProjectCandidate 失败:", e?.message || e);
  }

  // 2) 逾期未入职: Offer accepted 且 startDate < now, 且对应 PC 未到 hired/onJob/left
  let acceptedOffers: any[] = [];
  try {
    acceptedOffers = await w.offer.findMany({
      where: { status: "accepted", startDate: { not: null, lt: now } },
      orderBy: { startDate: "asc" },
      include: {
        candidate: {
          select: {
            id: true,
            name: true,
            ownerId: true,
            owner: { select: { id: true, name: true } },
          },
        },
        project: {
          select: {
            id: true,
            title: true,
            ownerId: true,
            mainConsultantId: true,
            owner: { select: { id: true, name: true } },
            mainConsultant: { select: { id: true, name: true } },
          },
        },
      },
    });
  } catch (e: any) {
    console.error("[post-hire/summary] 查 accepted Offer 失败:", e?.message || e);
  }

  let pcPairs: any[] = [];
  if (acceptedOffers.length > 0) {
    try {
      pcPairs = await w.projectCandidate.findMany({
        where: {
          OR: acceptedOffers.map((o: any) => ({ candidateId: o.candidateId, projectId: o.projectId })),
        },
        select: { candidateId: true, projectId: true, stage: true },
      });
    } catch (e: any) {
      console.error("[post-hire/summary] 查已入职 PC 对照失败:", e?.message || e);
    }
  }
  const joinedSet = new Set<string>(
    (pcPairs || [])
      .filter((p: any) => ["hired", "onJob", "left"].includes(p.stage))
      .map((p: any) => `${p.candidateId}:${p.projectId}`),
  );

  // ===== 3) 统计 =====
  let probationing = 0;
  let passed = 0;
  let failed = 0;
  let overdueGuarantee = 0;
  for (const pc of pcs || []) {
    if (pc.stage === "hired" && !pc.outcome) probationing++;
    if (pc.stage === "onJob" || pc.outcome === "passed_probation") passed++;
    if (pc.outcome === "failed_probation") failed++;
    if (pc.stage === "hired" && pc.probationEndDate && new Date(pc.probationEndDate).getTime() < now.getTime()) {
      overdueGuarantee++;
    }
  }
  const overdueOffers = (acceptedOffers || []).filter(
    (o: any) => !joinedSet.has(`${o.candidateId}:${o.projectId}`),
  );
  const overdueOnboard = overdueOffers.length;

  // ===== 4) 拼 rows =====
  type SortableRow = { row: SummaryRow; sortRank: number; advisorIds: string[] };
  const sortables: SortableRow[] = [];

  for (const pc of pcs || []) {
    const candidate = pc.candidate;
    const project = pc.project;
    if (!candidate) continue;

    let statusKey: StatusKey;
    let sortRank: number;
    if (pc.outcome === "failed_probation") {
      statusKey = "failed";
      sortRank = 0;
    } else if (pc.stage === "onJob" || pc.outcome === "passed_probation") {
      statusKey = "passed";
      sortRank = 4;
    } else if (pc.stage === "hired" && pc.probationEndDate && new Date(pc.probationEndDate).getTime() < now.getTime()) {
      // 仍在保证期中未收尾, 已过保证期 → 属于逾期优先处理, 但标签仍是「保证期中」
      statusKey = "probationing";
      sortRank = 2;
    } else {
      statusKey = "probationing";
      sortRank = 3;
    }

    const advisorName =
      project?.mainConsultant?.name || candidate.owner?.name || project?.owner?.name || "-";
    const advisorIds = [
      project?.mainConsultantId,
      candidate.ownerId,
    ].filter(Boolean) as string[];

    sortables.push({
      sortRank,
      advisorIds,
      row: {
        candidateId: pc.candidateId,
        candidateName: candidate.name || "",
        projectId: pc.projectId,
        projectTitle: project?.title || "(未知项目)",
        advisorName,
        statusKey,
        statusLabel: STATUS_LABEL[statusKey],
        onboardDate: toIso(pc.onboardDate),
        probationEndDate: toIso(pc.probationEndDate),
        outcome: pc.outcome || null,
        startDate: null,
      },
    });
  }

  for (const o of overdueOffers) {
    const candidate = o.candidate;
    const project = o.project;
    if (!candidate) continue;
    const advisorName =
      project?.mainConsultant?.name || candidate.owner?.name || project?.owner?.name || "-";
    const advisorIds = [
      project?.mainConsultantId,
      candidate.ownerId,
    ].filter(Boolean) as string[];
    sortables.push({
      sortRank: 1,
      advisorIds,
      row: {
        candidateId: o.candidateId,
        candidateName: candidate.name || "",
        projectId: o.projectId,
        projectTitle: project?.title || "(未知项目)",
        advisorName,
        statusKey: "overdue",
        statusLabel: STATUS_LABEL.overdue,
        onboardDate: null,
        probationEndDate: null,
        outcome: null,
        startDate: toIso(o.startDate),
      },
    });
  }

  // ===== 5) 过滤 + 排序 =====
  const filtered = sortables
    .filter((s) => {
      if (statusFilter && s.row.statusKey !== statusFilter) return false;
      if (projectFilter && s.row.projectId !== projectFilter) return false;
      if (advisorFilter && !s.advisorIds.includes(advisorFilter)) return false;
      return true;
    })
    .sort((a, b) => a.sortRank - b.sortRank);

  const rows: SummaryRow[] = filtered.map((s) => s.row);

  return NextResponse.json({
    ok: true,
    stats: {
      probationing: probationing,
      passed: passed,
      failed: failed,
      overdueOnboard: overdueOnboard,
      overdueGuarantee: overdueGuarantee,
    },
    rows,
  });
}
