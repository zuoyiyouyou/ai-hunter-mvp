// src/lib/server/project-progress.ts
// AI Hunter · 候选人项目进展服务端查询 (v0.7.40 新增, 修"加载中" bug)
// 之前 page.tsx 客户端组件 useEffect 调 GET API, 首次渲染必显示"加载中..." (体验割裂)
// v0.7.40 改: page.tsx server 端 prisma 直查, 构造 initialProjects 传 client 组件
//   - 首次加载零"加载中" (server 已经查好)
//   - 保留 client 的 load() 供 "刷新" 按钮和"推进/移除项目"后 refetch
//
// 数据格式跟 GET /api/admin/candidates/[id]/project-progress 完全一致 (StageHistoryItem 倒序)

import { prisma } from "@/lib/prisma";

// 跟 DetailSections.tsx ProjectProgress 接口一致 (server + client 共用)
export interface ProjectProgress {
  id: string;
  projectId: string;
  projectTitle: string;
  projectStage?: string;
  projectStatus?: string;
  clientName?: string;
  clientTag?: string;
  currentStage: string;
  currentStageLabel: string;
  currentStageColor: string;
  // 2026-12-22 品聘借鉴: 阶段 + 结局 双层
  outcome?: string | null;
  outcomeReason?: string | null;
  outcomeAt?: string | null;
  // 2026-12-22 品聘借鉴: 入职/保证期
  onboardDate?: string | null;
  probationEndDate?: string | null;
  // v0.7.40 新增: 5 维评分 (从 ProjectCandidate.matchDims JSON 解析)
  currentMatchScore?: number;  // 0-100
  matchDims?: Record<string, number>;
  matchReason?: string;
  history: Array<{
    stage: string;
    at: string;
    note?: string;
    by?: string;
    label: string;
    color: string;
  }>;
  createdAt: string;
  updatedAt: string;
}

const STAGE_LABEL: Record<string, string> = {
  sourced: "已寻访",
  recommended: "已推荐",
  screened: "已沟通",
  interview: "面试中",
  offered: "Offer 阶段",
  hired: "已入职",
  onJob: "在职",
  left: "离职",
  paused: "暂停",
  rejected: "已淘汰",
  closed: "已关闭",
};

const STAGE_COLOR: Record<string, string> = {
  sourced: "var(--ds-text-3)",
  recommended: "var(--ds-info-ink)",
  screened: "var(--ds-info-ink)",
  interview: "var(--ds-warn-ink)",
  offered: "var(--ds-accent-ink)",
  hired: "var(--ds-ok-ink)",
  onJob: "var(--ds-ok-ink)",
  left: "var(--ds-text-3)",
  paused: "var(--ds-text-3)",
  rejected: "var(--ds-danger-ink)",
  closed: "var(--text-3)",
};

/**
 * v0.7.40 server 端查候选人参与的所有项目 + 时间轴 (跟 API 一样的逻辑, 但直查 prisma, 省 1 次 fetch)
 * @returns ProjectProgress[] 倒序 (最新 stage 事件在前)
 */
export async function getProjectProgressServer(candidateId: string): Promise<ProjectProgress[]> {
  const projectCandidates = await prisma.projectCandidate.findMany({
    where: { candidateId },
    orderBy: { updatedAt: "desc" },
    include: {
      project: {
        select: {
          id: true,
          title: true,
          stage: true,
          status: true,
          client: { select: { name: true, tag: true } },
        },
      },
      stageEvents: {
        orderBy: { at: "desc" },
      },
    },
  });

  return projectCandidates.map((pc: any) => {
    // 1. 优先读新表 ProjectCandidateStageEvent
    let history = pc.stageEvents ?? [];
    let historySource: "new" | "old" = "new";

    if (history.length === 0) {
      // 2. fallback 老 stageHistory JSON 字段
      historySource = "old";
      try {
        const oldHistory = pc.stageHistory ? JSON.parse(pc.stageHistory as string) : [];
        history = oldHistory;
      } catch {
        history = [];
      }
    }

    return {
      id: pc.id,
      projectId: pc.projectId,
      projectTitle: pc.project?.title || "未知项目",
      projectStage: pc.project?.stage,
      projectStatus: pc.project?.status,
      clientName: pc.project?.client?.name,
      clientTag: pc.project?.client?.tag,
      currentStage: pc.stage,
      currentStageLabel: STAGE_LABEL[pc.stage] || pc.stage,
      currentStageColor: STAGE_COLOR[pc.stage] || "var(--text-3)",
      outcome: pc.outcome || null,
      outcomeReason: pc.outcomeReason || null,
      outcomeAt: pc.outcomeAt ? (pc.outcomeAt instanceof Date ? pc.outcomeAt.toISOString() : String(pc.outcomeAt)) : null,
      onboardDate: pc.onboardDate ? (pc.onboardDate instanceof Date ? pc.onboardDate.toISOString() : String(pc.onboardDate)) : null,
      probationEndDate: pc.probationEndDate ? (pc.probationEndDate instanceof Date ? pc.probationEndDate.toISOString() : String(pc.probationEndDate)) : null,
      // v0.7.40: 5 维评分 (v0.7.41 接 AI 评分后填充, 现在 null)
      currentMatchScore: pc.currentMatchScore ?? undefined,
      matchDims: pc.matchDims ? safeParseJSON(pc.matchDims) : undefined,
      matchReason: pc.matchReason ?? undefined,
      history: history.map((h: any) => ({
        stage: h.toStage ?? h.stage,
        at: h.at instanceof Date ? h.at.toISOString() : String(h.at),
        note: h.note,
        by: h.byUserId ?? h.by,
        label: STAGE_LABEL[h.toStage ?? h.stage] || (h.toStage ?? h.stage),
        color: STAGE_COLOR[h.toStage ?? h.stage] || "var(--text-3)",
      })),
      createdAt: pc.createdAt instanceof Date ? pc.createdAt.toISOString() : String(pc.createdAt),
      updatedAt: pc.updatedAt instanceof Date ? pc.updatedAt.toISOString() : String(pc.updatedAt),
    };
  });
}

function safeParseJSON(s: any): Record<string, number> | undefined {
  if (typeof s === "object") return s as Record<string, number>;
  if (typeof s === "string") {
    try { return JSON.parse(s); } catch { return undefined; }
  }
  return undefined;
}
