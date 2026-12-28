// AI Hunter · 工具 #9 + #7 集成层
// 规格: 7-ai-tools-spec/9-feishu-calendar-sync.md (v1.0)
//
// 设计: D1 #7 智能面试推送飞书卡片时,**同时**尝试把面试同步到飞书日历。
//   - 双通道: 飞书卡片(软提醒) + 飞书日历(系统级硬提醒)
//   - **缺 scope 时不阻塞主流程**: 卡片继续推,日历函数返 scope_missing → 调用方记录到 transcript
//   - eventId 存 Communication.transcript (借字段,不增 prisma schema)
//
// 数据流:
//   sendInterviewReminder (D1 #7) →
//     1. 推飞书卡片 (顾问 + 项目负责人)  ← 核心,不能失败
//     2. 调 syncInterviewToCalendar     ← 增强,缺 scope 不阻塞
//        - 成功: 写回 transcript.calendarEventId + syncedAt
//        - 失败: 写 transcript.calendarSyncStatus="failed" + error
//
// 入参 interviewId 是 Communication.id (type="interview")
// 通过 loadInterviewForCard 拉取候选人/项目/顾问上下文。

import { prisma } from "./prisma.ts";
import {
  createCalendarEvent,
  updateCalendarEvent,
  deleteCalendarEvent,
  checkCalendarScopes,
  type CalendarResult,
  type CreateCalendarEventResult,
  type ScopeMissingResult,
} from "./feishu-calendar.ts";
import { loadInterviewForCard, type InterviewForCard } from "./interview-scheduler.ts";

// ============== 类型 ==============

/** 同步结果(给 caller,含 ok 状态 + 错误码) */
export interface SyncInterviewToCalendarResult {
  ok: boolean;
  interviewId: string;
  /** 飞书日历事件 ID(成功时有) */
  eventId?: string;
  /** 飞书日历事件 URL(成功时有) */
  eventUrl?: string;
  /** 同步状态 */
  status: "synced" | "skipped" | "failed";
  /** 错误码 (scope_missing / eventId_missing / ...) */
  error?: string;
  /** 错误描述 */
  errorMessage?: string;
  /** 缺 scope 时的操作指引 */
  scopeMissing?: ScopeMissingResult;
  /** 同步时间 ISO */
  syncedAt?: string;
  /** 是否已发送过(二次推送不再创建) */
  alreadySynced?: boolean;
}

/** 同步状态(更新 Communication.transcript) */
interface CalendarSyncState {
  eventId: string | null;
  syncedAt: string | null;
  status: "pending" | "synced" | "failed";
  error: string | null;
  lastAttemptAt: string | null;
}

// ============== 核心: syncInterviewToCalendar ==============

/**
 * 同步面试到飞书日历
 *   - 缺 scope → 返 { ok: false, status: "skipped", error: "calendar_scope_missing", scopeMissing: {...} }
 *   - 成功 → 返 { ok: true, status: "synced", eventId, eventUrl }
 *   - 失败 → 返 { ok: false, status: "failed", error: "..." }
 *
 * @param interviewId  Communication.id (type="interview")
 * @param opts.force   强制创建(默认 false,已同步则跳过)
 */
