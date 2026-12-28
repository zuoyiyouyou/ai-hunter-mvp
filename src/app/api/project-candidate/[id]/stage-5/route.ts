// AI Hunter · P2 #7 5 列看板 stage 改写 API (v0.8.43 新增)
// PATCH /api/project-candidate/[id]/stage-5
//   body: { stage: 'sourced'|'contacted'|'interviewing'|'offered'|'placed', note? }
//   行为: 改 pc.stage + INSERT ProjectCandidateStageEvent (审计)
//   鉴权: requireUser + checkProjectMemberOrEditor
//   注意: 跟 10 列 Pipeline 用的 /api/admin/project-candidate/[id]/stage 互不影响
//          (那个支持 11 个 stage, 这个只支持 5 个新 stage)

import { NextRequest, NextResponse } from "next/server";
import { requireUser, checkProjectMemberOrEditor, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { isKanbanStage, kanbanStageToPipelineStage } from "@/lib/kanban-stages";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { appUrl } from "@/lib/data-auth";
import { ensureRecommendation, syncCandidateStatus } from "@/lib/pipeline-progress";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  let body: { stage?: string; note?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const stage = String(body.stage || "").trim();
  if (!isKanbanStage(stage)) {
    return NextResponse.json(
      {
        error: "invalid_stage",
        message: `stage 必须是 sourced/contacted/interviewing/offered/placed 之一, 收到: ${stage}`,
      },
      { status: 400 }
    );
  }

  const note = body.note ? String(body.note).trim().slice(0, 500) : undefined;
  const byUserId = user.id;

  try {
    const existing = await (prisma as any).projectCandidate.findUnique({
      where: { id: params.id },
      select: { id: true, projectId: true, stage: true },
    });
    if (!existing) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }

    try {
      const access = await checkProjectMemberOrEditor(req, existing.projectId);
      if (!access.allowed) {
        return NextResponse.json(
          { error: "project_forbidden", message: access.reason || "无权操作项目" },
          { status: 403 }
        );
      }
    } catch (e) {
      const r = authErrorResponse(e);
      if (r) return NextResponse.json(r.body, { status: r.status });
      throw e;
    }

    // 2026-11-25: 看板 5 态 → 主 Pipeline 11 态 写时映射
    //   看板列归属只是展示, 落库必须用主流程合法 stage,
    //   否则会污染 ProjectCandidate.stage (历史上已污染 1 条正式数据)
    const pipelineStage = kanbanStageToPipelineStage(stage);

    if (existing.stage === pipelineStage) {
      return NextResponse.json({ ok: true, noop: true, stage: pipelineStage });
    }

    const fromStage = existing.stage;
    const [updated, event] = await (prisma as any).$transaction([
      (prisma as any).projectCandidate.update({
        where: { id: params.id },
        data: { stage: pipelineStage },
        select: { id: true, projectId: true, candidateId: true, stage: true, updatedAt: true },
      }),
      (prisma as any).projectCandidateStageEvent.create({
        data: {
          projectCandidateId: params.id,
          fromStage,
          toStage: pipelineStage,
          note: note || null,
          byUserId,
        },
      }),
    ]);

    // 2026-12-25 (维护者): 看板拖拽也要联动 —— 状态跟随 + 入职自动补推荐记录
    if (pipelineStage === "hired") {
      try {
        await ensureRecommendation({
          candidateId: updated.candidateId,
          projectId: existing.projectId,
          byUserId: byUserId,
        });
      } catch (e: any) {
        console.warn("[stage-5] 自动补推荐记录失败:", e?.message || e);
      }
    }
    await syncCandidateStatus(updated.candidateId, pipelineStage);

    // M5 P4 P2 通知触发点 (2026-09-02): 候选 stage 变化 → 推飞书卡片给 leader
    //   - 通知对象: project.mainConsultantId (主顾问) / project.ownerId (项目 owner)
    //   - 非阻塞: 失败仅写日志, 不影响主流程
    //   - 范围: 全部 5 stage 都通知 (高频事件, leader 需实时掌握)
    // 注: 必须在 return 之前, 否则不可达 (之前 PATCH 返 200 但 notify 块没跑, 调试发现代码顺序错)
    try {
      const { sendFeishuCard, buildCandidateStageCard } = await import("@/lib/feishu");
      const { prisma } = await import("@/lib/prisma");

      // 拉 project 拿 mainConsultantId/ownerId
      const project = await prisma.project.findUnique({
        where: { id: existing.projectId },
        select: {
          id: true, title: true,
          mainConsultantId: true, ownerId: true,
        },
      });
      const candidate = await prisma.candidate.findUnique({
        where: { id: updated.candidateId },
        select: { id: true, name: true, currentCompany: true, currentPosition: true },
      });

      // 收集收件人: mainConsultant + owner (去重, 排除操作人自己)
      const recipientIds = Array.from(new Set([
        project?.mainConsultantId,
        project?.ownerId,
      ].filter((id): id is string => !!id && id !== byUserId)));

      if (recipientIds.length > 0 && project && candidate) {
        // 批量查收件人飞书 openId
        const recipients = await prisma.user.findMany({
          where: { id: { in: recipientIds } },
          select: { id: true, name: true, openId: true, feishuUserId: true },
        });

        const card = buildCandidateStageCard({
          projectId: project.id,
          projectTitle: project.title,
          candidateId: candidate.id,
          candidateName: candidate.name,
          currentCompany: candidate.currentCompany,
          currentPosition: candidate.currentPosition,
          fromStage,
          toStage: pipelineStage,
          byUserName: user.name,
          url: `${appUrl()}/projects/${project.id}/kanban`,
        });

        // 逐个推送 + 写 FeishuNotification 日志
        await Promise.all(recipients.map(async (r) => {
          const receiveId = r.openId || r.feishuUserId;
          if (!receiveId) {
            await prisma.feishuNotification.create({
              data: {
                workspaceId: await resolveDefaultWorkspaceId(),
                userId: r.id,
                type: "candidate_update",
                payload: JSON.stringify({ projectCandidateId: updated.id, fromStage, toStage: pipelineStage, reason: "no_feishu_openId" }),
                status: "skipped",
                errorMsg: "leader 无飞书 openId, 跳过推送",
              },
            }).catch(() => {});
            return;
          }
          const result = await sendFeishuCard(card, receiveId);
          await prisma.feishuNotification.create({
            data: {
              workspaceId: await resolveDefaultWorkspaceId(),
              userId: r.id,
              type: "candidate_update",
              payload: JSON.stringify({
                projectCandidateId: updated.id,
                projectId: project.id,
                candidateId: candidate.id,
                fromStage,
                toStage: pipelineStage,
              }),
              status: result.ok ? "sent" : "failed",
              feishuMsgId: result.messageId,
              errorMsg: result.error,
              sentAt: result.ok ? new Date() : null,
            },
          }).catch(() => {});
        }));
      }
    } catch (notifyErr: any) {
      // 通知失败不影响 stage 变更主流程
      console.warn("[stage-5 notify] 失败:", notifyErr?.message);
    }

    return NextResponse.json({
      ok: true,
      projectCandidate: updated,
      event: { id: event.id, fromStage, toStage: pipelineStage, at: event.at },
    });
  } catch (e: any) {
    if (e?.code === "P2025") {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    return NextResponse.json(
      { error: "update_failed", message: e?.message || String(e) },
      { status: 500 }
    );
  }
}
