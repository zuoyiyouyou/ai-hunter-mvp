// AI Hunter · /pipeline 跨项目 Pipeline 数据加载 (2026-12-27, 品聘 Pipeline 借鉴)
//
// 一次拉齐: ProjectCandidate + Candidate + Project/Client + 最新面试轮次 + accepted Offer + 最新沟通
// 范围: getScopedUserIds(me.id) —— admin/finance 看全部; 其余看自己 + 下级链
// 个人/团队切换在客户端做 (ownerId === me.id 为个人), 这里只做范围兜底。

import { prisma } from "@/lib/prisma";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { getScopedUserIds } from "@/lib/admin-auth";
import { isOfferOverdueOnboard, normalizePipelineStage } from "@/lib/pipeline-stages";

export interface PipelineOverviewRow {
  pcId: string;
  projectId: string;
  projectTitle: string;
  projectStatus: string;
  clientId: string | null;
  clientName: string;
  candidateId: string;
  candidateName: string;
  currentCompany: string;
  currentPosition: string;
  ownerId: string;
  ownerName: string;
  stage: string;
  outcome: string | null;
  outcomeReason: string | null;
  onboardDate: string | null;
  probationEndDate: string | null;
  createdAt: string;
  updatedAt: string;
  lastCommAt: string | null;
  lastCommText: string | null;
  latestRound: number | null;
  overdueOnboard: boolean;
  nextRound: number;
  projectTotal: number;
  projectRecommended: number;
}

export interface PipelineOverviewData {
  me: { id: string; name: string; role: string };
  rows: PipelineOverviewRow[];
  users: { id: string; name: string; role: string }[];
  clients: { id: string; name: string }[];
  /** 团队范围是否为「全量」(admin/finance) */
  scopeAll: boolean;
}

