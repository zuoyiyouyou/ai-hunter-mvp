// AI Hunter · R2 推荐报告 PATCH + 反馈 (2026-09-03 M5 P4 R2)
// PATCH /api/recommendations/[id]        改 status (sent/read/interview/rejected)

import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VALID_STATUS = ["sent", "read", "interview", "rejected"] as const;

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  let user;
  try { user = requireUser(req); } catch (e) { const authErr = authErrorResponse(e); if (authErr) return NextResponse.json(authErr.body, { status: authErr.status }); throw e; }

  let body: { status?: string };
  try { body = await req.json(); }
  catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }

  const status = String(body.status ?? "").trim();
  if (!VALID_STATUS.includes(status as any)) {
    return NextResponse.json({
      error: "invalid_status",
      message: `status 必须是 ${VALID_STATUS.join("/")}, 收到: ${status}`,
    }, { status: 400 });
  }

  const rec = await prisma.recommendation.findUnique({ where: { id: params.id } });
  if (!rec) return NextResponse.json({ error: "not_found" }, { status: 404 });

  // 状态机: sent → read → interview/rejected (单向)
  const TRANSITIONS: Record<string, string[]> = {
    sent: ["read", "interview", "rejected"],
    read: ["interview", "rejected"],
    interview: [],  // 终态
    rejected: [],    // 终态
  };
  const allowed = TRANSITIONS[rec.status] ?? [];
  if (rec.status !== status && !allowed.includes(status)) {
    return NextResponse.json({
      error: "invalid_transition",
      message: `状态机非法跳转: ${rec.status} → ${status}, 允许: ${allowed.join(",") || "终态"}`,
    }, { status: 400 });
  }

  const oldStatus = rec.status;
  const updated = await prisma.recommendation.update({
    where: { id: params.id },
    data: { status },
  });

  // M5 P4 R2 实战应用 (2026-09-03): 推荐报告状态变化 → 通知发报告的顾问 (rec.sentById)
  //   - 通知对象: rec.sentById, 排除操作人自己 (如果 leader 自己 mark 自己也排除, 避免自我打扰)
  //   - 触发条件: 真实状态跳转 (oldStatus !== newStatus) — 同状态 no-op 不通知
  //   - 终态 (interview/rejected) 用红色/绿色 header, 中间态用蓝色
  if (oldStatus !== status) {
    try {
      const { buildRecommendationStatusCard, sendFeishuCard } = await import("@/lib/feishu");
      const [project, candidate] = await Promise.all([
        prisma.project.findUnique({ where: { id: rec.projectId }, select: { id: true, title: true } }),
        prisma.candidate.findUnique({ where: { id: rec.candidateId }, select: { id: true, name: true } }),
      ]);
      if (project && candidate && rec.sentById && rec.sentById !== user.id) {
        const recipient = await prisma.user.findUnique({
          where: { id: rec.sentById },
          select: { id: true, openId: true, feishuUserId: true },
        });
        if (recipient) {
          const receiveId = recipient.openId || recipient.feishuUserId;
          if (!receiveId) {
            await prisma.feishuNotification.create({
              data: {
                workspaceId: (await resolveDefaultWorkspaceId()),
                userId: recipient.id,
                type: "recommendation_status",
                payload: JSON.stringify({ recommendationId: rec.id, oldStatus, newStatus: status, reason: "no_feishu_openId" }),
                status: "skipped",
                errorMsg: "顾问无飞书 openId, 跳过推送",
              },
            }).catch(() => {});
          } else {
            const card = buildRecommendationStatusCard({
              projectId: project.id,
              projectTitle: project.title,
              candidateName: candidate.name,
              oldStatus,
              newStatus: status,
              byUserName: user.name,
            });
            const result = await sendFeishuCard(card, receiveId);
            await prisma.feishuNotification.create({
              data: {
                workspaceId: (await resolveDefaultWorkspaceId()),
                userId: recipient.id,
                type: "recommendation_status",
                payload: JSON.stringify({ recommendationId: rec.id, oldStatus, newStatus: status }),
                status: result.ok ? "sent" : "failed",
                feishuMsgId: result.messageId,
                errorMsg: result.error,
                sentAt: result.ok ? new Date() : null,
              },
            }).catch(() => {});
          }
        }
      }
    } catch (notifyErr: any) {
      console.warn("[api/recommendations PATCH notify] 失败:", notifyErr?.message);
    }
  }

  return NextResponse.json({ ok: true, recommendation: updated });
}
