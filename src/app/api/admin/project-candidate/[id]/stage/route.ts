// AI Hunter · ProjectCandidate Stage PATCH API (v0.7.7.9 新增, v0.7.30.1 改权限, v0.7.39 拆表)
// PATCH /api/admin/project-candidate/[id]/stage
//   body: { stage, note?, by? }
// 用途: 候选人详情页"项目进展"时间轴推进 (改 stage, 自动 append stage event)
// 权限 v0.7.30.1 修:
//   - requireUser + 项目级 checkProjectMemberOrEditor
//   - 改候选人阶段是项目组成员都能做的事, 不该卡 admin only
//
// v0.7.39 拆表修:
//   - 老 stageHistory JSON 字段保留 (标 @deprecated), 新写只走 ProjectCandidateStageEvent 表
//   - 每次 stage 变化 INSERT 一条 StageEvent (fromStage, toStage, note, byUserId, at)
//   - 解决并发更新 JSON 字段丢数据的问题 (OpenCATS status_history 单独表思路)
//   - 末尾调 applyStageSideEffects (hired → close Offer 联动, fire-and-forget 不阻塞)

import { NextRequest, NextResponse } from "next/server";
import { requireUser, checkProjectMemberOrEditor, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { applyStageSideEffects } from "@/lib/stage-side-effects";
import { OUTCOME_KEYS, isValidOutcome } from "@/lib/outcome";
import { ensureRecommendation, normalizeStageOutcome, syncCandidateStatus } from "@/lib/pipeline-progress";
import { createProbationFailedRefundTask } from "@/lib/probation-refund";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteParams {
  params: Promise<{ id: string }>;  // projectCandidate.id
}

// v0.7.30.2: 加 "recommended" 阶段 (已推荐, 在 sourced → screened 中间, 表示顾问已推荐给客户但还未联系)
const VALID_STAGES = new Set([
  "sourced", "recommended", "screened", "interview", "negotiating", "offered", "hired",
  "onJob", "left", "paused", "rejected", "closed",
]);

// 2026-12-22 品聘借鉴: 保证期 = 入职日 + guaranteeMonths 个月 (固定加月, 月末自动收敛到当月最后一天)
function addMonths(base: Date, months: number): Date {
  const d = new Date(base.getTime());
  const day = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + months);
  // 处理 1/31 + 1 月 → 2/28 的回退
  if (d.getUTCDate() < day) d.setUTCDate(0);
  return d;
}

function parseOptionalDate(v: unknown): { ok: true; date: Date | null } | { ok: false } {
  if (v === undefined || v === null || v === "") return { ok: true, date: null };
  const d = new Date(v as any);
  if (Number.isNaN(d.getTime())) return { ok: false };
  return { ok: true, date: d };
}

function onboardingDatesOf(updatedOnly: any, existing: any) {
  return {
    onboardDate: updatedOnly.onboardDate || existing.onboardDate || null,
    probationEndDate: updatedOnly.probationEndDate || existing.probationEndDate || null,
  };
}

// 计算 hired 时的 onboardDate / probationEndDate (缺省 now / 入职+guaranteeMonths月)
async function resolveOnboardDates(prisma: any, existing: any, body: any) {
  const proj = await prisma.project.findUnique({
    where: { id: existing.projectId },
    select: { guaranteeMonths: true },
  });
  const months = Number(proj?.guaranteeMonths) > 0 ? Number(proj.guaranteeMonths) : 3;

  let onboard = existing.onboardDate || null;
  if (body.onboardDate === undefined || body.onboardDate === null || body.onboardDate === "") {
    if (!onboard) onboard = new Date();
  } else {
    onboard = new Date(body.onboardDate);
  }
  let probationEnd = existing.probationEndDate || null;
  if (body.probationEndDate !== undefined && body.probationEndDate !== null && body.probationEndDate !== "") {
    probationEnd = new Date(body.probationEndDate);
  }
  if (!probationEnd) probationEnd = addMonths(onboard, months);
  return { onboardDate: onboard, probationEndDate: probationEnd };
}

