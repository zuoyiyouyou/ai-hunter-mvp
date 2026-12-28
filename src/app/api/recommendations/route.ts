// AI Hunter · R2 推荐报告 API (2026-09-03 M5 P4 R2)
// GET  /api/recommendations?projectId=  列表 (含最新 feedback 状态)
// POST /api/recommendations                 创建推荐报告
// 鉴权: requireUser
// 关联: R2 设计稿 (设计: ai-hunter-r1-r2-设计.md)

import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { normalizeReviewStatus } from "@/lib/review-shared";
import {
  resolveRecommendationReviewers,
  notifyReviewEvent,
  appBaseUrl,
} from "@/lib/review";
import { ensureProjectCandidate } from "@/lib/pipeline-progress";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";


const VALID_RESULTS = ["read", "interview", "rejected"] as const;
const VALID_REJECT_REASONS = ["salary", "experience", "stability", "culture", "other"] as const;

// ============== GET 列表 ==============
export async function GET(req: NextRequest) {
  let user;
  try { user = requireUser(req); } catch (e) { const authErr = authErrorResponse(e); if (authErr) return NextResponse.json(authErr.body, { status: authErr.status }); throw e; }

  const { searchParams } = new URL(req.url);
  const projectId = searchParams.get("projectId");
  const status = searchParams.get("status");

  const where: any = { workspaceId: (await resolveDefaultWorkspaceId()) };
  if (projectId) where.projectId = projectId;
  if (status) where.status = status;

  try {
    const recs = await prisma.recommendation.findMany({
      where,
      orderBy: { sentAt: "desc" },
      take: 200,
      include: {
        candidate: { select: { id: true, name: true, currentCompany: true, currentPosition: true } },
        project: { select: { id: true, title: true } },
        feedbacks: { orderBy: { createdAt: "desc" }, take: 1 },
      },
    });

    // 统计 (漏斗)
    const funnel = { total: recs.length, sent: 0, read: 0, interview: 0, rejected: 0 };
    for (const r of recs) {
      if (r.status in funnel) (funnel as any)[r.status]++;
    }

    return NextResponse.json({ ok: true, recommendations: recs, funnel });
  } catch (e: any) {
    console.error("[api/recommendations GET] 失败:", e);
    return NextResponse.json(
      { ok: false, error: "internal_error", message: e?.message?.slice(0, 200) },
      { status: 500 }
    );
  }
}