export async function syncInterviewToCalendar(
  interviewId: string,
  opts: { force?: boolean } = {}
): Promise<SyncInterviewToCalendarResult> {
  const force = Boolean(opts.force);
  // 1) 加载面试上下文
  const interview = await loadInterviewForCard(interviewId);
  if (!interview) {
    return {
      ok: false,
      interviewId,
      status: "failed",
      error: "interview_not_found",
      errorMessage: `面试不存在: ${interviewId}`,
    };
  }

  // 2) 查 transcript 现有状态 (避免重复创建)
  const comm = await prisma.communication.findUnique({
    where: { id: interviewId },
    select: { transcript: true },
  });
  let existing: CalendarSyncState | null = null;
  if (comm?.transcript) {
    try {
      const t = JSON.parse(comm.transcript);
      if (t.calendarSync && typeof t.calendarSync === "object") {
        existing = t.calendarSync as CalendarSyncState;
      }
    } catch {
      // transcript 损坏 → 忽略
    }
  }
  if (existing?.eventId && existing.status === "synced" && !force) {
    return {
      ok: true,
      interviewId,
      eventId: existing.eventId,
      status: "synced",
      syncedAt: existing.syncedAt || undefined,
      alreadySynced: true,
    };
  }

  // 3) 调 scope 检查(快速失败)
  const scopeCheck = await checkCalendarScopes();
  if (!scopeCheck.ok || (scopeCheck.ok && !scopeCheck.hasAllScopes)) {
    const result: SyncInterviewToCalendarResult = {
      ok: false,
      interviewId,
      status: "skipped",
      error: "calendar_scope_missing",
      errorMessage: "飞书 App 暂未加 calendar scope,跳过日历同步",
    };
    if (!scopeCheck.ok) {
      result.scopeMissing = scopeCheck;
    }
    // 写回 transcript (status=failed, error=calendar_scope_missing)
    await writeSyncState(interviewId, {
      eventId: existing?.eventId || null,
      syncedAt: existing?.syncedAt || null,
      status: "failed",
      error: "calendar_scope_missing",
      lastAttemptAt: new Date().toISOString(),
    });
    return result;
  }

  // 4) scope 齐: 创建日历事件
  const createResult = await createCalendarEvent(
    buildCreateInput(interview)
  );
  if (!createResult.ok) {
    const errorCode = createResult.error || "create_failed";
    const result: SyncInterviewToCalendarResult = {
      ok: false,
      interviewId,
      status: "failed",
      error: errorCode,
      errorMessage: (createResult as any).message || "createCalendarEvent failed",
    };
    if (errorCode === "calendar_scope_missing") {
      result.scopeMissing = createResult as ScopeMissingResult;
    }
    await writeSyncState(interviewId, {
      eventId: existing?.eventId || null,
      syncedAt: existing?.syncedAt || null,
      status: "failed",
      error: errorCode,
      lastAttemptAt: new Date().toISOString(),
    });
    return result;
  }

  // 5) 成功: 写回 transcript
  // 此时 createResult 已被 narrowing 到 CalendarOkResult<CreateCalendarEventResult>
  const event = createResult.data;
  const syncedAt = new Date().toISOString();
  await writeSyncState(interviewId, {
    eventId: event.eventId,
    syncedAt,
    status: "synced",
    error: null,
    lastAttemptAt: syncedAt,
  });

  return {
    ok: true,
    interviewId,
    eventId: event.eventId,
    eventUrl: event.url,
    status: "synced",
    syncedAt,
  };
}

// ============== 更新: updateInterviewCalendarEvent ==============

/**
 * 更新已同步的面试日历事件
 * 缺 scope 时返 ScopeMissingResult,不抛
 */
export async function updateInterviewCalendarEvent(
  interviewId: string,
  updates: { scheduledAt?: string; durationMinutes?: number; meetingUrl?: string; summary?: string }
): Promise<SyncInterviewToCalendarResult> {
  const comm = await prisma.communication.findUnique({
    where: { id: interviewId },
    select: { transcript: true, occurredAt: true, durationSec: true, subject: true },
  });
  if (!comm) {
    return {
      ok: false,
      interviewId,
      status: "failed",
      error: "interview_not_found",
    };
  }
  let eventId: string | null = null;
  try {
    const t = comm.transcript ? JSON.parse(comm.transcript) : {};
    eventId = t?.calendarSync?.eventId || null;
  } catch {
    // ignore
  }
  if (!eventId) {
    return {
      ok: false,
      interviewId,
      status: "skipped",
      error: "no_calendar_event",
      errorMessage: "该面试尚未同步到日历,无法更新",
    };
  }

  const updatePayload: Parameters<typeof updateCalendarEvent>[1] = {};
  if (updates.scheduledAt) {
    const startIso = updates.scheduledAt;
    const durationMin = updates.durationMinutes || Math.round((comm.durationSec || 3600) / 60);
    const endIso = new Date(new Date(startIso).getTime() + durationMin * 60 * 1000).toISOString();
    updatePayload.startTime = startIso;
    updatePayload.endTime = endIso;
  }
  if (updates.summary) {
    updatePayload.summary = updates.summary;
  }

  const result = await updateCalendarEvent(eventId, updatePayload);
  if (!result.ok) {
    return {
      ok: false,
      interviewId,
      status: "failed",
      error: result.error,
      errorMessage: (result as any).message,
    };
  }
  return {
    ok: true,
    interviewId,
    eventId,
    status: "synced",
    syncedAt: new Date().toISOString(),
  };
}

// ============== 删除: deleteInterviewCalendarEvent ==============

/**
 * 删除已同步的面试日历事件
 * 缺 scope 时返 ScopeMissingResult,不抛
 */
export async function deleteInterviewCalendarEvent(
  interviewId: string
): Promise<SyncInterviewToCalendarResult> {
  const comm = await prisma.communication.findUnique({
    where: { id: interviewId },
    select: { transcript: true },
  });
  if (!comm) {
    return {
      ok: false,
      interviewId,
      status: "failed",
      error: "interview_not_found",
    };
  }
  let eventId: string | null = null;
  try {
    const t = comm.transcript ? JSON.parse(comm.transcript) : {};
    eventId = t?.calendarSync?.eventId || null;
  } catch {}
  if (!eventId) {
    return {
      ok: false,
      interviewId,
      status: "skipped",
      error: "no_calendar_event",
      errorMessage: "该面试尚未同步到日历,无需删除",
    };
  }

  const result = await deleteCalendarEvent(eventId);
  if (!result.ok) {
    return {
      ok: false,
      interviewId,
      status: "failed",
      error: result.error,
      errorMessage: (result as any).message,
    };
  }
  // 清 transcript.calendarSync
  await prisma.communication.update({
    where: { id: interviewId },
    data: {
      transcript: await clearSyncStateInTranscript(comm.transcript),
    },
  });
  return {
    ok: true,
    interviewId,
    status: "synced",
    syncedAt: new Date().toISOString(),
  };
}

