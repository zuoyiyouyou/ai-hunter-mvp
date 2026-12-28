// AI Hunter · 手动提醒 (2026-12-28 品聘借鉴第 3 项)
//
// 用途: /notifications 通知中心内、ReminderCenter (7 类自动业务提醒) 下方的手动提醒区块。
//   - 服务端组件: 首屏按 workspaceId 读 Reminder + workspace 用户, 传给客户端子组件做增删改
//   - 增删改走 /api/reminders* (客户端子组件 ManualRemindersClient)
//   - 类别见 src/lib/reminder-categories.ts (品聘式任务类别)
//
// 可见范围口径 (与服务端 API / 客户端筛选一致):
//   我的提醒   = 指派给我 (assigneeId=我) 或 我创建给自己 (ownerId=我 且 assigneeId 为空)
//   别人的提醒 = 我创建并指派给别人的 (ownerId=我 且 assigneeId 非空且不是自己)
//   所有提醒   = admin/boss 可看 workspace 全部; 非管理员只看自己相关 (ownerId=我 或 assigneeId=我)
//   操作权限   = admin 可全权; 其余仅创建者 / 被指派人可改删
//
// 设计: 设计系统 v2 —— 具体界面在 ManualRemindersClient 内 (Card + CardHeader + CardBody 等)

import { prisma } from "@/lib/prisma";
import { ManualRemindersClient, type ReminderRow, type UserOption } from "./ManualRemindersClient";

/** 管理员 / 老板可看 workspace 全部提醒 */
const MANAGER_ROLES = new Set(["admin", "boss"]);

function toIso(v: unknown): string | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export async function ManualReminders({
  workspaceId,
  currentUserId,
  role,
}: {
  workspaceId: string;
  currentUserId: string;
  role?: string;
}) {
  const isManager = MANAGER_ROLES.has(role || "");

  // 所有提醒 (= 当前用户可见全集): admin/boss 看 workspace 全部, 其他人只看自己相关
  const where: Record<string, any> = isManager
    ? { workspaceId }
    : { workspaceId, OR: [{ ownerId: currentUserId }, { assigneeId: currentUserId }] };

  let rawReminders: any[] = [];
  let users: any[] = [];
  try {
    [rawReminders, users] = await Promise.all([
      (prisma as any).reminder.findMany({
        where,
        orderBy: [{ remindAt: "asc" }],
        take: 200,
      }),
      (prisma as any).user.findMany({
        where: { workspaceId },
        select: { id: true, name: true, role: true },
        orderBy: { name: "asc" },
      }),
    ]);
  } catch {
    // 表尚未初始化 / 查询失败时降级为空列表, 不影响通知中心其它区块
    rawReminders = [];
    users = [];
  }

  const nameById = new Map<string, string>(
    users.map((u: any) => [u.id, u.name] as [string, string]),
  );

  const reminders: ReminderRow[] = rawReminders.map((r: any) => ({
    id: r.id,
    title: r.title,
    category: r.category || "other",
    note: r.note ?? null,
    remindAt: toIso(r.remindAt) || "",
    targetType: r.targetType ?? null,
    targetId: r.targetId ?? null,
    targetName: r.targetName ?? null,
    ownerId: r.ownerId,
    ownerName: nameById.get(r.ownerId) || r.ownerId,
    assigneeId: r.assigneeId ?? null,
    assigneeName: r.assigneeId ? nameById.get(r.assigneeId) || r.assigneeId : null,
    completedAt: toIso(r.completedAt),
    completedById: r.completedById ?? null,
  }));

  const userOptions: UserOption[] = users.map((u: any) => ({
    id: u.id,
    name: u.name,
    role: u.role ?? null,
  }));

  return (
    <ManualRemindersClient
      initialReminders={reminders}
      users={userOptions}
      currentUserId={currentUserId}
      isManager={isManager}
      isAdmin={role === "admin"}
    />
  );
}
