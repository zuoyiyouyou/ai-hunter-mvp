// AI Hunter · 手动提醒 API (2026-12-28 品聘借鉴第 3 项)
// GET  /api/reminders?scope=mine|others|all  列出当前 workspace 内可见的手动提醒
// POST /api/reminders                         新建提醒 (标题 / 类别 / 提醒时间 / 对象 / 备注 / 指派)
//
// 鉴权: requireUser (session; 生产只认 HMAC session, 无有效会话 401)
// 隔离: 全部读写按 session 用户所属 workspaceId 过滤; 跨 workspace 一律 404
// 口径 (对齐品聘「提醒中心」语义):
//   mine   = 我的提醒     = 指派给我 (assigneeId=我) 或 我创建给自己 (ownerId=我 且 assigneeId 为空)
//   others = 别人的提醒   = 我创建并指派给别人的 (ownerId=我 且 assigneeId 非空且不是自己)
//   all    = 所有提醒     = admin/boss 可看 workspace 全部; 其他角色只看自己相关 (ownerId=我 或 assigneeId=我)
// 额外约定: assigneeId 为空 = 自己 (不指派); 对象仅记 targetType + targetId + targetName (手填)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import {
  REMINDER_CATEGORY_KEYS,
  REMINDER_TARGET_TYPE_KEYS,
  normalizeReminderScope,
} from "@/lib/reminder-categories";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 管理员 / 老板可看 workspace 全部提醒 */
const MANAGER_ROLES = new Set(["admin", "boss"]);

async function getWorkspaceId(userId: string): Promise<string> {
  const dbUser = await (prisma as any).user.findUnique({
    where: { id: userId },
    select: { workspaceId: true },
  });
  return dbUser?.workspaceId || (await resolveDefaultWorkspaceId());
}

/**
 * 三类筛选的 where 条件 (不含 workspaceId, 调用方统一套 workspaceId)
 * mine:   指派给我 OR 我创建且未指派 (自己给自己, assigneeId 空)
 * others: 我创建 且 指派给非我的人
 * all:    admin/boss 不加限制; 其他人 = 我创建的 OR 指派给我的
 */
function scopeWhere(scope: string, meId: string, isManager: boolean): Record<string, any> {
  if (scope === "others") {
    return { ownerId: meId, AND: [{ assigneeId: { not: null } }, { assigneeId: { not: meId } }] };
  }
  if (scope === "all") {
    if (isManager) return {};
    return { OR: [{ ownerId: meId }, { assigneeId: meId }] };
  }
  return { OR: [{ assigneeId: meId }, { ownerId: meId, assigneeId: null }] };
}

export async function GET(req: NextRequest) {
  let me;
  try {
    me = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const workspaceId = await getWorkspaceId(me.id);
  const isManager = MANAGER_ROLES.has(me.role);
  const scope = normalizeReminderScope(new URL(req.url).searchParams.get("scope"));

  const reminders = await (prisma as any).reminder.findMany({
    where: { workspaceId, ...scopeWhere(scope, me.id, isManager) },
    orderBy: [{ remindAt: "asc" }],
    take: 200,
  });

  // Reminder 模型未声明 user 关系 → 单独查 workspace 用户补 ownerName / assigneeName
  const users = await (prisma as any).user.findMany({
    where: { workspaceId },
    select: { id: true, name: true },
  });
  const nameById = new Map<string, string>(users.map((u: any) => [u.id, u.name] as [string, string]));
  const decorated = reminders.map((r: any) => ({
    ...r,
    ownerName: nameById.get(r.ownerId) || r.ownerId,
    assigneeName: r.assigneeId ? nameById.get(r.assigneeId) || r.assigneeId : null,
  }));

  return NextResponse.json({ ok: true, scope, isManager, reminders: decorated, total: decorated.length });
}

export async function POST(req: NextRequest) {
  let me;
  try {
    me = requireUser(req);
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

  const workspaceId = await getWorkspaceId(me.id);

  const title = typeof body?.title === "string" ? body.title.trim().slice(0, 200) : "";
  if (!title) return NextResponse.json({ error: "missing_title", message: "提醒标题必填" }, { status: 400 });

  const category = typeof body?.category === "string" && body.category.trim() ? body.category.trim() : "other";
  if (!REMINDER_CATEGORY_KEYS.includes(category)) {
    return NextResponse.json({ error: "invalid_category", message: "未知的提醒类别" }, { status: 400 });
  }

  if (body?.remindAt === undefined || body?.remindAt === null || body?.remindAt === "") {
    return NextResponse.json({ error: "missing_remind_at", message: "提醒时间必填" }, { status: 400 });
  }
  const remindAt = new Date(String(body.remindAt));
  if (Number.isNaN(remindAt.getTime())) {
    return NextResponse.json({ error: "invalid_remind_at", message: "提醒时间格式不正确" }, { status: 400 });
  }

  let targetType: string | null = null;
  if (body?.targetType !== undefined && body?.targetType !== null && body?.targetType !== "") {
    targetType = String(body.targetType);
    if (!REMINDER_TARGET_TYPE_KEYS.includes(targetType)) {
      return NextResponse.json(
        { error: "invalid_target_type", message: "对象类型只能是 candidate / client / project" },
        { status: 400 },
      );
    }
  }
  const targetId = body?.targetId ? String(body.targetId).trim().slice(0, 100) || null : null;
  const targetName = body?.targetName ? String(body.targetName).trim().slice(0, 200) || null : null;
  const note = body?.note ? String(body.note).trim().slice(0, 2000) || null : null;

  // 指派对象: 不填 = 自己; 填了必须是同 workspace 的用户
  let assigneeId: string | null = null;
  if (body?.assigneeId !== undefined && body?.assigneeId !== null && body?.assigneeId !== "") {
    assigneeId = String(body.assigneeId);
    if (assigneeId !== me.id) {
      const assignee = await (prisma as any).user.findFirst({
        where: { id: assigneeId, workspaceId },
        select: { id: true },
      });
      if (!assignee) {
        return NextResponse.json({ error: "invalid_assignee", message: "指派对象不存在或不在当前 workspace" }, { status: 400 });
      }
    }
  }

  const created = await (prisma as any).reminder.create({
    data: {
      workspaceId,
      title,
      category,
      note,
      remindAt,
      targetType,
      targetId,
      targetName,
      ownerId: me.id,
      assigneeId,
    },
  });

  return NextResponse.json({ ok: true, reminder: created }, { status: 201 });
}