// 入职回写候选人: 当前公司=客户名, 当前职位=项目 title, 当前年薪=Offer.salary/10000 (万)
async function syncHiredCandidate(prisma: any, pc: any, dates: { onboardDate?: Date | null }) {
  try {
    const [project, offer] = await Promise.all([
      prisma.project.findUnique({ where: { id: pc.projectId }, select: { title: true, client: { select: { name: true } } } }),
      prisma.offer.findFirst({
        where: { candidateId: pc.candidateId, projectId: pc.projectId },
        orderBy: { createdAt: "desc" },
        select: { salary: true },
      }),
    ]);
    const data: Record<string, any> = {};
    if (project?.client?.name) data.currentCompany = project.client.name;
    if (project?.title) data.currentPosition = project.title;
    if (offer?.salary && Number(offer.salary) > 0) data.currentSalary = +(Number(offer.salary) / 10000).toFixed(1);
    if (Object.keys(data).length) {
      await prisma.candidate.update({ where: { id: pc.candidateId }, data });
    }
  } catch (e: any) {
    console.error("[stage] syncHiredCandidate failed:", e?.message || e);
  }
}

export async function PATCH(req: NextRequest, props: RouteParams) {
  const params = await props.params;
  // v0.7.30.1: requireUser + 项目级权限 (先查 pc 拿到 projectId)
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体格式错误" }, { status: 400 });
  }

  const stage = String(body.stage || "").trim();
  if (!VALID_STAGES.has(stage)) {
    return NextResponse.json(
      { error: "invalid_stage", message: `stage 必须是 ${Array.from(VALID_STAGES).join(",")} 之一, 收到: ${stage}` },
      { status: 400 }
    );
  }

  const note = body.note ? String(body.note).trim().slice(0, 500) : undefined;
  const by = body.by ? String(body.by).trim().slice(0, 100) : (user?.id || "unknown");

  // 2026-12-22 品聘借鉴: 阶段 + 结局 双层建模 (outcome 为可选字段)
  //   · 未传 outcome → 不改结局, 保持旧行为
  //   · outcome 传 "" / null → 清空结局与原因
  //   · outcome 合法 key → 写 outcome/outcomeAt, 可选 outcomeReason
  //   · 非法值 → 400 invalid_outcome
  const hasOutcomeField = Object.prototype.hasOwnProperty.call(body, "outcome");
  let outcomeUpdate: Record<string, any> | null = null;
  if (hasOutcomeField) {
    const rawOutcome = body.outcome == null ? "" : String(body.outcome).trim();
    if (rawOutcome === "") {
      outcomeUpdate = { outcome: null, outcomeReason: null, outcomeAt: null };
    } else if (!isValidOutcome(rawOutcome)) {
      return NextResponse.json(
        { error: "invalid_outcome", message: `outcome 必须是 ${OUTCOME_KEYS.join(",")} 之一, 收到: ${rawOutcome}` },
        { status: 400 }
      );
    } else {
      const reason = body.outcomeReason == null ? "" : String(body.outcomeReason).trim().slice(0, 500);
      outcomeUpdate = { outcome: rawOutcome, outcomeReason: reason || null, outcomeAt: new Date() };
    }
  }

  // 2026-12-25 (维护者: 逻辑不对): 阶段 + 结局一致性自动纠正
  //   · 结局=通过等待面试 但阶段还在 interview 之前 → 自动纠到 interview
  //   · 结局=客户淘汰/候选人拒绝 但阶段还没到 rejected → 自动纠到 rejected (已入职/在职不动)
  //   · 结局=通过保证期 → 自动纠到 onJob (hired 时)
  let targetStage = stage;
  if (outcomeUpdate && outcomeUpdate.outcome) {
    targetStage = normalizeStageOutcome(stage, outcomeUpdate.outcome as string);
  }

  // 2026-12-22 品聘借鉴: 入职/保证期结构化 (stage=hired 时)
  //   · onboardDate 可选, 缺省 now (重复提交 hired 保留原值)
  //   · probationEndDate 可选, 缺省 = onboardDate + project.guaranteeMonths 个月 (默认 3)
  let onboardUpdate: Record<string, any> | null = null;
  if (stage === "hired") {
    const od = parseOptionalDate(body.onboardDate);
    if (!od.ok) {
      return NextResponse.json({ error: "invalid_onboard_date", message: "入职日期格式不正确" }, { status: 400 });
    }
    const pd = parseOptionalDate(body.probationEndDate);
    if (!pd.ok) {
      return NextResponse.json({ error: "invalid_probation_date", message: "保证期结束日期格式不正确" }, { status: 400 });
    }
    onboardUpdate = {
      onboardDate: od.date || undefined,
      probationEndDate: pd.date || undefined,
    };
  }

  const PC_SELECT = {
    id: true, projectId: true, candidateId: true, stage: true,
    outcome: true, outcomeReason: true, outcomeAt: true,
    onboardDate: true, probationEndDate: true,
    stageHistory: true, createdAt: true, updatedAt: true,
  };

  try {
    const existing = await (prisma as any).projectCandidate.findUnique({
      where: { id: params.id },
    });
    if (!existing) {
      return NextResponse.json({ error: "not_found", message: `ProjectCandidate ${params.id} 不存在` }, { status: 404 });
    }

    // v0.7.30.1: 项目级权限校验 (业务用户改 stage 该能改)
    try {
      const access = await checkProjectMemberOrEditor(req, existing.projectId);
      if (!access.allowed) {
        return NextResponse.json(
          { error: "project_forbidden", message: access.reason || `无权操作项目 ${existing.projectId}` },
          { status: 403 }
        );
      }
    } catch (e) {
      const r = authErrorResponse(e);
      if (r) return NextResponse.json(r.body, { status: r.status });
      throw e;
    }

    // 同一 stage 不做事, 直接返 ok —— 但带了 outcome / 入职日期时仍要落库 (不追加 stage event)
    if (existing.stage === targetStage) {
      const extraOnly: Record<string, any> = { ...(outcomeUpdate || {}) };
      if (onboardUpdate) {
        // 重复提交 hired: 已有的入职日期保留, 只补缺的
        if (onboardUpdate.onboardDate && !existing.onboardDate) extraOnly.onboardDate = onboardUpdate.onboardDate;
        if (onboardUpdate.probationEndDate && !existing.probationEndDate) extraOnly.probationEndDate = onboardUpdate.probationEndDate;
      }
      if (!Object.keys(extraOnly).length) {
        return NextResponse.json({ ok: true, projectCandidate: existing, noop: true });
      }
      const updatedOnly = await (prisma as any).projectCandidate.update({
        where: { id: params.id },
        data: extraOnly,
        select: PC_SELECT,
      });
      if (targetStage === "hired" || stage === "hired") {
        await syncHiredCandidate(prisma, existing, onboardingDatesOf(updatedOnly, existing));
      }
      // 2026-12-27: 未通过保证期 → 建「退款/业绩回冲」任务 (幂等, best-effort)
      if (outcomeUpdate && outcomeUpdate.outcome === "failed_probation") {
        try {
          await createProbationFailedRefundTask({
            candidateId: existing.candidateId,
            projectId: existing.projectId,
            byUserId: user?.id || by,
          });
        } catch (e: any) {
          console.warn("[stage] 保证期未通过退款任务创建失败:", e?.message || e);
        }
      }
      return NextResponse.json({ ok: true, projectCandidate: updatedOnly, outcomeOnly: true });
    }

    // v0.7.39: INSERT ProjectCandidateStageEvent (替代老 JSON 字段 stageHistory 拼接)
    // 老 stageHistory 字段继续保留 + 同步更新 (向后兼容, 给读老字段的 API 用), v1.0 删
    const fromStage = existing.stage;
    const eventInsert = (prisma as any).projectCandidateStageEvent.create({
      data: {
        projectCandidateId: existing.id,
        fromStage,
        toStage: targetStage,
        note: note || null,
        byUserId: by,
      },
    });

    // 同步更新老 JSON 字段 (向后兼容, 直到 v1.0 删)
    let history: any[] = [];
    try {
      history = existing.stageHistory ? JSON.parse(existing.stageHistory) : [];
    } catch {
      history = [];
    }
    history.push({
      stage: targetStage,
      at: new Date().toISOString(),
      note: note || undefined,
      by,
    });

    // 入职: 算 effective onboardDate / probationEndDate (缺省值需要项目 guaranteeMonths)
    let finalOnboard: Record<string, any> = {};
    if (stage === "hired" || targetStage === "hired") {
      finalOnboard = await resolveOnboardDates(prisma, existing, body);
    }

    const [updated, _event] = await (prisma as any).$transaction([
      (prisma as any).projectCandidate.update({
        where: { id: params.id },
        data: {
          stage: targetStage,
          // 老 stageHistory 字段继续写, v1.0 删 (v0.7.39 标 @deprecated)
          stageHistory: JSON.stringify(history),
          ...(outcomeUpdate || {}),
          ...finalOnboard,
        },
        select: PC_SELECT,
      }),
      eventInsert,
    ]);

    // 2026-12-22 品聘借鉴: 入职回写候选人 (当前公司/职位/薪资)
    if (stage === "hired" || targetStage === "hired") {
      await syncHiredCandidate(prisma, existing, finalOnboard);
    }

    // 2026-12-25: 入职自动补推荐记录 (直接办入职没登记过推荐时不再漏人)
    if (targetStage === "hired") {
      try {
        await ensureRecommendation({
          candidateId: existing.candidateId,
          projectId: existing.projectId,
          byUserId: user?.id || by,
        });
      } catch (e: any) {
        console.warn("[stage] 自动补推荐记录失败:", e?.message || e);
      }
    }

    // 2026-12-27 品聘借鉴(动作即状态): 拖到「已推荐」也自动补推荐记录 (原来只有 hired 才补)
    if (targetStage === "recommended") {
      try {
        await ensureRecommendation({
          candidateId: existing.candidateId,
          projectId: existing.projectId,
          byUserId: user?.id || by,
        });
      } catch (e: any) {
        console.warn("[stage] 推荐阶段自动补推荐记录失败:", e?.message || e);
      }
    }

    // 2026-12-27: 未通过保证期 → 建「退款/业绩回冲」任务 (幂等, best-effort)
    if (outcomeUpdate && outcomeUpdate.outcome === "failed_probation") {
      try {
        await createProbationFailedRefundTask({
          candidateId: existing.candidateId,
          projectId: existing.projectId,
          byUserId: user?.id || by,
        });
      } catch (e: any) {
        console.warn("[stage] 保证期未通过退款任务创建失败:", e?.message || e);
      }
    }

    // 2026-12-25: 候选人状态跟随阶段 (进面/Offer/入职), 只升不降
    await syncCandidateStatus(existing.candidateId, targetStage);

    // v0.7.39: 阶段副作用 (hired → close Offer 联动), fire-and-forget 不阻塞
    applyStageSideEffects({
      pcId: params.id,
      fromStage,
      toStage: targetStage,
      byUserId: by,
      prisma,
    }).catch((e) => console.error("[stage-side-effects]", e));

    return NextResponse.json({ ok: true, projectCandidate: updated });
  } catch (e: any) {
    if (e?.code === "P2025") {
      return NextResponse.json({ error: "not_found", message: `ProjectCandidate ${params.id} 不存在` }, { status: 404 });
    }
    return NextResponse.json(
      { error: "update_failed", message: e?.message || String(e) },
      { status: 500 }
    );
  }
}
