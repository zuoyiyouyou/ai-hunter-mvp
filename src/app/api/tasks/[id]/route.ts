// AI Hunter · /api/tasks/[id] (v0.8.18 新增, D2.3 CalDAV 任务双向 #3)
// 范围: 单个 task 的 GET / PATCH / DELETE
//
// 鉴权: requireUser (owner / assignee / admin)
import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { syncTaskToCalDav } from "@/lib/feishu-caldav-sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteParams { params: Promise<{ id: string }> }

async function findTaskForUser(taskId: string, user: { id: string; role: string }) {
  const task = await prisma.task.findUnique({
    where: { id: taskId },
    include: {
      candidate: { select: { id: true, name: true } },
    },
  });
  if (!task) return { error: "not_found", status: 404 };

  const isAdmin = user.role === "admin" || user.role === "boss";
  const isOwnerOrAssignee = task.ownerId === user.id || task.assigneeId === user.id;
  if (!isAdmin && !isOwnerOrAssignee) {
    return { error: "forbidden", status: 403 };
  }
  return { task };
}

// ============== GET ==============
export async function GET(req: NextRequest, props: RouteParams) {
  const params = await props.params;
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const { task, error, status } = await findTaskForUser(params.id, user);
  if (error) {
    return NextResponse.json({ ok: false, error }, { status: status || 500 });
  }

  return NextResponse.json({ ok: true, task });
}

// ============== PATCH ==============
export async function PATCH(req: NextRequest, props: RouteParams) {
  const params = await props.params;
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const { task, error, status } = await findTaskForUser(params.id, user);
  if (error) {
    return NextResponse.json({ ok: false, error }, { status: status || 500 });
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "invalid_json" },
      { status: 400 }
    );
  }

  // 字段白名单
  const updateData: any = {};
  if (body.title !== undefined) {
    if (typeof body.title !== "string" || body.title.trim().length === 0 || body.title.length > 200) {
      return NextResponse.json(
        { ok: false, error: "invalid_title", message: "title 必填且 ≤ 200 字符" },
        { status: 400 }
      );
    }
    updateData.title = body.title.trim();
  }
  if (body.description !== undefined) {
    updateData.description = body.description?.trim() || null;
  }
  if (body.dueDate !== undefined) {
    if (body.dueDate === null) {
      updateData.dueDate = null;
    } else {
      const d = new Date(body.dueDate);
      if (isNaN(d.getTime())) {
        return NextResponse.json(
          { ok: false, error: "invalid_dueDate" },
          { status: 400 }
        );
      }
      updateData.dueDate = d;
    }
  }
  if (body.priority !== undefined) {
    const p = Number(body.priority);
    if (p < 1 || p > 9) {
      return NextResponse.json(
        { ok: false, error: "invalid_priority" },
        { status: 400 }
      );
    }
    updateData.priority = p;
  }
  if (body.assigneeId !== undefined) {
    updateData.assigneeId = body.assigneeId || null;
  }
  if (body.status !== undefined) {
    const valid = ["NEEDS-ACTION", "IN-PROCESS", "COMPLETED", "CANCELLED"];
    if (!valid.includes(body.status)) {
      return NextResponse.json(
        { ok: false, error: "invalid_status", message: `status 必须是 ${valid.join("/")} 之一` },
        { status: 400 }
      );
    }
    updateData.status = body.status;
    // COMPLETED 时自动填 completedAt (首次)
    if (body.status === "COMPLETED" && !task.completedAt) {
      updateData.completedAt = new Date();
    }
    if (body.status !== "COMPLETED" && task.completedAt) {
      updateData.completedAt = null; // 撤销完成
    }
  }

  // v0.8.18: 任何本地修改都标记 externalSyncStatus=pending (等 D2.2 飞书同步)
  if (Object.keys(updateData).length > 0) {
    updateData.externalSyncStatus = "pending";
  }

  try {
    const updated = await prisma.task.update({
      where: { id: params.id },
      data: updateData,
    });

    // v0.8.18: fire-and-forget 同步到飞书 CalDAV (D2.2 #2)
    setImmediate(() => {
      void syncTaskToCalDav({ taskId: updated.id });
    });

    return NextResponse.json({ ok: true, task: updated });
  } catch (e: any) {
    console.error(`[api/tasks PATCH] 失败:`, e);
    return NextResponse.json(
      { ok: false, error: "internal_error", message: e?.message?.slice(0, 200) },
      { status: 500 }
    );
  }
}

// ============== DELETE ==============
export async function DELETE(req: NextRequest, props: RouteParams) {
  const params = await props.params;
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // 只 owner + admin 能删
  const task = await prisma.task.findUnique({
    where: { id: params.id },
    select: { ownerId: true },
  });
  if (!task) {
    return NextResponse.json({ ok: false, error: "not_found" }, { status: 404 });
  }
  const isAdmin = user.role === "admin" || user.role === "boss";
  if (!isAdmin && task.ownerId !== user.id) {
    return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  }

  try {
    await prisma.task.delete({ where: { id: params.id } });
    return NextResponse.json({ ok: true });
  } catch (e: any) {
    console.error(`[api/tasks DELETE] 失败:`, e);
    return NextResponse.json(
      { ok: false, error: "internal_error", message: e?.message?.slice(0, 200) },
      { status: 500 }
    );
  }
}
