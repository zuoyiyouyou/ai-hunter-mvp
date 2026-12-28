// AI Hunter · 工具 #8 + #9 集成层 (v0.8.13 飞书日历同步)
// 规格: 7-ai-tools-spec/9-feishu-calendar-sync.md (v1.0)
//
// 设计: D1 #8 入职跟进 (D-Day markOnboardingComplete + D+30/60/90 sendCheckinNotifications)
//       推飞书卡片时, **同时**尝试把入职 check-in 同步到飞书日历。
//   - 双通道: 飞书卡片(软提醒) + 飞书日历(系统级硬提醒)
//   - **缺 scope 时不阻塞主流程**: 卡片继续推,日历函数返 scope_missing → 调用方记录到 Communication
//   - eventId 存 Communication.calendarEventId (v0.8.12 加的 3 字段)
//
// 数据流:
//   markOnboardingComplete / sendCheckinNotifications →
//     1. 推飞书卡片 (顾问 + 项目负责人)  ← 核心,不能失败
//     2. 调 syncPostHireCheckinToCalendar  ← 增强,缺 scope 不阻塞
//        - 成功: 写回 Communication.calendarEventId + syncedAt + status="synced"
//        - 失败: 写 Communication.calendarSyncStatus="failed" + error
//
// 入参 communicationId 是 Communication.id (type="onboarding" 或 "checkin")

import { prisma } from "./prisma.ts";
import {
  createCalendarEvent,
  type CalendarResult,
  type ScopeMissingResult,
} from "./feishu-calendar.ts";

// ============== 类型 ==============

export type CheckinKind = "onboarding_d0" | "checkin_d30" | "checkin_d60" | "checkin_d90";

export interface SyncPostHireCheckinInput {
  candidateId: string;
  candidateName: string;
  projectTitle: string | null;
  /** Communication.id, 用于写回 calendarEventId 等字段 */
  communicationId: string;
  /** 入职 / check-in 类型 */
  kind: CheckinKind;
  /** D-Day 入职日期 (ISO) 或 D+30/60/90 实际回访时间 (ISO) */
  eventDate: string;
  /** 顾问 open_id (候选人 owner.feishuUserId) */
  advisorFeishuId: string | null;
  /** 项目负责人 open_id */
  projectOwnerFeishuId: string | null;
  /** 回访 riskLevel: "low" | "medium" | "high" | "critical" */
  riskLevel?: string;
  /** 回访简短内容 (e.g. "试用期适应良好, 客户侧反馈积极") */
  summary?: string;
}

export interface SyncPostHireCheckinResult {
  ok: boolean;
  communicationId: string;
  /** 飞书日历事件 ID(成功时有) */
  eventId?: string;
  /** 飞书日历事件 URL */
  eventUrl?: string;
  /** 同步状态 */
  status: "synced" | "skipped" | "failed";
  error?: string;
  errorMessage?: string;
  scopeMissing?: ScopeMissingResult;
  syncedAt?: string;
}

// ============== 核心: syncPostHireCheckinToCalendar ==============

/**
 * 同步入职 check-in 到飞书日历
 *   - 缺 scope → 返 { ok: false, status: "skipped", error: "calendar_scope_missing", scopeMissing: {...} }
 *   - 成功 → 返 { ok: true, status: "synced", eventId, eventUrl }
 *   - 失败 → 返 { ok: false, status: "failed", error: "..." }
 *
 * @param input 入参 (candidate / project / 日期 / attendees)
 * @param opts.force 强制创建 (默认 false, 已同步则跳过)
 */
