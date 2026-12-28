// AI Hunter · 候选人列表服务端派生 (品聘借鉴 第 1 项 · 2026-12-28)
//
// 为 /advisor/candidates 一次性算出客户端需要的派生字段:
//   - 可见收藏夹 (自己的 + 共享的) 及夹内候选人 id 列表
//   - 我的最近浏览 (CandidateView.viewedAt)
//   - 快捷分类信号: 我正在推荐 / 我正在客面 / 最近两个月看机会
//   - 状态三语义: statusHistory / statusByMe (deriveStatusMeta)
//
// 口径与纯函数在 ./candidate-list-utils.ts, 这里只做查询与组装。

import { prisma } from "@/lib/prisma";
import {
  buildFolderTree,
  deriveStatusMeta,
  isActiveInterviewStatus,
  isOngoingRecommendationStatus,
  isOpenToWorkWithinWindow,
  parseCandidateTags,
  parseIdList,
  type FolderTreeItem,
  type CandidateStatusSignals,
  type CandidateStatusMeta,
} from "./candidate-list-utils";

export interface CandidateListExtras {
  /** 可见收藏夹 (已按父子顺序摊平, 带 depth / itemCount / candidateIds) */
  folders: Array<FolderTreeItem & { itemCount: number; candidateIds: string[] }>;
  /** candidateId → 我最近一次打开详情页的时间 (ISO) */
  viewedAtByCandidate: Record<string, string>;
  /** 我正在推荐的候选人数 id 集合 */
  recommendByMe: string[];
  /** 我正在客面的候选人数 id 集合 */
  interviewByMe: string[];
  /** candidateId → 状态三语义元数据 */
  statusMetaByCandidate: Record<string, CandidateStatusMeta>;
}

