// AI Hunter · 流程推进公共层 (2026-12-25, 品聘「动作即状态」借鉴)
//
// 背景: 之前推荐/面试/评分/Offer/入职各写各的表, 互不驱动 ——
//   直接排面试、设结局都不会补 Recommendation; 面试结果、Offer 状态也不推进阶段。
// 本文件是唯一「流程推进」入口, 各业务接口统一调用:
//   - ensureProjectCandidate: 候选人没进项目时自动建 ProjectCandidate
//   - ensureRecommendation : 同一 (候选人, 项目) 没有推荐记录时自动补一条 (幂等, 已有则复用)
//   - advanceProjectStage   : 只前进不回退地推进阶段 + 写阶段事件 + 同步候选人状态
//   - linkAndAdvance        : 上面三件事的组合 (约面试 / 建 Offer 等动作直接用)
//   - normalizeStageOutcome : 阶段 + 结局一致性纠正 (结局=通过等待面试 → 至少 interview; 淘汰类 → rejected)
//
// 约束:
//   - 全部使用 (prisma as any), 避免 schema 未生成时类型报错
//   - 任何辅助动作失败不抛给业务主流程 (调用方自行 catch 或本文件内部降级)

import { prisma } from "./prisma";
import { resolveDefaultWorkspaceId } from "./workspace-default";

/** 主流程阶段顺序 (index 越大越往后) */
export const FLOW_STAGE_ORDER = [
  "sourced",
  "recommended",
  "screened",
  "interview",
  "negotiating",
  "offered",
  "hired",
  "onJob",
] as const;

/** 旁路阶段 (不进主流程 rank, 自动推进时跳过) */
export const OFF_FLOW_STAGES = ["rejected", "paused", "closed", "left"] as const;

export function stageRank(stage: string | null | undefined): number {
  const i = FLOW_STAGE_ORDER.indexOf(stage as any);
  return i;
}

export function isOnMainFlow(stage: string | null | undefined): boolean {
  return stageRank(stage) >= 0;
}

export function isOffFlow(stage: string | null | undefined): boolean {
  return OFF_FLOW_STAGES.includes(stage as any);
}

/**
 * 阶段 + 结局一致性纠正 (2026-12-25)
 *   - 结局 = 通过等待面试, 但阶段还在 interview 之前 → 阶段纠到 interview
 *   - 结局 = 客户淘汰 / 候选人拒绝, 但阶段还没到 rejected → 阶段纠到 rejected (已入职/在职不动)
 *   - 结局 = 通过保证期 → 阶段纠到 onJob (仅当当前是 hired)
 *   - 其余原样返回
 */
export function normalizeStageOutcome(stage: string, outcome: string | null | undefined): string {
  if (!outcome) return stage;
  if (outcome === "passed_waiting_interview") {
    if (isOnMainFlow(stage) && stageRank(stage) < stageRank("interview")) return "interview";
    return stage;
  }
  if (outcome === "client_rejected" || outcome === "candidate_declined") {
    if (stage === "hired" || stage === "onJob" || stage === "left") return stage;
    return "rejected";
  }
  if (outcome === "passed_probation") {
    if (stage === "hired") return "onJob";
    if (isOnMainFlow(stage) && stageRank(stage) < stageRank("onJob")) return "onJob";
    return stage;
  }
  // 2026-12-27: 结局 = 未通过保证期 → 已入职(hired)的流程转为离职(left); 其它阶段原样返回
  if (outcome === "failed_probation") {
    if (stage === "hired") return "left";
    return stage;
  }
  return stage;
}

/** 候选人状态跟随项目阶段 (只升不降: archived 不动, placed 不被低阶段覆盖) */
export async function syncCandidateStatus(candidateId: string, toStage: string): Promise<void> {
  try {
    const rules: Record<string, { from: string[]; to: string }> = {
      interview: { from: ["active", "passive"], to: "interviewing" },
      offered: { from: ["active", "passive", "interviewing"], to: "offered" },
      hired: { from: ["active", "passive", "interviewing", "offered"], to: "placed" },
      onJob: { from: ["active", "passive", "interviewing", "offered"], to: "placed" },
    };
    const r = rules[toStage];
    if (!r) return;
    await (prisma as any).candidate.updateMany({
      where: { id: candidateId, status: { in: r.from } },
      data: { status: r.to },
    });
  } catch (e: any) {
    console.warn("[pipeline-progress] syncCandidateStatus 失败:", e?.message || e);
  }
}

/** 找该候选人在该项目下最新推荐报告路径 (自动补推荐记录时带上报告链接) */
export async function findReportUrlForPair(candidateId: string, projectId: string): Promise<string | null> {
  try {
    const rep = await (prisma as any).fcgRecommendReport.findFirst({
      where: { candidateId, projectId },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });
    return rep ? `/fcg-recommend/${rep.id}` : null;
  } catch {
    return null;
  }
}

export interface EnsurePcOptions {
  candidateId: string;
  projectId: string;
  /** 操作人 (写阶段事件用, 必须是存在的 User.id; 缺省用候选人 ownerId) */
  byUserId?: string;
  /** 新建时的初始阶段, 默认 sourced */
  initialStage?: string;
  /** 若存在且落后于该阶段则推进 (缺省不推进) */
  advanceTo?: string;
  note?: string;
}

