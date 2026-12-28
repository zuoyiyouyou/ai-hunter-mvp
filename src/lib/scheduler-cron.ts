// AI Hunter · 工具 #7: 面试提醒定时触发 (P1)
// 规格: 7-ai-tools-spec/7-interview-scheduler.md §"v0 不做 cron 调度"
//
// 设计 (维护者敲定 v0.7 加真 cron / BullMQ, 当前 v0 提供手动触发):
//   1) runInterviewReminders(): 查未来 24h / 2h 时间窗的面试, 调 sendInterviewReminder
//   2) 时间窗: 默认 [24h ± 30min, 2h ± 30min] 避免重复触发
//   3) 防重复: transcript.feishuReminders.history.{24h, 2h}.status == "sent" 跳过
//   4) 跑批: 全部 success 才算 success
//
// 调用入口:
//   - POST /api/interview/reminders/run   (admin only, 手动触发端点)
//   - 未来 v0.7: system cron (cron(0,14 * * *)) 或 BullMQ schedule

import { prisma } from "./prisma.ts";
import { sendInterviewReminder, loadInterviewForCard } from "./interview-scheduler.ts";

// ============== 时间窗配置 ==============

export const REMINDER_ADVANCE_HOURS = [24, 2];
/** 时间窗容差 (分钟): 避免 30 分钟跑一次 cron 时重复触发 */
export const REMINDER_WINDOW_TOLERANCE_MIN = 30;

// ============== 核心: runInterviewReminders ==============

export interface RunRemindersResult {
  scanned: number;
  sent24h: number;
  sent2h: number;
  skipped: number;
  failed: number;
  details: Array<{
    interviewId: string;
    remindType: "24h_reminder" | "2h_reminder";
    action: "sent" | "skipped" | "failed";
    reason?: string;
  }>;
}

export interface RunRemindersOptions {
  /** 跑批起始时间 (默认 new Date()), 用于测试可注入 */
  nowMs?: number;
  /** 强制重发 (跳过 status == "sent" 检查, 测试/手动触发用) */
  force?: boolean;
}

/**
 * 查未来 24h / 2h 的面试, 对每个时间窗调 sendInterviewReminder
 *
 * 算法:
 *   - 找所有 type="interview" 且 occurredAt >= now - 1h 的记录 (即还没过期太久)
 *   - 对每场面试, 计算 now→scheduledAt 的小时数 h
 *   - h ∈ [23.5, 24.5] → 24h 提醒
 *   - h ∈ [1.5, 2.5]   → 2h 提醒
 *   - transcript.feishuReminders.history.{24h|2h}.status == "sent" → 跳过 (除非 force)
 */
export async function runInterviewReminders(
  opts: RunRemindersOptions = {}
): Promise<RunRemindersResult> {
  const nowMs = opts.nowMs ?? Date.now();
  const force = Boolean(opts.force);

  // 1) 查所有未过期太久的面试 (occurredAt > now - 1h 包含已过期的便于 2h 兜底)
  const windowStart = new Date(nowMs - 1 * 60 * 60 * 1000);
  // 上界: 24h + 容差
  const windowEnd24h = new Date(nowMs + (REMINDER_ADVANCE_HOURS[0] + 1) * 60 * 60 * 1000);
  const interviews = await prisma.communication.findMany({
    where: {
      type: "interview",
      occurredAt: { gte: windowStart, lte: windowEnd24h },
    },
    orderBy: { occurredAt: "asc" },
  });

  const result: RunRemindersResult = {
    scanned: interviews.length,
    sent24h: 0,
    sent2h: 0,
    skipped: 0,
    failed: 0,
    details: [],
  };

  for (const interview of interviews) {
    const hoursAhead = (interview.occurredAt.getTime() - nowMs) / (60 * 60 * 1000);

    // 判断落在哪个时间窗
    let remindType: "24h_reminder" | "2h_reminder" | null = null;
    if (hoursAhead >= 24 - 0.5 && hoursAhead <= 24 + 0.5) {
      remindType = "24h_reminder";
    } else if (hoursAhead >= 2 - 0.5 && hoursAhead <= 2 + 0.5) {
      remindType = "2h_reminder";
    }
    if (!remindType) {
      // 不在提醒时间窗 (例如 5h 后, 或已过 1h)
      continue;
    }

    // 查已发状态
    const hourKey = remindType === "24h_reminder" ? "24h" : "2h";
    let alreadySent = false;
    if (interview.transcript && !force) {
      try {
        const t = JSON.parse(interview.transcript);
        const h = t?.feishuReminders?.history?.[hourKey];
        if (h && h.status === "sent") {
          alreadySent = true;
        }
      } catch {
        // transcript 损坏, 当作未发
      }
    }
    if (alreadySent) {
      result.skipped++;
      result.details.push({
        interviewId: interview.id,
        remindType,
        action: "skipped",
        reason: `${hourKey} already sent`,
      });
      continue;
    }

    // 调发送
    try {
      const sendResult = await sendInterviewReminder(interview.id, remindType);
      if (!sendResult) {
        result.failed++;
        result.details.push({
          interviewId: interview.id,
          remindType,
          action: "failed",
          reason: "loadInterviewForCard returned null",
        });
        continue;
      }
      const ok = sendResult.advisorSent.ok || sendResult.projectOwnerSent.ok;
      if (ok) {
        if (remindType === "24h_reminder") result.sent24h++;
        else result.sent2h++;
        result.details.push({
          interviewId: interview.id,
          remindType,
          action: "sent",
        });
      } else {
        result.failed++;
        const err = sendResult.advisorSent.error || sendResult.projectOwnerSent.error;
        result.details.push({
          interviewId: interview.id,
          remindType,
          action: "failed",
          reason: err,
        });
      }
    } catch (e: any) {
      result.failed++;
      result.details.push({
        interviewId: interview.id,
        remindType,
        action: "failed",
        reason: e?.message?.slice(0, 100),
      });
    }
  }

  return result;
}

/**
 * 辅助: 找落在指定时间窗的面试 IDs (供测试用)
 */
export async function findInterviewsInWindow(
  windowStartIso: string,
  windowEndIso: string
): Promise<Array<{ id: string; subject: string; scheduledAt: string }>> {
  const list = await prisma.communication.findMany({
    where: {
      type: "interview",
      occurredAt: {
        gte: new Date(windowStartIso),
        lte: new Date(windowEndIso),
      },
    },
    orderBy: { occurredAt: "asc" },
    select: { id: true, subject: true, occurredAt: true },
  });
  return list.map((i) => ({
    id: i.id,
    subject: i.subject || "",
    scheduledAt: i.occurredAt.toISOString(),
  }));
}

// 重新导出 loadInterviewForCard (便于 API 路由直接拿)
export { loadInterviewForCard };
