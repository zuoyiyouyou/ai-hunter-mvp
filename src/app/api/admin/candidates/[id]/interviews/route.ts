// AI Hunter · 候选人面试记录 API (v0.7.34 新增)
// GET  /api/admin/candidates/[id]/interviews   - 列表 (按候选人跨项目所有面试)
// POST /api/admin/candidates/[id]/interviews   - 创建 (录面试反馈)
//
// 权限:
//   - GET  : requireUser (任何登录用户能看)
//   - POST : requireBusinessUser (advisor/leader/boss, admin/finance 排除)
//
// 之前设计: Interview 跟 ProjectCandidate 关联 (1 对多), UI 列表按候选人跨项目拉
//   这样避免"候选人详情 → 项目 → 面试"3 层嵌套, 单页一次拿全
//
// 数据迁移 (v0.7.34 阶段 1):
//   - 老 Communication.type="interview" 暂保留, v0.7.35 迁移脚本把 interview Communication
//     转写到 Interview 表 (用 communicationId 关联字段 trace 来源)
//   - v0.7.34 阶段 1: 新面试直接走 Interview 表, 老的还在 Communication, UI 整合展示
//     但本 API 只返 Interview 表的 (Communication 老的 UI 单独维护)

import { NextRequest, NextResponse } from "next/server";
import { requireUser, requireBusinessUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { normalizeReviewStatus } from "@/lib/review-shared";
import { projectNotApprovedResponse } from "@/lib/review-guard";
import { linkAndAdvance } from "@/lib/pipeline-progress";
import { sendNotifyCard } from "@/lib/feishu-notify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteParams { params: Promise<{ id: string }>; }  // candidateId

export async function GET(_req: NextRequest, props: RouteParams) {
  const params = await props.params;
  let user;
  try { user = requireUser(_req); } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
  void user;

  const candidate = await prisma.candidate.findUnique({
    where: { id: params.id },
    select: { id: true, name: true },
  });
  if (!candidate) {
    return NextResponse.json({ ok: false, error: "candidate_not_found" }, { status: 404 });
  }

  // 跨项目取所有面试 (按 ProjectCandidate 关联 join)
  const list = await (prisma as any).interview.findMany({
    where: { projectCandidate: { candidateId: params.id } },
    orderBy: [{ scheduledAt: "desc" }],
    include: {
      projectCandidate: {
        select: {
          id: true, projectId: true, stage: true,
          project: { select: { id: true, title: true } },
        },
      },
    },
  });

  return NextResponse.json({
    ok: true,
    candidateId: candidate.id,
    candidateName: candidate.name,
    total: list.length,
    interviews: list.map((iv: any) => ({
      id: iv.id,
      projectCandidateId: iv.projectCandidateId,
      projectId: iv.projectCandidate?.projectId,
      projectTitle: iv.projectCandidate?.project?.title,
      candidateStage: iv.projectCandidate?.stage,
      round: iv.round,
      type: iv.type,
      scheduledAt: iv.scheduledAt,
      durationMin: iv.durationMin,
      location: iv.location,
      interviewerIds: safeJSON(iv.interviewerIds, []) as string[],
      interviewerNames: iv.interviewerNames ?? null,
      feedback: iv.feedback,
      score: iv.score,
      recommendation: iv.recommendation,
      dimensions: safeJSON(iv.dimensions, {}) as Record<string, number>,
      status: iv.status,
      kpiUserId: iv.kpiUserId ?? null,
      communicationId: iv.communicationId,
      createdAt: iv.createdAt,
      updatedAt: iv.updatedAt,
    })),
  });
}

export async function POST(req: NextRequest, props: RouteParams) {
  const params = await props.params;
  let user;
  try { user = await requireBusinessUser(req); } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }

  // 必填字段
  const projectCandidateId = String(body.projectCandidateId || "").trim();
  const scheduledAt = body.scheduledAt ? new Date(body.scheduledAt) : null;
  if (!projectCandidateId) {
    return NextResponse.json({ ok: false, error: "missing_projectCandidateId", message: "必填" }, { status: 400 });
  }
  if (!scheduledAt || isNaN(scheduledAt.getTime())) {
    return NextResponse.json({ ok: false, error: "missing_scheduledAt", message: "必填, ISO 8601" }, { status: 400 });
  }

  // 验证 ProjectCandidate 存在 + candidate 匹配
  const pc = await (prisma as any).projectCandidate.findUnique({
    where: { id: projectCandidateId },
    select: { id: true, candidateId: true, projectId: true },
  });
  if (!pc) {
    return NextResponse.json({ ok: false, error: "project_candidate_not_found" }, { status: 404 });
  }
  if (pc.candidateId !== params.id) {
    return NextResponse.json({ ok: false, error: "candidate_mismatch" }, { status: 400 });
  }

  // 2026-12-15: 项目职位未通过审核时禁止约面试 (创建 interview 之前拦截)
  const [project, cand] = await Promise.all([
    prisma.project.findUnique({
      where: { id: pc.projectId },
      select: { id: true, title: true, reviewStatus: true },
    }),
    prisma.candidate.findUnique({
      where: { id: params.id },
      select: { id: true, name: true },
    }),
  ]);
  if (!project || normalizeReviewStatus(project.reviewStatus) !== "approved") {
    return projectNotApprovedResponse(project?.title);
  }

  // 选填字段
  const round = Number.isFinite(Number(body.round)) ? Math.max(1, Math.min(99, Number(body.round))) : 1;
  const type = String(body.type || "onsite").trim();
  const durationMin = Number.isFinite(Number(body.durationMin)) ? Number(body.durationMin) : 60;
  const location = String(body.location || "").trim().slice(0, 500) || null;
  const interviewerIds = Array.isArray(body.interviewerIds) ? JSON.stringify(body.interviewerIds) : null;
  // 2026-12-22 品聘借鉴: 面试官姓名文本 (选填, 空串/空白 → null)
  const interviewerNames = body.interviewerNames != null
    ? String(body.interviewerNames).trim().slice(0, 200) || null
    : null;
  const feedback = String(body.feedback || "").trim().slice(0, 10000) || null;
  const score = Number.isFinite(Number(body.score)) ? Math.max(0, Math.min(100, Number(body.score))) : null;
  const recommendation = String(body.recommendation || "").trim().slice(0, 50) || null;
  const dimensions = body.dimensions && typeof body.dimensions === "object" ? JSON.stringify(body.dimensions) : null;
  const status = String(body.status || "scheduled").trim();
  // 2026-12-25: KPI 归属 (可选, 选填 User.id, 空串/空白 → null)
  const kpiUserId = body.kpiUserId != null ? String(body.kpiUserId).trim() || null : null;

  try {
    const created = await (prisma as any).interview.create({
      data: {
        projectCandidateId,
        round, type,
        scheduledAt, durationMin,
        location, interviewerIds,
        interviewerNames,
        feedback, score, recommendation, dimensions,
        status,
        kpiUserId,
      },
    });

    // 2026-12-25 「动作即状态」: 排面试 → 自动补推荐记录 + 阶段推进到 interview (只前进不回退)
    // 失败不影响面试创建 (best-effort)
    try {
      await linkAndAdvance({
        candidateId: params.id,
        projectId: pc.projectId,
        toStage: "interview",
        byUserId: user.id,
        note: "安排面试",
      });
    } catch (e: any) {
      console.warn("[interview POST] 流程推进失败:", e?.message || e);
    }

    // 2026-12-25: 给面试官 (系统用户) 发飞书提醒 (best-effort, 失败不影响创建)
    const parsedInterviewerIds = safeJSON(interviewerIds, []) as string[];
    await notifyInterviewers({
      interviewerIds: Array.isArray(parsedInterviewerIds) ? parsedInterviewerIds : [],
      candidateId: params.id,
      candidateName: cand?.name || "候选人",
      projectTitle: project.title || "",
      round,
      scheduledAt,
      type,
      location,
    });

    return NextResponse.json({
      ok: true,
      interview: {
        id: created.id,
        projectCandidateId: created.projectCandidateId,
        round: created.round,
        type: created.type,
        scheduledAt: created.scheduledAt,
        durationMin: created.durationMin,
        location: created.location,
        interviewerIds: safeJSON(created.interviewerIds, []) as string[],
        interviewerNames: created.interviewerNames ?? null,
        feedback: created.feedback,
        score: created.score,
        recommendation: created.recommendation,
        dimensions: safeJSON(created.dimensions, {}) as Record<string, number>,
        status: created.status,
        kpiUserId: created.kpiUserId ?? null,
      },
    });
  } catch (e: any) {
    console.error("[interview POST] error:", e?.message);
    return NextResponse.json(
      { ok: false, error: "create_failed", message: e?.message || "创建失败" },
      { status: 500 }
    );
  }
}