// ============== 内部工具 ==============

/** 构造创建事件入参 */
function buildCreateInput(interview: InterviewForCard) {
  const startMs = new Date(interview.scheduledAt).getTime();
  const endMs = startMs + interview.durationMinutes * 60 * 1000;
  const startIso = new Date(startMs).toISOString();
  const endIso = new Date(endMs).toISOString();
  const summary = `面试 · ${interview.candidateName} · ${interview.subject}`.slice(0, 200);
  const descriptionParts: string[] = [];
  descriptionParts.push(`**${interview.candidateName}** · ${interview.subject}`);
  descriptionParts.push(
    `⏰ ${formatForDescription(startIso)} - ${formatTimeOnly(endIso)} (${interview.durationMinutes} 分钟)`
  );
  descriptionParts.push(`📍 ${labelType(interview)}`);
  if (interview.projectTitle) {
    descriptionParts.push(`**项目** · ${interview.projectTitle}`);
  }
  if (interview.advisorName) {
    descriptionParts.push(`**顾问** · ${interview.advisorName}`);
  }
  if (interview.meetingUrl) {
    descriptionParts.push(`**会议链接** · ${interview.meetingUrl}`);
  }
  if (interview.attendees && interview.attendees.length > 0) {
    const interviewerNames = interview.attendees
      .filter((a) => a.role === "interviewer")
      .map((a) => a.name + (a.company ? ` (${a.company})` : ""))
      .join("、");
    if (interviewerNames) {
      descriptionParts.push(`**面试官** · ${interviewerNames}`);
    }
  }
  if (interview.notes) {
    descriptionParts.push(`**备注** · ${interview.notes}`);
  }
  descriptionParts.push("");
  descriptionParts.push(`_AI Hunter · 智能面试安排 · v1.0_`);

  const attendees: string[] = [];
  if (interview.advisorFeishuId) attendees.push(interview.advisorFeishuId);
  if (interview.projectOwnerFeishuId) attendees.push(interview.projectOwnerFeishuId);
  // v0.7.3: 加维护者飞书视角 (发件人自己), bot 发的邀请自动接受, 事件进维护者自己日历
  if (process.env.FEISHU_AI_HUNTER_USER_OPEN_ID) {
    const selfId = process.env.FEISHU_AI_HUNTER_USER_OPEN_ID;
    if (!attendees.includes(selfId)) attendees.push(selfId);
  }
  // 面试官(如有 feishuUserId;本模块 loadInterviewForCard 不存,留扩展点)
  // if (interview.attendees...) ...

  return {
    summary,
    description: descriptionParts.join("\n"),
    startTime: startIso,
    endTime: endIso,
    location: interview.meetingUrl || undefined,
    attendees: attendees.length > 0 ? attendees : undefined,
    calendarId: "primary",
    timezone: "Asia/Shanghai",
    reminders: [1440, 120], // 24h + 2h
    freeBusyStatus: "busy" as const,
  };
}

function labelType(i: InterviewForCard): string {
  if (i.interviewType === "video") return "视频面试";
  if (i.interviewType === "phone") return "电话面试";
  return "现场面试";
}

function formatForDescription(iso: string): string {
  const d = new Date(iso);
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const weekday = ["日", "一", "二", "三", "四", "五", "六"][d.getDay()];
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${month}月${day}日 (周${weekday}) ${hh}:${mm}`;
}

function formatTimeOnly(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** 把 calendarSync 状态写回 Communication.transcript */
async function writeSyncState(
  interviewId: string,
  state: CalendarSyncState
): Promise<void> {
  const comm = await prisma.communication.findUnique({
    where: { id: interviewId },
    select: { transcript: true },
  });
  let t: Record<string, unknown> = {};
  if (comm?.transcript) {
    try {
      t = JSON.parse(comm.transcript);
    } catch {
      t = {};
    }
  }
  t.calendarSync = state;
  await prisma.communication.update({
    where: { id: interviewId },
    data: { transcript: JSON.stringify(t) },
  });
}

/** 清 transcript.calendarSync.eventId(删除事件后用) */
async function clearSyncStateInTranscript(currentTranscript: string | null): Promise<string> {
  let t: Record<string, unknown> = {};
  if (currentTranscript) {
    try {
      t = JSON.parse(currentTranscript);
    } catch {
      t = {};
    }
  }
  t.calendarSync = {
    eventId: null,
    syncedAt: null,
    status: "pending",
    error: null,
    lastAttemptAt: new Date().toISOString(),
  };
  return JSON.stringify(t);
}
