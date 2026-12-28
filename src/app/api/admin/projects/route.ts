// AI Hunter · 项目添加 API (v0.7.7 新增, v0.7.30.1 改权限)
// POST /api/admin/projects
//   body: { name (title), clientId?, ownerId, startDate?, endDate? }
// 用途: 顾问手动添加项目 (招聘需求单)
// 权限 v0.7.30.1 修:
//   - requireBusinessUser (advisor/leader/boss 都能, 排除 admin/finance)

import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { NextRequest, NextResponse } from "next/server";
import { requireBusinessUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import {
  resolveProjectInitialReview,
  getProjectReviewerId,
  notifyReviewEvent,
  appBaseUrl,
} from "@/lib/review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";


export async function POST(req: NextRequest) {
  // v0.7.30.1: 录项目是顾问核心工作
  let me;
  try {
    me = await requireBusinessUser(req);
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

  const title = String(body.name || body.title || "").trim();
  if (!title) {
    return NextResponse.json({ error: "missing_name", message: "body.name (项目标题) 必填" }, { status: 400 });
  }

  // 2026-12-15: 缺省归属人改为当前用户 (原默认 "u-1" 在生产可能不存在)
  const ownerId = String(body.ownerId || me.id).trim();
  const ownerRow = await (prisma as any).user.findUnique({ where: { id: ownerId }, select: { id: true } });
  if (!ownerRow) {
    return NextResponse.json({ error: "invalid_owner", message: `ownerId ${ownerId} 不是系统里的用户` }, { status: 400 });
  }

  // clientId 校验 (如果给的话, 必须存在)
  let clientId: string | null = null;
  if (body.clientId) {
    clientId = String(body.clientId).trim();
    const exists = await (prisma as any).client.findUnique({ where: { id: clientId } });
    if (!exists) {
      return NextResponse.json({ error: "invalid_client", message: `clientId ${clientId} 不存在` }, { status: 400 });
    }
  }

  try {
    const workspaceId = await resolveDefaultWorkspaceId();
    // 2026-12-15: 项目职位审核初始状态 (leader/boss/admin 或无直属上级免审 approved; 否则 pending)
    const initialReview = await resolveProjectInitialReview(ownerId);
    const created = await (prisma as any).project.create({
      data: {
        workspaceId,
        title,
        clientId,
        ownerId,
        ...initialReview,
        stage: "sourced",
        status: "active",
        stalledDays: 0,
      },
      select: {
        id: true,
        title: true,
        ownerId: true,
        clientId: true,
        stage: true,
        status: true,
        reviewStatus: true,
        createdAt: true,
      },
    });
    // 待审核: 通知创建者直属上级 (best-effort, 不阻塞创建响应)
    if (initialReview.reviewStatus === "pending") {
      const reviewerId = await getProjectReviewerId(ownerId);
      if (reviewerId && reviewerId !== me.id) {
        const submitterName = (me as any).name || me.id;
        void notifyReviewEvent({
          workspaceId,
          type: "project_review_submitted",
          recipientIds: [reviewerId],
          excludeUserId: me.id,
          payload: { projectId: created.id, projectTitle: created.title, ownerId },
          title: `项目职位待审核 · ${created.title}`,
          lines: [
            `**项目职位**: ${created.title}`,
            `**提交人**: ${submitterName}`,
            "请审核：通过后项目职位才生效",
          ],
          tone: "orange",
          url: `${appBaseUrl()}/advisor/projects/${created.id}`,
        });
      }
    }
    return NextResponse.json({ ok: true, project: created });
  } catch (e: any) {
    return NextResponse.json(
      { error: "create_failed", message: e?.message || String(e) },
      { status: 500 }
    );
  }
}
