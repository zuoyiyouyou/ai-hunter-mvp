// AI Hunter · 手动提醒单条 API (2026-12-28 品聘借鉴第 3 项)
// PATCH  /api/reminders/[id]  标记完成 / 取消完成 / 编辑
// DELETE /api/reminders/[id]  删除
//
// 鉴权: requireUser (session; 生产只认 HMAC session, 无有效会话 401)
// 隔离: 先按 id 查提醒, 再校验 workspaceId === 当前用户所属 workspace (不一致按 404 处理, 不暴露其它 workspace)
// 操作权限: admin 可全权; 其余仅创建者 (ownerId) 或 被指派人 (assigneeId) 可改/删; 否则 403

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { REMINDER_CATEGORY_KEYS, REMINDER_TARGET_TYPE_KEYS } from "@/lib/reminder-categories";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function getWorkspaceId(userId: string): Promise<string> {
  const dbUser = await (prisma as any).user.findUnique({
    where: { id: userId },
    select: { workspaceId: true },
  });
  return dbUser?.workspaceId || (await resolveDefaultWorkspaceId());
}

/** admin 例外可全权; 其余仅创建者或被指派人可操作 */
function canOperate(reminder: any, me: { id: string; role: string }): boolean {
  return me.role === "admin" || reminder.ownerId === me.id || reminder.assigneeId === me.id;
}

async function loadReminderInWorkspace(id: string, workspaceId: string) {
  const reminder = await (prisma as any).reminder.findUnique({ where: { id } });
  if (!reminder || reminder.workspaceId !== workspaceId) return null;
  return reminder;
}

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  let me;
  try {
    me = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const { id } = await props.params;
  const workspaceId = await getWorkspaceId(me.id);
  const reminder = await loadReminderInWorkspace(id, workspaceId);
  if (!reminder) return NextResponse.json({ error: "not_found", message: "提醒不存在" }, { status: 404 });
  if (!canOperate(reminder, me)) {
    return NextResponse.json({ error: "forbidden", message: "仅创建者、被指派人和管理员可修改该提醒" }, { status: 403 });
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体格式错误" }, { status: 400 });
  }

  const data: Record<string, any> = {};

  // 完成 / 取消完成
  if (body?.completed !== undefined) {
    if (body.completed === true) {
      data.completedAt = new Date();
      data.completedById = me.id;
    } else if (body.completed === false) {
      data.completedAt = null;
      data.completedById = null;
    } else {
      return NextResponse.json({ error: "invalid_completed", message: "completed 必须是布尔值" }, { status: 400 });
    }
  }

  if (body?.title !== undefined) {
    const title = typeof body.title === "string" ? body.title.trim().slice(0, 200) : "";
    if (!title) return NextResponse.json({ error: "missing_title", message: "提醒标题必填" }, { status: 400 });
    data.title = title;
  }
  if (body?.category !== undefined) {
    const category = typeof body.category === "string" ? body.category.trim() : "";
    if (!REMINDER_CATEGORY_KEYS.includes(category)) {
      return NextResponse.json({ error: "invalid_category", message: "未知的提醒类别" }, { status: 400 });
    }
    data.category = category;
  }
  if (body?.remindAt !== undefined) {
    const remindAt = new Date(String(body.remindAt));
    if (!body.remindAt || Number.isNaN(remindAt.getTime())) {
      return NextResponse.json({ error: "invalid_remind_at", message: "提醒时间格式不正确" }, { status: 400 });
    }
    data.remindAt = remindAt;
  }
  if (body?.targetType !== undefined) {
    if (body.targetType === null || body.targetType === "") {
      data.targetType = null;
    } else {
      const tt = String(body.targetType);
      if (!REMINDER_TARGET_TYPE_KEYS.includes(tt)) {
        return NextResponse.json(
          { error: "invalid_target_type", message: "对象类型只能是 candidate / client / project" },
          { status: 400 },
        );
      }
      data.targetType = tt;
    }
  }
  if (body?.targetId !== undefined) {
    data.targetId = body.targetId ? String(body.targetId).trim().slice(0, 100) || null : null;
  }
  if (body?.targetName !== undefined) {
    data.targetName = body.targetName ? String(body.targetName).trim().slice(0, 200) || null : null;
  }
  if (body?.note !== undefined) {
    data.note = body.note ? String(body.note).trim().slice(0, 2000) || null : null;
  }
  if (body?.assigneeId !== undefined) {
    if (body.assigneeId === null || body.assigneeId === "") {
      data.assigneeId = null;
    } else {
      const aid = String(body.assigneeId);
      if (aid !== me.id) {
        const assignee = await (prisma as any).user.findFirst({
          where: { id: aid, workspaceId },
          select: { id: true },
        });
        if (!assignee) {
          return NextResponse.json({ error: "invalid_assignee", message: "指派对象不存在或不在当前 workspace" }, { status: 400 });
        }
      }
      data.assigneeId = aid;
    }
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ ok: true, reminder });
  }

  const updated = await (prisma as any).reminder.update({ where: { id }, data });
  return NextResponse.json({ ok: true, reminder: updated });
}

export async function DELETE(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  let me;
  try {
    me = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const { id } = await props.params;
  const workspaceId = await getWorkspaceId(me.id);
  const reminder = await loadReminderInWorkspace(id, workspaceId);
  if (!reminder) return NextResponse.json({ error: "not_found", message: "提醒不存在" }, { status: 404 });
  if (!canOperate(reminder, me)) {
    return NextResponse.json({ error: "forbidden", message: "仅创建者、被指派人和管理员可删除该提醒" }, { status: 403 });
  }

  await (prisma as any).reminder.delete({ where: { id } });
  return NextResponse.json({ ok: true, id });
}