// ============== POST 创建 ==============
export async function POST(req: NextRequest) {
  let user;
  try { user = requireUser(req); } catch (e) { const authErr2 = authErrorResponse(e); if (authErr2) return NextResponse.json(authErr2.body, { status: authErr2.status }); throw e; }

  let body: { projectId?: string; candidateId?: string; reportUrl?: string };
  try { body = await req.json(); }
  catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }

  const projectId = String(body.projectId ?? "").trim();
  const candidateId = String(body.candidateId ?? "").trim();
  const reportUrl = body.reportUrl?.trim() || null;

  if (!projectId) return NextResponse.json({ error: "projectId_required" }, { status: 400 });
  if (!candidateId) return NextResponse.json({ error: "candidateId_required" }, { status: 400 });

  // 校验项目 + candidate 存在
  const [project, candidate] = await Promise.all([
    prisma.project.findUnique({
      where: { id: projectId },
      select: { id: true, title: true, ownerId: true, mainConsultantId: true, reviewStatus: true },
    }),
    prisma.candidate.findUnique({ where: { id: candidateId }, select: { id: true, name: true } }),
  ]);
  if (!project) return NextResponse.json({ error: "project_not_found" }, { status: 404 });
  if (!candidate) return NextResponse.json({ error: "candidate_not_found" }, { status: 404 });

  // 2026-12-15: 所属项目职位未通过审核 (pending/rejected) 时禁止登记推荐报告
  if (normalizeReviewStatus(project.reviewStatus) !== "approved") {
    return NextResponse.json(
      {
        ok: false,
        error: "project_not_approved",
        message: "所属项目职位尚未通过审核，无法登记推荐报告",
      },
      { status: 409 }
    );
  }

  // 2026-12-14: 去重 (维护者「推荐报告做好后下一步动作的按钮没看到」带出来的坑)。
  //
  // 原来这个端点**没有任何查重**: 同一份报告点两次「登记推荐」就会建出两条
  // Recommendation, 「推荐汇总」里同一个人会重复出现, 漏斗统计(promote 过来的也混在一起)跟着虚高。
  // 前端虽然加了 useRef 锁, 但刷新页面 / 开两个标签页照样能重复提交。
  //
  // 去重口径: 同一 project + 同一 candidate 且**还没走完流程**的推荐视为重复。
  //   - 已完成流程的 (rejected / interview) 不拦 —— 那是上一轮的结果,
  //     客户后来又想要这个人时应该允许重新登记。
  //   - 命中重复返回 409, 带上已有记录 id, 前端可据此提示「已登记过」。
  const existing = await prisma.recommendation.findFirst({
    where: {
      projectId,
      candidateId,
      workspaceId: (await resolveDefaultWorkspaceId()),
      status: { in: ["sent", "read"] },
    },
    orderBy: { sentAt: "desc" },
    select: { id: true, status: true, sentAt: true },
  });
  if (existing) {
    return NextResponse.json(
      {
        ok: false,
        error: "already_registered",
        message: "该候选人已在本项目的推荐中（状态: "
          + (existing.status === "sent" ? "已发送" : "客户已读")
          + "），不需要重复登记。",
        recommendationId: existing.id,
      },
      { status: 409 }
    );
  }

  try {
    const rec = await prisma.recommendation.create({
      data: {
        workspaceId: (await resolveDefaultWorkspaceId()),
        projectId,
        candidateId,
        reportUrl,
        sentById: user.id,
        // 2026-12-15: 新登记推荐一律待审核 (通过才计入推荐报告绩效)
        reviewStatus: "pending",
        reviewedById: null,
        reviewedAt: null,
        reviewNote: null,
      },
    });

    // 2026-12-25 「动作即状态」(pipeline-progress 公共层):
    // 登记推荐后确保候选人已进入项目并至少到 recommended 阶段 (只前进不回退);
    // 失败只告警, 不影响推荐记录本身的创建结果。
    let pipeline: { projectCandidateId: string | null; joinedProject: boolean } = {
      projectCandidateId: null,
      joinedProject: false,
    };
    try {
      const r = await ensureProjectCandidate({
        candidateId,
        projectId,
        byUserId: user.id,
        initialStage: "recommended",
        advanceTo: "recommended",
        note: "登记推荐",
      });
      pipeline = { projectCandidateId: r.pc?.id ?? null, joinedProject: !!r.created };
    } catch (pipeErr: any) {
      console.warn("[api/recommendations POST pipeline] 推进失败:", pipeErr?.message);
    }

    // 2026-12-16: 推荐报告审核人 = 主顾问 + 创建者 + 项目成员 (排除推荐人本人);
    // 列表为空时由 leader/admin/boss 角色兜底 (见 lib/review.ts)
    const reviewerIds = await resolveRecommendationReviewers({
      projectId,
      projectOwnerId: project.ownerId,
      mainConsultantId: project.mainConsultantId,
      submitterId: user.id,
    });

    // M5 P4 R2 实战应用 (2026-09-03): 推荐报告创建 → 通知 project leader
    //   - 通知对象: project.mainConsultantId + project.ownerId, 去重 + 排除操作人自己
    //   - 通知内容: buildRecommendationCard (候选人/项目/操作人 + 推荐报告链接)
    try {
      const { buildRecommendationCard, sendFeishuCard } = await import("@/lib/feishu");
      const [project, candidate] = await Promise.all([
        prisma.project.findUnique({
          where: { id: projectId },
          select: { id: true, title: true, mainConsultantId: true, ownerId: true },
        }),
        prisma.candidate.findUnique({
          where: { id: candidateId },
          select: { id: true, name: true },
        }),
      ]);
      if (project && candidate) {
        const recipientIds = Array.from(new Set([
          project.mainConsultantId,
          project.ownerId,
        ].filter((id): id is string => !!id && id !== user.id && !reviewerIds.includes(id))));
        if (recipientIds.length > 0) {
          const recipients = await prisma.user.findMany({
            where: { id: { in: recipientIds } },
            select: { id: true, name: true, openId: true, feishuUserId: true },
          });
          const card = buildRecommendationCard({
            projectId: project.id,
            projectTitle: project.title,
            candidateId: candidate.id,
            candidateName: candidate.name,
            reportUrl,
            byUserName: user.name,
          });
          if (card) {
            await Promise.all(recipients.map(async (r) => {
              const receiveId = r.openId || r.feishuUserId;
              if (!receiveId) {
                await prisma.feishuNotification.create({
                  data: {
                    workspaceId: (await resolveDefaultWorkspaceId()),
                    userId: r.id,
                    type: "recommendation_sent",
                    payload: JSON.stringify({ recommendationId: rec.id, projectId, reason: "no_feishu_openId" }),
                    status: "skipped",
                    errorMsg: "leader 无飞书 openId, 跳过推送",
                  },
                }).catch(() => {});
                return;
              }
              const result = await sendFeishuCard(card, receiveId);
              await prisma.feishuNotification.create({
                data: {
                  workspaceId: (await resolveDefaultWorkspaceId()),
                  userId: r.id,
                  type: "recommendation_sent",
                  payload: JSON.stringify({ recommendationId: rec.id, projectId }),
                  status: result.ok ? "sent" : "failed",
                  feishuMsgId: result.messageId,
                  errorMsg: result.error,
                  sentAt: result.ok ? new Date() : null,
                },
              }).catch(() => {});
            }));
          }
        }
      }
    } catch (notifyErr: any) {
      console.warn("[api/recommendations POST notify] 失败:", notifyErr?.message);
    }

    // 2026-12-16: 通知全部推荐报告审核人 (best-effort; 列表为空时由 leader/admin/boss 兜底, 不发)
    if (reviewerIds.length > 0) {
      void notifyReviewEvent({
        workspaceId: (await resolveDefaultWorkspaceId()),
        type: "recommendation_review_submitted",
        recipientIds: reviewerIds,
        excludeUserId: user.id,
        payload: { recommendationId: rec.id, projectId, submitterId: user.id },
        title: `推荐报告待审核 · ${candidate.name}`,
        lines: [
          `**候选人**: ${candidate.name}`,
          `**项目**: ${project.title}`,
          `**推荐人**: ${user.name || user.id}`,
          "请审核：通过后才计入推荐报告绩效",
        ],
        tone: "orange",
        url: `${appBaseUrl()}/recommendations`,
      });
    }

    return NextResponse.json({ ok: true, recommendation: rec, pipeline }, { status: 201 });
  } catch (e: any) {
    console.error("[api/recommendations POST] 失败:", e);
    return NextResponse.json(
      { ok: false, error: "create_failed", message: e?.message?.slice(0, 200) },
      { status: 500 }
    );
  }
}