function safeJSON(s: string | null, fallback: any) {
  if (!s) return fallback;
  try { return JSON.parse(s); } catch { return fallback; }
}

// 2026-12-25: 给面试官 (系统用户, 有 openId / feishuUserId) 发飞书面试提醒
// best-effort: 内部全程 try/catch, 任何失败只打日志不影响面试创建
const IV_TYPE_LABEL: Record<string, string> = {
  phone: "电话面试",
  onsite: "现场面试",
  video: "视频面试",
  written: "笔试",
};

async function notifyInterviewers(opts: {
  interviewerIds: string[];
  candidateId: string;
  candidateName: string;
  projectTitle: string;
  round: number;
  scheduledAt: Date;
  type: string;
  location: string | null;
}) {
  try {
    const ids = opts.interviewerIds.filter((x) => typeof x === "string" && x.trim());
    if (ids.length === 0) return;
    const users = await (prisma as any).user.findMany({
      where: { id: { in: ids } },
      select: { id: true, openId: true, feishuUserId: true },
    });
    const recipients = users
      .map((u: any) => (u.openId || u.feishuUserId || "") as string)
      .filter((rid: string) => !!rid);
    if (recipients.length === 0) return;

    const when = opts.scheduledAt.toLocaleString("zh-CN", { hour12: false });
    const baseUrl = process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || "";
    const lines = [
      "**候选人** · " + opts.candidateName,
      ...(opts.projectTitle ? ["**项目** · " + opts.projectTitle] : []),
      "**轮次** · 第 " + opts.round + " 轮 (" + (IV_TYPE_LABEL[opts.type] || opts.type) + ")",
      "**时间** · " + when,
      ...(opts.location ? ["**地点** · " + opts.location] : []),
    ];
    const actionUrl = baseUrl ? baseUrl.replace(/\/+$/, "") + "/advisor/candidates/" + opts.candidateId : "";
    const card: Record<string, unknown> = {
      config: { wide_screen_mode: true },
      header: { template: "blue", title: { tag: "plain_text", content: "AI Hunter · 面试提醒" } },
      elements: [
        { tag: "div", text: { tag: "lark_md", content: lines.join("\n") } },
        ...(actionUrl
          ? [{
              tag: "action",
              actions: [{
                tag: "button",
                text: { tag: "plain_text", content: "查看候选人" },
                type: "primary",
                url: actionUrl,
              }],
            }]
          : []),
        { tag: "note", elements: [{ tag: "plain_text", content: "AI Hunter · 面试安排提醒" }] },
      ],
    };
    await Promise.all(recipients.map((rid: string) => sendNotifyCard(card, rid).catch(() => null)));
  } catch (e: any) {
    console.warn("[interview POST] 飞书提醒失败:", e?.message || e);
  }
}