export async function loadCandidateListExtras(args: {
  workspaceId: string;
  viewerId: string;
  candidates: Array<{
    id: string;
    ownerId: string;
    status: string | null;
    tags: unknown;
    updatedAt: Date | string | null;
  }>;
}): Promise<CandidateListExtras> {
  const { workspaceId, viewerId, candidates } = args;
  const ids = candidates.map((c) => c.id);
  const now = new Date();

  if (ids.length === 0) {
    return {
      folders: [],
      viewedAtByCandidate: {},
      recommendByMe: [],
      interviewByMe: [],
      statusMetaByCandidate: {},
    };
  }

  const [folderRows, itemRows, viewRows, recRows, ivRows, offerRows, pcRows] = await Promise.all([
    prisma.candidateFavoriteFolder.findMany({
      where: {
        workspaceId,
        OR: [{ ownerId: viewerId }, { shareScope: { in: ["team", "all"] } }],
      },
      orderBy: [{ createdAt: "asc" }],
    }),
    prisma.candidateFavoriteItem.findMany({
      where: { candidateId: { in: ids } },
      select: { folderId: true, candidateId: true },
    }),
    prisma.candidateView.findMany({
      where: { userId: viewerId, candidateId: { in: ids } },
      select: { candidateId: true, viewedAt: true },
    }),
    prisma.recommendation.findMany({
      where: { candidateId: { in: ids } },
      select: { candidateId: true, status: true, sentById: true },
    }),
    prisma.interview.findMany({
      where: { candidateId: { in: ids } },
      select: { candidateId: true, status: true, interviewerIds: true, kpiUserId: true },
    }),
    prisma.offer.findMany({
      where: { candidateId: { in: ids } },
      select: { candidateId: true, createdById: true, ownerConsultantId: true },
    }),
    prisma.projectCandidate.findMany({
      where: { candidateId: { in: ids } },
      select: {
        candidateId: true,
        stage: true,
        onboardDate: true,
        stageEvents: { select: { toStage: true, byUserId: true } },
      },
    }),
  ]);

  const visibleFolderIds = new Set(folderRows.map((f) => f.id));
  const candidateIdsByFolder = new Map<string, string[]>();
  for (const it of itemRows) {
    if (!visibleFolderIds.has(it.folderId)) continue;
    const arr = candidateIdsByFolder.get(it.folderId) ?? [];
    arr.push(it.candidateId);
    candidateIdsByFolder.set(it.folderId, arr);
  }

  type FolderItem = FolderTreeItem & { itemCount: number; candidateIds: string[] };
  const folders = buildFolderTree<FolderItem>(
    folderRows.map((f) => ({
      id: f.id,
      name: f.name,
      ownerId: f.ownerId,
      parentId: f.parentId,
      shareScope: f.shareScope,
      isOwner: f.ownerId === viewerId,
      itemCount: (candidateIdsByFolder.get(f.id) ?? []).length,
      candidateIds: candidateIdsByFolder.get(f.id) ?? [],
    })),
  );

  const viewedAtByCandidate: Record<string, string> = {};
  for (const v of viewRows) {
    viewedAtByCandidate[v.candidateId] = v.viewedAt instanceof Date ? v.viewedAt.toISOString() : String(v.viewedAt);
  }

  // 按候选人聚合信号
  const recByCandidate = new Map<string, Array<{ status: string; sentById: string }>>();
  for (const r of recRows) {
    const arr = recByCandidate.get(r.candidateId) ?? [];
    arr.push({ status: r.status, sentById: r.sentById });
    recByCandidate.set(r.candidateId, arr);
  }
  const ivByCandidate = new Map<string, Array<{ status: string; interviewerIds: string | null; kpiUserId: string | null }>>();
  for (const i of ivRows) {
    const arr = ivByCandidate.get(i.candidateId) ?? [];
    arr.push({ status: i.status, interviewerIds: i.interviewerIds, kpiUserId: i.kpiUserId });
    ivByCandidate.set(i.candidateId, arr);
  }
  const offerByCandidate = new Map<string, Array<{ createdById: string; ownerConsultantId: string | null }>>();
  for (const o of offerRows) {
    const arr = offerByCandidate.get(o.candidateId) ?? [];
    arr.push({ createdById: o.createdById, ownerConsultantId: o.ownerConsultantId });
    offerByCandidate.set(o.candidateId, arr);
  }
  const pcByCandidate = new Map<string, Array<{ stage: string; onboardDate: Date | null; stageEvents: Array<{ toStage: string; byUserId: string }> }>>();
  for (const p of pcRows) {
    const arr = pcByCandidate.get(p.candidateId) ?? [];
    arr.push({ stage: p.stage, onboardDate: p.onboardDate, stageEvents: p.stageEvents });
    pcByCandidate.set(p.candidateId, arr);
  }

  const recommendByMe: string[] = [];
  const interviewByMe: string[] = [];
  const statusMetaByCandidate: Record<string, CandidateStatusMeta> = {};

  for (const c of candidates) {
    const recs = recByCandidate.get(c.id) ?? [];
    const ivs = ivByCandidate.get(c.id) ?? [];
    const offers = offerByCandidate.get(c.id) ?? [];
    const pcs = pcByCandidate.get(c.id) ?? [];

    const myOngoingRec = recs.some((r) => r.sentById === viewerId && isOngoingRecommendationStatus(r.status));
    if (myOngoingRec) recommendByMe.push(c.id);

    const activeIvs = ivs.filter((i) => isActiveInterviewStatus(i.status));
    const myIv = activeIvs.some(
      (i) => i.kpiUserId === viewerId || parseIdList(i.interviewerIds).includes(viewerId),
    );
    if (myIv) interviewByMe.push(c.id);

    const stages = new Set<string>();
    const myStages = new Set<string>();
    let onboarded = false;
    for (const pc of pcs) {
      if (pc.stage) stages.add(pc.stage);
      if (pc.onboardDate || pc.stage === "hired" || pc.stage === "onJob" || pc.stage === "placed") onboarded = true;
      for (const ev of pc.stageEvents || []) {
        if (ev.toStage) stages.add(ev.toStage);
        if (ev.byUserId === viewerId && ev.toStage) myStages.add(ev.toStage);
      }
    }
    const tags = parseCandidateTags(c.tags);
    const sig: CandidateStatusSignals = {
      status: String(c.status || ""),
      ownerId: c.ownerId,
      viewerId,
      stages: Array.from(stages),
      myStages: Array.from(myStages),
      anyInterview: activeIvs.length > 0,
      myInterview: myIv,
      hasOffer: offers.length > 0,
      myOffer: offers.some((o) => o.createdById === viewerId || o.ownerConsultantId === viewerId),
      hasInterviewRecommendation: recs.some((r) => r.status === "interview"),
      myOngoingRecommendation: myOngoingRec,
      onboarded,
    };
    statusMetaByCandidate[c.id] = deriveStatusMeta(sig);
  }

  return {
    folders,
    viewedAtByCandidate,
    recommendByMe,
    interviewByMe,
    statusMetaByCandidate,
  };
}

/** 「最近两个月看机会」判定 (单个候选人; 服务端 page.tsx 组装时用) */
export function openToWorkWithinWindow(
  status: string | null | undefined,
  tags: unknown,
  updatedAt: Date | string | null | undefined,
): boolean {
  return isOpenToWorkWithinWindow(status, parseCandidateTags(tags), updatedAt ?? null, new Date());
}
