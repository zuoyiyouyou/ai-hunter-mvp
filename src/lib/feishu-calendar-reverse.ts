// AI Hunter · 飞书日历事件反向同步 (v0.8.18 新增, D1.3 飞书反向通道 #3)
//
// 数据流:
//   HR 在飞书日历改/删/建事件 → 飞书后台 → POST /api/feishu/webhook
//     → webhook 路由秒回 { code: 0 }
//     → setImmediate 异步调 handleFeishuCalendarChange()
//     → 按 calendarEventId 查 Communication (ai-hunter 这边同步过的记录)
//     → update Communication.calendarSyncStatus:
//       - create: 新事件, 在 ai-hunter 这边没有 (忽略, 因为 ai-hunter 是源头)
//       - update: 改, status="synced" + 更新 start/end/summary (可选, 简化先只改 status)
//       - delete: 删, status="deleted" + 清空 calendarEventId (ai-hunter 端清理, 飞书日历源没了)
//
// 设计 (维护者 2026-07-30 拍板):
//   1. **秒回** (飞书 3 秒超时), 走 setImmediate 异步
//   2. **只更新 status, 不重查飞书日历拿最新内容** (性能优先, 简单)
//      后续 v0.8.19+ 可加拉新 summary/start/end 字段
//   3. **失败兜底**: 写 log, 不推卡片 (日历事件反向是后台同步, 不打扰 HR)
//   4. **app_id 验证** 不做 (calendar 事件是飞书日历 app, 跟 AI Hunter app 不同)

import { prisma } from "./prisma";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";

// ============== 类型 ==============

export interface FeishuCalendarChangeInput {
  /** 变更类型: create / update / delete */
  changeType: "create" | "update" | "delete";
  /** 飞书日历事件 ID (跟 Communication.calendarEventId 匹配) */
  calendarEventId: string;
  /** 飞书 calendar_id */
  calendarId?: string;
  /** 触发者 (HR) */
  operatorOpenId?: string;
  /** 飞书事件类型 (debug 用) */
  eventType: string;
}

export interface CalendarChangeResult {
  ok: boolean;
  changeType: string;
  /** 受影响的 Communication 数量 */
  affectedCount: number;
  error?: string;
}

// ============== 主入口 ==============

export async function handleFeishuCalendarChange(
  input: FeishuCalendarChangeInput
): Promise<CalendarChangeResult> {
  const { changeType, calendarEventId } = input;
  const startedAt = Date.now();

  try {
    if (!calendarEventId) {
      return { ok: false, changeType, affectedCount: 0, error: "missing_calendar_event_id" };
    }

    // 1) 反查: 找 ai-hunter 端所有有 calendarEventId = 当前 ID 的 Communication
    const comms = await prisma.communication.findMany({
      where: { calendarEventId },
      select: { id: true, candidateId: true, calendarSyncStatus: true },
    });

    if (comms.length === 0) {
      console.log(`[feishu-calendar-reverse] changeType=${changeType} eventId=${calendarEventId} — ai-hunter 这边没记录, 忽略 (e.g. 飞书日历上独立的非 ai-hunter 事件)`);
      return { ok: true, changeType, affectedCount: 0 };
    }

    // 2) 按 changeType 分发
    let affectedCount = 0;
    if (changeType === "create") {
      // 罕见场景: ai-hunter 这边没创建过, 但飞书日历上出现了事件
      //   (e.g. HR 手动建, 或 lark-cli 失败后手动建)
      //   兜底: 标记 status="synced" (HR 手动建的, 默认已同步)
      const result = await prisma.communication.updateMany({
        where: { calendarEventId, calendarSyncStatus: { not: "synced" } },
        data: {
          calendarSyncStatus: "synced",
          calendarSyncedAt: new Date(),
        },
      });
      affectedCount = result.count;
    } else if (changeType === "update") {
      // 飞书日历事件被改, 标记 synced + 更新 synced_at
      //   (v0.8.19+ 可加拉新 summary/start/end 字段, 简化只更新状态)
      const result = await prisma.communication.updateMany({
        where: { calendarEventId },
        data: {
          calendarSyncStatus: "synced",
          calendarSyncedAt: new Date(),
        },
      });
      affectedCount = result.count;
    } else if (changeType === "delete") {
      // 飞书日历事件被删, 标记 deleted + 清空 calendarEventId (ai-hunter 端清理)
      //   后续 D1.3 可选: 写 AuditLog 记录删除 (维护者需求调研)
      const result = await prisma.communication.updateMany({
        where: { calendarEventId },
        data: {
          calendarSyncStatus: "deleted",
          calendarEventId: null, // 清空, 避免 ghost 引用
          calendarSyncedAt: new Date(),
        },
      });
      affectedCount = result.count;

      // 写 AuditLog (跟之前 v0.8.14 Communication 迁移一致风格)
      if (affectedCount > 0) {
        try {
          await prisma.auditLog.create({
            data: {
              workspaceId: await resolveDefaultWorkspaceId(), // 2026-12-08: 不再写死 (生产真实 id 是 ws-demo-001)
              userId: "u-1", // 系统操作, 标 u-1 (维护者)
              action: "calendar_event_deleted_reverse",
              resource: "communication",
              resourceId: comms[0]?.id || "unknown",
              metadata: JSON.stringify({
                feishuEventId: calendarEventId,
                calendarId: input.calendarId,
                affectedCommunications: comms.map((c) => c.id),
                operatorOpenId: input.operatorOpenId,
                at: new Date().toISOString(),
              }),
            },
          });
        } catch (e: any) {
          console.warn(`[feishu-calendar-reverse] 写 AuditLog 失败:`, e?.message);
        }
      }
    } else {
      return { ok: false, changeType, affectedCount: 0, error: `unknown_change_type: ${changeType}` };
    }

    console.log(`[feishu-calendar-reverse] changeType=${changeType} eventId=${calendarEventId} affected=${affectedCount} ${Date.now() - startedAt}ms`);
    return { ok: true, changeType, affectedCount };
  } catch (e: any) {
    console.error(`[feishu-calendar-reverse] 全局异常:`, e);
    return { ok: false, changeType: input.changeType, affectedCount: 0, error: e?.message || "unknown_error" };
  }
}