export async function syncPostHireCheckinToCalendar(
  input: SyncPostHireCheckinInput,
  opts: { force?: boolean } = {}
): Promise<SyncPostHireCheckinResult> {
  const force = Boolean(opts.force);

  // 1) 校验入参
  if (!input || typeof input !== "object") {
    return { ok: false, communicationId: "", status: "failed", error: "invalid_input" };
  }
  if (!input.communicationId) {
    return { ok: false, communicationId: "", status: "failed", error: "communicationId 必填" };
  }
  if (!input.eventDate) {
    return { ok: false, communicationId: input.communicationId, status: "failed", error: "eventDate 必填 (ISO 8601)" };
  }
  if (!input.kind) {
    return { ok: false, communicationId: input.communicationId, status: "failed", error: "kind 必填" };
  }

  // 2) 查 Communication, 检查是否已同步
  const comm = await prisma.communication.findUnique({
    where: { id: input.communicationId },
    select: { id: true, calendarEventId: true, calendarSyncStatus: true },
  });
  if (!comm) {
    return { ok: false, communicationId: input.communicationId, status: "failed", error: "communication_not_found" };
  }
  if (!force && comm.calendarEventId && comm.calendarSyncStatus === "synced") {
    return {
      ok: true,
      communicationId: input.communicationId,
      eventId: comm.calendarEventId,
      status: "synced",
      syncedAt: new Date().toISOString(),
    };
  }

  // 3) 构造 attendees + start/end
  const eventStart = new Date(input.eventDate);
  const eventEnd = new Date(eventStart.getTime() + 60 * 60 * 1000); // 默认 1 小时
  const attendees: string[] = [];
  if (input.advisorFeishuId) attendees.push(input.advisorFeishuId);
  if (input.projectOwnerFeishuId) attendees.push(input.projectOwnerFeishuId);

  // 4) 构造 summary + description
  const kindLabel: Record<CheckinKind, string> = {
    onboarding_d0: "入职",
    checkin_d30: "30 天回访",
    checkin_d60: "60 天回访",
    checkin_d90: "90 天回访",
  };
  const label = kindLabel[input.kind] || "入职跟进";
  const summary = `📅 ${label} · ${input.candidateName} · ${input.projectTitle || "未指定项目"}`;
  const descLines = [
    `候选人: ${input.candidateName}`,
    input.projectTitle ? `项目: ${input.projectTitle}` : null,
    `类型: ${label}`,
    input.riskLevel ? `风险等级: ${input.riskLevel}` : null,
    input.summary ? `\n回访内容: ${input.summary}` : null,
    `\n⏰ 本次回访建议:`,
    `1. 问候选人工作适应情况`,
    `2. 试用期目标 / KPI 进展`,
    `3. 收集 1-2 个客户侧反馈`,
  ].filter(Boolean).join("\n");
  const description = descLines;

  // 5) 调 createCalendarEvent
  let calResult: CalendarResult<{ eventId: string; eventUrl?: string }>;
  try {
    calResult = await createCalendarEvent({
      summary,
      description,
      startTime: eventStart.toISOString(),
      endTime: eventEnd.toISOString(),
      attendees: attendees.length > 0 ? attendees : undefined,
    });
  } catch (e: any) {
    // 异常路径: 走单独的失败分支, 不强转 CalendarResult
    await prisma.communication.update({
      where: { id: input.communicationId },
      data: {
        calendarSyncStatus: "failed",
        calendarSyncedAt: new Date(),
      },
    });
    return {
      ok: false,
      communicationId: input.communicationId,
      status: "failed",
      error: "calendar_create_exception",
      errorMessage: e?.message || String(e),
    };
  }

  // 6) scope 缺失
  if (!calResult.ok && (calResult as ScopeMissingResult).error === "calendar_scope_missing") {
    const sm = calResult as ScopeMissingResult;
    await prisma.communication.update({
      where: { id: input.communicationId },
      data: {
        calendarSyncStatus: "scope_missing",
        calendarSyncedAt: new Date(),
      },
    });
    return {
      ok: false,
      communicationId: input.communicationId,
      status: "skipped",
      error: "calendar_scope_missing",
      errorMessage: sm.message,
      scopeMissing: sm,
    };
  }

  if (!calResult.ok || !calResult.data?.eventId) {
    const errMsg = (calResult as any).message || (calResult as any).error || "calendar_create_failed";
    await prisma.communication.update({
      where: { id: input.communicationId },
      data: {
        calendarSyncStatus: "failed",
        calendarSyncedAt: new Date(),
      },
    });
    return {
      ok: false,
      communicationId: input.communicationId,
      status: "failed",
      error: (calResult as any).error || "calendar_create_failed",
      errorMessage: errMsg,
    };
  }

  // 7) 成功: 写回 eventId
  const eventId = calResult.data.eventId;
  await prisma.communication.update({
    where: { id: input.communicationId },
    data: {
      calendarEventId: eventId,
      calendarSyncedAt: new Date(),
      calendarSyncStatus: "synced",
    },
  });

  return {
    ok: true,
    communicationId: input.communicationId,
    eventId,
    eventUrl: calResult.data.eventUrl,
    status: "synced",
    syncedAt: new Date().toISOString(),
  };
}