/** 确保候选人在项目里 (未有则建 ProjectCandidate), 可选顺带推进阶段 */
export async function ensureProjectCandidate(opts: EnsurePcOptions): Promise<{ pc: any; created: boolean }> {
  const { candidateId, projectId } = opts;
  const existing = await (prisma as any).projectCandidate.findUnique({
    where: { projectId_candidateId: { projectId, candidateId } },
  });
  if (existing) {
    if (opts.advanceTo) {
      const r = await advanceProjectStage({
        pcId: existing.id,
        toStage: opts.advanceTo,
        byUserId: opts.byUserId,
        note: opts.note,
        onlyIfBehind: true,
      });
      return { pc: r.pc ?? existing, created: false };
    }
    return { pc: existing, created: false };
  }

  const initialStage = opts.initialStage || "sourced";
  const created = await (prisma as any).projectCandidate.create({
    data: {
      projectId,
      candidateId,
      stage: initialStage,
      stageHistory: JSON.stringify([{ stage: initialStage, at: new Date().toISOString(), note: opts.note || "自动加入项目" }]),
    },
  });

  // 记一条初始阶段事件 (审计)
  try {
    const by = opts.byUserId || (await resolveActorId(candidateId, projectId));
    if (by) {
      await (prisma as any).projectCandidateStageEvent.create({
        data: {
          projectCandidateId: created.id,
          fromStage: null,
          toStage: initialStage,
          note: opts.note || "自动加入项目",
          byUserId: by,
        },
      });
    }
  } catch (e: any) {
    console.warn("[pipeline-progress] 初始阶段事件写入失败:", e?.message || e);
  }

  return { pc: created, created: true };
}

/** 操作人兜底: 候选人 owner → 项目主顾问 → 项目 owner */
async function resolveActorId(candidateId: string, projectId: string): Promise<string | null> {
  try {
    const [cand, proj] = await Promise.all([
      (prisma as any).candidate.findUnique({ where: { id: candidateId }, select: { ownerId: true } }),
      (prisma as any).project.findUnique({ where: { id: projectId }, select: { mainConsultantId: true, ownerId: true } }),
    ]);
    return cand?.ownerId || proj?.mainConsultantId || proj?.ownerId || null;
  } catch {
    return null;
  }
}

export interface EnsureRecommendationOptions {
  candidateId: string;
  projectId: string;
  byUserId?: string | null;
  /** 不传则自动找已有推荐报告路径 */
  reportUrl?: string | null;
  /** 新建时推荐状态, 默认 sent */
  status?: string;
  /** 新建时审核状态, 默认 pending (审核通过才计绩效) */
  reviewStatus?: string;
}

/**
 * 幂等补推荐记录:
 *   - 同一 (候选人, 项目) 已有任何 Recommendation → 直接复用 (created=false)
 *   - 没有 → 新建一条 (created=true), 标注 sentById = 操作人或候选人 owner
 */
export async function ensureRecommendation(opts: EnsureRecommendationOptions): Promise<{ recommendation: any; created: boolean }> {
  const { candidateId, projectId } = opts;
  const existing = await (prisma as any).recommendation.findFirst({
    where: { candidateId, projectId },
    orderBy: { sentAt: "desc" },
  });
  if (existing) return { recommendation: existing, created: false };

  try {
    const workspaceId = await resolveDefaultWorkspaceId();
    let reportUrl = opts.reportUrl;
    if (reportUrl === undefined) reportUrl = await findReportUrlForPair(candidateId, projectId);
    let sentById = opts.byUserId || null;
    if (!sentById) sentById = await resolveActorId(candidateId, projectId);
    if (!sentById) sentById = "system";

    const recommendation = await (prisma as any).recommendation.create({
      data: {
        workspaceId,
        projectId,
        candidateId,
        reportUrl: reportUrl || null,
        sentById,
        status: opts.status || "sent",
        reviewStatus: opts.reviewStatus || "pending",
      },
    });
    return { recommendation, created: true };
  } catch (e: any) {
    console.warn("[pipeline-progress] ensureRecommendation 创建失败:", e?.message || e);
    const again = await (prisma as any).recommendation.findFirst({
      where: { candidateId, projectId },
      orderBy: { sentAt: "desc" },
    }).catch(() => null);
    return { recommendation: again, created: false };
  }
}

export interface AdvanceProjectStageOptions {
  pcId?: string;
  candidateId?: string;
  projectId?: string;
  toStage: string;
  byUserId?: string | null;
  note?: string;
  /** undefined=不改; null/""=清空; 其他=写 outcome + outcomeAt */
  outcome?: string | null;
  outcomeReason?: string | null;
  /** 默认 true: 只前进不回退; false=强制按 toStage 写 */
  onlyIfBehind?: boolean;
}