function iso(v: unknown): string | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export async function loadPipelineOverview(me: {
  id: string;
  name: string;
  role?: string | null;
}): Promise<PipelineOverviewData> {
  const workspaceId = await resolveDefaultWorkspaceId();
  const scopedIds = await getScopedUserIds(me.id);
  const scopedSet = scopedIds ? new Set(scopedIds) : null;

  const projects = await (prisma as any).project.findMany({
    where: { workspaceId },
    select: { id: true, title: true, status: true, clientId: true, ownerId: true, mainConsultantId: true },
  });
  const projectMap = new Map<string, any>(projects.map((p: any) => [p.id, p]));
  const projectIds = projects.map((p: any) => p.id) as string[];

  const clientIds = Array.from(new Set(projects.map((p: any) => p.clientId).filter(Boolean))) as string[];
  const clientRows = clientIds.length
    ? await (prisma as any).client.findMany({ where: { id: { in: clientIds } }, select: { id: true, name: true } })
    : [];
  const clientMap = new Map<string, string>(clientRows.map((c: any) => [c.id, c.name]));

  const users = (await (prisma as any).user.findMany({
    select: { id: true, name: true, role: true },
  })) as { id: string; name: string; role: string }[];
  const userMap = new Map<string, string>(users.map((u) => [u.id, u.name]));

  const pcs = projectIds.length
    ? await (prisma as any).projectCandidate.findMany({
        where: { projectId: { in: projectIds } },
        select: {
          id: true, projectId: true, candidateId: true, stage: true,
          outcome: true, outcomeReason: true,
          onboardDate: true, probationEndDate: true,
          createdAt: true, updatedAt: true,
        },
      })
    : [];

  const candidateIds = Array.from(new Set(pcs.map((pc: any) => pc.candidateId))) as string[];
  const pcIds = pcs.map((pc: any) => pc.id) as string[];

  const candidates = candidateIds.length
    ? await (prisma as any).candidate.findMany({
        where: { id: { in: candidateIds } },
        select: { id: true, name: true, currentCompany: true, currentPosition: true, ownerId: true },
      })
    : [];
  const candidateMap = new Map<string, any>(candidates.map((c: any) => [c.id, c]));

  const interviews = pcIds.length
    ? await (prisma as any).interview.findMany({
        where: { projectCandidateId: { in: pcIds } },
        orderBy: { scheduledAt: "desc" },
        select: { projectCandidateId: true, round: true },
      })
    : [];
  const latestRoundMap = new Map<string, number>();
  for (const iv of interviews) {
    if (!latestRoundMap.has(iv.projectCandidateId)) {
      latestRoundMap.set(iv.projectCandidateId, Number(iv.round) || 1);
    }
  }

  const acceptedOffers = projectIds.length
    ? await (prisma as any).offer.findMany({
        where: { projectId: { in: projectIds }, status: "accepted" },
        orderBy: { createdAt: "desc" },
        select: { candidateId: true, projectId: true, startDate: true, status: true },
      })
    : [];
  const offerMap = new Map<string, any>();
  for (const o of acceptedOffers) {
    const key = `${o.projectId}:${o.candidateId}`;
    if (!offerMap.has(key)) offerMap.set(key, o);
  }

  const communications = candidateIds.length
    ? await (prisma as any).communication.findMany({
        where: { candidateId: { in: candidateIds } },
        orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }],
        take: 600,
        select: { candidateId: true, content: true, subject: true, occurredAt: true },
      })
    : [];
  const lastCommMap = new Map<string, any>();
  for (const c of communications) {
    if (!lastCommMap.has(c.candidateId)) lastCommMap.set(c.candidateId, c);
  }

  // 项目级小计数 (人选 / 推荐及之后)
  const projectTotal = new Map<string, number>();
  const projectRecommended = new Map<string, number>();
  const recommendedStages = new Set(["recommended", "screened", "interview", "negotiating", "offered", "hired", "onJob"]);
  for (const pc of pcs) {
    projectTotal.set(pc.projectId, (projectTotal.get(pc.projectId) || 0) + 1);
    if (recommendedStages.has(normalizePipelineStage(pc.stage))) {
      projectRecommended.set(pc.projectId, (projectRecommended.get(pc.projectId) || 0) + 1);
    }
  }

  const now = new Date();
  const rows: PipelineOverviewRow[] = [];
  for (const pc of pcs) {
    const cand = candidateMap.get(pc.candidateId);
    const proj = projectMap.get(pc.projectId);
    if (!proj) continue;
    const ownerId: string = cand?.ownerId || proj.mainConsultantId || proj.ownerId || "";
    if (scopedSet && !scopedSet.has(ownerId)) continue;

    const stage = normalizePipelineStage(pc.stage);
    const latestRound = latestRoundMap.get(pc.id) ?? null;
    const offer = offerMap.get(`${pc.projectId}:${pc.candidateId}`) || null;
    const overdueOnboard = isOfferOverdueOnboard(stage, offer, now);
    const comm = lastCommMap.get(pc.candidateId);

    rows.push({
      pcId: pc.id,
      projectId: pc.projectId,
      projectTitle: proj.title || "(未命名项目)",
      projectStatus: proj.status || "active",
      clientId: proj.clientId || null,
      clientName: (proj.clientId && clientMap.get(proj.clientId)) || "—",
      candidateId: pc.candidateId,
      candidateName: cand?.name || "(已删除)",
      currentCompany: cand?.currentCompany || "",
      currentPosition: cand?.currentPosition || "",
      ownerId,
      ownerName: userMap.get(ownerId) || "—",
      stage,
      outcome: pc.outcome || null,
      outcomeReason: pc.outcomeReason || null,
      onboardDate: iso(pc.onboardDate),
      probationEndDate: iso(pc.probationEndDate),
      createdAt: iso(pc.createdAt) || "",
      updatedAt: iso(pc.updatedAt) || "",
      lastCommAt: iso(comm?.occurredAt),
      lastCommText: comm ? String(comm.content || comm.subject || "").slice(0, 120) : null,
      latestRound,
      overdueOnboard,
      nextRound: latestRound ? latestRound + 1 : 1,
      projectTotal: projectTotal.get(pc.projectId) || 0,
      projectRecommended: projectRecommended.get(pc.projectId) || 0,
    });
  }

  return {
    me: { id: me.id, name: me.name, role: me.role || "" },
    rows,
    users,
    clients: clientRows.map((c: any) => ({ id: c.id, name: c.name })),
    scopeAll: scopedIds === null,
  };
}
