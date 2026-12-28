// AI Hunter · /api/tasks/[id]/watch (2026-12-28 品聘借鉴 #8 任务关注)
// 范围: 单个任务的关注 / 取消关注 (TaskWatch 切换)
//
// POST /api/tasks/[id]/watch   切换当前用户对该任务的关注状态
// 鉴权: requireUser (session); 只能关注自己看得到的任务 (管理员/老板 / owner / assignee)
// 返回: { ok: true, watching: boolean }

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function POST(req: NextRequest, props: RouteParams) {
  const params = await props.params;
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  try {
    const task = await prisma.task.findUnique({
      where: { id: params.id },
      select: { id: true, workspaceId: true, ownerId: true, assigneeId: true },
    });
    if (!task || task.workspaceId !== (await resolveDefaultWorkspaceId())) {
      return NextResponse.json({ ok: false, error: "not_found", message: "任务不存在" }, { status: 404 });
    }

    const isAdmin = user.role === "admin" || user.role === "boss";
    const existing = await prisma.taskWatch.findUnique({
      where: { taskId_userId: { taskId: task.id, userId: user.id } },
    });

    // 可见校验: 管理员/老板、任务 owner/assignee 可关注; 已关注的可取消关注
    const canSee = isAdmin || task.ownerId === user.id || task.assigneeId === user.id;
    if (!canSee && !existing) {
      return NextResponse.json({ ok: false, error: "forbidden", message: "无权关注该任务" }, { status: 403 });
    }

    if (existing) {
      await prisma.taskWatch.delete({ where: { id: existing.id } });
      return NextResponse.json({ ok: true, watching: false });
    }

    await prisma.taskWatch.create({
      data: { taskId: task.id, userId: user.id },
    });
    return NextResponse.json({ ok: true, watching: true });
  } catch (e: any) {
    console.error("[api/tasks watch POST] 失败:", e);
    return NextResponse.json(
      { ok: false, error: "internal_error", message: e?.message?.slice(0, 200) },
      { status: 500 }
    );
  }
}
