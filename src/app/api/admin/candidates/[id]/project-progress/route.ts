// AI Hunter · 候选人项目进展 API (v0.7.7.9 新增, v0.7.30.1 改权限, v0.7.39 读新表)
// GET /api/admin/candidates/[id]/project-progress
// 返: 候选人参与的所有 ProjectCandidate + project 信息 + stage events 时间轴
// 用途: 候选人详情页"项目进展"区块, 时间轴倒序显示
// 权限 v0.7.30.1 修:
//   - requireUser (任何登录用户都行; 候选人隐私的字段级控制在 UI 层)
//   - 后续 v0.7.31 RBAC 加细粒度权限 (看全部/只看自己 owner 的候选人)
//
// v0.7.39 拆表修:
//   - 优先读 ProjectCandidateStageEvent 表 (新数据)
//   - 老 stageHistory JSON 字段 fallback (老数据没迁的还能显示)
//   - 读法兼容: history 数组每项保持 { stage, at, note?, by? } 格式
//   - by 字段在 Event 表里是 byUserId, UI 层负责展示 user name

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteParams {
  params: Promise<{ id: string }>;  // candidateId
}

interface StageHistoryItem {
  stage: string;
  at: string;  // ISO 8601
  note?: string;
  by?: string;  // 谁改的 (userId)
}

// v0.7.30.2: 加 recommended 阶段 (顾问已推荐给客户但还未联系)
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
  offered: "var(--ds-warn-ink)",
  hired: "var(--ds-ok-ink)",
  onJob: "var(--ds-ok-ink)",
  left: "var(--ds-text-3)",
  paused: "var(--ds-text-3)",
  rejected: "var(--ds-danger-ink)",
  closed: "var(--ds-text-3)",
};

/**
 * v0.7.39: 解析 stage events (新表), 倒序, fallback 老 JSON 字段
 * @returns StageHistoryItem[] 倒序
 */
function buildHistory(pc: any): StageHistoryItem[] {
  // 1. 优先读新表 ProjectCandidateStageEvent
  const events = pc.stageEvents ?? [];
  if (events.length > 0) {
    return events
      .map((e: any) => ({
        stage: e.toStage,
        at: e.at instanceof Date ? e.at.toISOString() : String(e.at),
        note: e.note || undefined,
        by: e.byUserId,
      }))
      .sort((a: StageHistoryItem, b: StageHistoryItem) => new Date(b.at).getTime() - new Date(a.at).getTime());
  }
  // 2. fallback 老 stageHistory JSON 字段
  let history: StageHistoryItem[] = [];
  try {
    history = pc.stageHistory ? JSON.parse(pc.stageHistory) : [];
  } catch {}
  return history.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
}

export async function GET(req: NextRequest, props: RouteParams) {
  const params = await props.params;
  // v0.7.30.1: requireUser (看候选人进度是基本业务查询, 不卡 admin)
  try {
    requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  try {
    const candidate = await (prisma as any).candidate.findUnique({
      where: { id: params.id },
      select: { id: true, name: true },
    });
    if (!candidate) {
      return NextResponse.json({ error: "candidate_not_found", message: `候选人 ${params.id} 不存在` }, { status: 404 });
    }

    const projectCandidates = await (prisma as any).projectCandidate.findMany({
      where: { candidateId: params.id },
      include: {
        project: {
          select: {
            id: true,
            title: true,
            stage: true,
            status: true,
            client: { select: { id: true, name: true, tag: true } },
          },
        },
        // v0.7.39: 读新表 stage events, 倒序
        stageEvents: {
          orderBy: { at: "desc" },
          select: { id: true, fromStage: true, toStage: true, note: true, byUserId: true, at: true },
        },
      },
      orderBy: { updatedAt: "desc" },
    });

    const result = projectCandidates.map((pc: any) => {
      const history = buildHistory(pc);

      return {
        id: pc.id,
        projectId: pc.projectId,
        projectTitle: pc.project?.title || "(已删除项目)",
        projectStage: pc.project?.stage,
        projectStatus: pc.project?.status,
        clientName: pc.project?.client?.name,
        clientTag: pc.project?.client?.tag,
        currentStage: pc.stage,
        currentStageLabel: STAGE_LABEL[pc.stage] || pc.stage,
        currentStageColor: STAGE_COLOR[pc.stage] || "var(--ds-text-1)",
        // 2026-12-22 品聘借鉴: 阶段 + 结局 双层
        outcome: pc.outcome || null,
        outcomeReason: pc.outcomeReason || null,
        outcomeAt: pc.outcomeAt ? (pc.outcomeAt instanceof Date ? pc.outcomeAt.toISOString() : String(pc.outcomeAt)) : null,
        // 2026-12-22 品聘借鉴: 入职/保证期
        onboardDate: pc.onboardDate ? (pc.onboardDate instanceof Date ? pc.onboardDate.toISOString() : String(pc.onboardDate)) : null,
        probationEndDate: pc.probationEndDate ? (pc.probationEndDate instanceof Date ? pc.probationEndDate.toISOString() : String(pc.probationEndDate)) : null,
        // 倒序 history (时间轴), 每项加 label/color
        history: history.map((h) => ({
          ...h,
          label: STAGE_LABEL[h.stage] || h.stage,
          color: STAGE_COLOR[h.stage] || "var(--ds-text-1)",
        })),
        createdAt: pc.createdAt,
        updatedAt: pc.updatedAt,
      };
    });

    return NextResponse.json({
      ok: true,
      candidate: { id: candidate.id, name: candidate.name },
      projects: result,
      count: result.length,
    });
  } catch (e: any) {
    return NextResponse.json(
      { error: "fetch_failed", message: e?.message || String(e) },
      { status: 500 }
    );
  }
}