/**
 * 推进阶段 (动作即状态):
 *   - onlyIfBehind=true (默认): 当前阶段在旁路 (rejected/paused/closed/left) 或 rank >= 目标 rank → 不改 stage
 *     (outcome 仍会按传参写)
 *   - 改 stage 时: 更新 stage + 老 stageHistory JSON + 插入 ProjectCandidateStageEvent + 同步候选人状态
 */
export async function advanceProjectStage(opts: AdvanceProjectStageOptions): Promise<{
  pc: any;
  changed: boolean;
  fromStage: string;
  skipped?: string;
}> {
  const { toStage } = opts;
  let pc: any = null;
  if (opts.pcId) {
    pc = await (prisma as any).projectCandidate.findUnique({ where: { id: opts.pcId } });
  } else if (opts.candidateId && opts.projectId) {
    pc = await (prisma as any).projectCandidate.findUnique({
      where: { projectId_candidateId: { projectId: opts.projectId, candidateId: opts.candidateId } },
    });
  }
  if (!pc) {
    throw new Error("project_candidate_not_found");
  }

  const fromStage: string = pc.stage;
  const onlyIfBehind = opts.onlyIfBehind !== false;

  // outcome 更新构造 (hasOwnProperty 语义由 undefined 区分)
  const data: Record<string, any> = {};
  let outcomeTouched = false;
  if (Object.prototype.hasOwnProperty.call(opts, "outcome")) {
    if (opts.outcome === null || opts.outcome === "") {
      data.outcome = null;
      data.outcomeReason = null;
      data.outcomeAt = null;
    } else if (opts.outcome !== undefined) {
      data.outcome = opts.outcome;
      data.outcomeReason = (opts.outcomeReason && String(opts.outcomeReason).trim()) || null;
      data.outcomeAt = new Date();
    }
    outcomeTouched = true;
  }

  let shouldMove = true;
  let skipped: string | undefined;
  if (fromStage === toStage) {
    shouldMove = false;
    skipped = "same_stage";
  } else if (onlyIfBehind) {
    if (isOffFlow(fromStage)) {
      shouldMove = false;
      skipped = "off_flow";
    } else if (isOnMainFlow(fromStage) && isOnMainFlow(toStage) && stageRank(fromStage) >= stageRank(toStage)) {
      shouldMove = false;
      skipped = "already_ahead";
    }
  }

  if (!shouldMove) {
    if (outcomeTouched && Object.keys(data).length > 0) {
      const updated = await (prisma as any).projectCandidate.update({
        where: { id: pc.id },
        data,
      });
      return { pc: updated, changed: false, fromStage, skipped };
    }
    return { pc, changed: false, fromStage, skipped };
  }

  // stageHistory 老 JSON 字段兼容追加
  let history: any[] = [];
  try {
    history = pc.stageHistory ? JSON.parse(pc.stageHistory) : [];
  } catch {
    history = [];
  }
  const by = opts.byUserId || (await resolveActorId(pc.candidateId, pc.projectId)) || "system";
  history.push({ stage: toStage, at: new Date().toISOString(), note: opts.note || undefined, by });

  const [updated] = await (prisma as any).$transaction([
    (prisma as any).projectCandidate.update({
      where: { id: pc.id },
      data: {
        stage: toStage,
        stageHistory: JSON.stringify(history),
        ...data,
      },
    }),
    (prisma as any).projectCandidateStageEvent.create({
      data: {
        projectCandidateId: pc.id,
        fromStage,
        toStage,
        note: opts.note || null,
        byUserId: by,
      },
    }),
  ]);

  await syncCandidateStatus(pc.candidateId, toStage);

  return { pc: updated, changed: true, fromStage };
}

export interface LinkAndAdvanceOptions {
  candidateId: string;
  projectId: string;
  toStage: string;
  byUserId?: string | null;
  note?: string;
  /** 是否顺便补推荐记录, 默认 true */
  ensureRec?: boolean;
  reportUrl?: string | null;
}

/**
 * 动作统一入口: 确保候选人在项目 + 补推荐记录 + 推进阶段 (只前进).
 * 约面试 / 建 Offer 等「动作即状态」的接口直接调这个。
 */
export async function linkAndAdvance(opts: LinkAndAdvanceOptions): Promise<{
  pc: any;
  recommendation: any | null;
  recCreated: boolean;
  stageChanged: boolean;
  fromStage?: string;
}> {
  const { candidateId, projectId, toStage, byUserId } = opts;

  const { pc } = await ensureProjectCandidate({
    candidateId,
    projectId,
    byUserId: byUserId || undefined,
    note: opts.note,
  });

  let recommendation: any | null = null;
  let recCreated = false;
  if (opts.ensureRec !== false) {
    const r = await ensureRecommendation({
      candidateId,
      projectId,
      byUserId,
      reportUrl: opts.reportUrl,
    });
    recommendation = r.recommendation;
    recCreated = r.created;
  }

  const adv = await advanceProjectStage({
    pcId: pc.id,
    toStage,
    byUserId,
    note: opts.note,
    onlyIfBehind: true,
  });

  return {
    pc: adv.pc,
    recommendation,
    recCreated,
    stageChanged: adv.changed,
    fromStage: adv.fromStage,
  };
}
