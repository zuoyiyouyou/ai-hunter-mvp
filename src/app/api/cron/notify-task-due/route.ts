// AI Hunter · P2 通知触发点 · 任务截止提醒 (2026-09-02 M5 P4 #1 P2)
// POST /api/cron/notify-task-due
// 鉴权: X-Cron-Secret header (跟其他 cron 端点一致)
// 行为:
//   1. 扫描 dueDate ≤ 24h + status ∈ {NEEDS-ACTION, IN-PROCESS} + completedAt=null
//   2. 对每个 task 调 sendFeishuCard 推送给 owner (有飞书 openId 的)
//   3. 写 FeishuNotification 日志 (成功/失败/跳过)
// 用途: 业务层第一波 P2 通知触发点 · 维护者 22:34 拍板
// 频率: 每日 9:00 + 17:00 跑 (systemd timer 或 launchd plist)

import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { sendFeishuCard, buildTaskDueCard } from "@/lib/feishu";
import { withCronAuth } from "@/lib/with-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";


export const POST = withCronAuth(async (req: NextRequest) => {
  const now = new Date();
  const in24h = new Date(now.getTime() + 24 * 60 * 60 * 1000);

  try {
    // 1. 扫描截止 ≤ 24h 且未完成的任务
    const dueTasks = await prisma.task.findMany({
      where: {
        workspaceId: (await resolveDefaultWorkspaceId()),
        status: { in: ["NEEDS-ACTION", "IN-PROCESS"] },
        completedAt: null,
        dueDate: { lte: in24h, not: null },
      },
      include: {
        candidate: { select: { id: true, name: true } },
      },
      orderBy: { dueDate: "asc" },
      take: 50,  // 单次最多 50 条, 避免飞书限流
    });

    // 2. 批量查 owner (Task schema 没 owner relation, 走 userId 外键单独查)
    const ownerIds = Array.from(new Set(dueTasks.map((t) => t.ownerId)));
    // 2026-09-11 交接优化: 显式行类型 (修复 owner?.openId 报 Property does not exist on {})
    const owners: Array<{ id: string; name: string; openId: string | null; feishuUserId: string | null }> =
      await prisma.user.findMany({
        where: { id: { in: ownerIds } },
        select: { id: true, name: true, openId: true, feishuUserId: true },
      });
    const ownerMap = new Map(owners.map((u) => [u.id, u]));

    const summary = {
      scanned: dueTasks.length,
      sent: 0,
      failed: 0,
      skipped: 0,  // 没飞书 openId 跳过
    };
    const errors: { taskId: string; reason: string }[] = [];

    // 2026-12-08 (第三批 · 性能): 通知日志改为【收集后一次 createMany】
    //   原实现每个 task 一次 feishuNotification.create, 全部串行 ⇒ 50 个 task = 50 次
    //   SQLite 写事务 (SQLite 写锁是本项目最大的串行化来源)。
    //   改成先 push 到数组, 循环结束后一次 createMany ⇒ 50 次写事务 → 1 次。
    //   批量失败时降级为逐条 create (保原语义: 单条写失败不影响其它)。
    const notificationRows: any[] = [];

    // 3. 对每个 task 推飞书 + 写日志
    for (const t of dueTasks) {
      const owner = ownerMap.get(t.ownerId);
      // 收件人: owner.openId 或 owner.feishuUserId (openId 是 v0.7.57 新字段, 优先)
      const receiveId = owner?.openId || owner?.feishuUserId;
      if (!receiveId) {
        summary.skipped++;
        // 写日志: skipped
        notificationRows.push({
          workspaceId: (await resolveDefaultWorkspaceId()),
          userId: t.ownerId,
          type: "task_due",
          payload: JSON.stringify({ taskId: t.id, title: t.title, dueDate: t.dueDate, reason: "no_feishu_openId" }),
          status: "skipped",
          errorMsg: "owner 无飞书 openId, 跳过推送",
        });
        continue;
      }

      // 2026-09-11 交接优化: hoursLeft 提取变量 (原 card.hoursLeft 读卡片对象上不存在的字段, payload 恒丢该键)
      const hoursLeft = t.dueDate
        ? Math.max(0, Math.round((new Date(t.dueDate).getTime() - now.getTime()) / (60 * 60 * 1000)))
        : null;
      const card = buildTaskDueCard({
        taskId: t.id,
        title: t.title,
        dueDate: t.dueDate ? new Date(t.dueDate).toISOString() : null,
        priority: t.priority,
        status: t.status,
        candidateName: t.candidate?.name ?? null,
        hoursLeft,
      });

      const result = await sendFeishuCard(card, receiveId);
      if (result.ok) {
        summary.sent++;
        notificationRows.push({
          workspaceId: (await resolveDefaultWorkspaceId()),
          userId: t.ownerId,
          type: "task_due",
          payload: JSON.stringify({ taskId: t.id, title: t.title, dueDate: t.dueDate, hoursLeft }),
          status: "sent",
          feishuMsgId: result.messageId,
          sentAt: new Date(),
        });
      } else {
        summary.failed++;
        errors.push({ taskId: t.id, reason: result.error || "sendFeishuCard 返回失败" });
        notificationRows.push({
          workspaceId: (await resolveDefaultWorkspaceId()),
          userId: t.ownerId,
          type: "task_due",
          payload: JSON.stringify({ taskId: t.id, title: t.title }),
          status: "failed",
          errorMsg: result.error,
        });
      }
    }

    // 5. 批量写通知日志 (一次写事务)
    if (notificationRows.length > 0) {
      try {
        await prisma.feishuNotification.createMany({ data: notificationRows });
      } catch (e: any) {
        console.warn("[notify-task-due] 批量写日志失败, 降级逐条写:", e?.message?.slice(0, 120));
        for (const row of notificationRows) {
          await prisma.feishuNotification.create({ data: row }).catch((e2) =>
            console.warn("[notify-task-due] 写日志失败:", e2?.message),
          );
        }
      }
    }

    return NextResponse.json({
      ok: true,
      summary,
      errors: errors.length > 0 ? errors : undefined,
      triggeredAt: now.toISOString(),
    });
  } catch (e: any) {
    console.error("[cron/notify-task-due] 失败:", e);
    return NextResponse.json(
      { ok: false, error: "internal_error", message: e?.message?.slice(0, 200) },
      { status: 500 }
    );
  }
});
