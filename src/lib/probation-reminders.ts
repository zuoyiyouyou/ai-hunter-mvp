// AI Hunter · 保证期到期提醒 + 逾期未入职提醒 (2026-12-27 优化项 4 新增)
//
// 用途: cron 每天跑批, 扫三类需要提醒的入职跟进记录, 推飞书给负责人:
//   a. ProjectCandidate.stage === "hired" 且 outcome 为空 且 probationEndDate 存在:
//        - 距保证期结束 0~14 天        → alertType "probation_due_soon"
//        - 已过保证期 (probationEndDate < now) → alertType "probation_overdue"
//          (已过保证期 N 天仍未标通过/未通过)
//   b. Offer.status === "accepted" 且 startDate < 今天, 且该 candidate+project 的
//      ProjectCandidate 不存在或 stage 不在 ["hired","onJob","left"]:
//        → alertType "onboard_overdue" (已过预计上班日 N 天仍未入职)
//
// 推送对象 (按优先级收集, 去重):
//   候选人 owner (candidate.ownerId) → 项目主顾问 (project.mainConsultantId) → 项目 owner
//   只取有 openId / feishuUserId 的用户; 一个都没有 → skipped
//
// 去重 (7 天):
//   查 FeishuNotification (type = reminder_probation / reminder_onboard, status = sent),
//   payload JSON 含 candidateId / projectId / alertType, 7 天内已发过同一组 → 跳过。
//   即: 同一候选 + 项目 + alertType 7 天去重 (DEDUPE_DAYS = 7)。
//
// 全部 best-effort try/catch, 单条失败不影响其它。
//
// 复用:
//   - feishu-notify.ts: sendNotifyCard (不修改)

import { prisma } from "./prisma.ts";
import { sendNotifyCard, type FeishuNotifyResult } from "./feishu-notify.ts";

export type ProbationAlertType =
  | "probation_due_soon"
  | "probation_overdue"
  | "onboard_overdue"
  | "error";

export interface ProbationReminderDetail {
  candidateId: string;
  candidateName: string;
  projectId: string;
  projectTitle: string;
  alertType: ProbationAlertType;
  /** 距保证期结束天数 (due_soon) 或已逾期天数 (overdue / onboard_overdue) */
  days: number;
  reason: string;
  /** 实际发送结果 (skipped 时 sent=0) */
  sent?: number;
  failed?: number;
  skipped?: boolean;
  recipients?: string[];
}

export interface ProbationRemindersResult {
  scanned: number;
  sent: number;
  skipped: number;
  failed: number;
  details: ProbationReminderDetail[];
}

/** 7 天去重窗口 */
const DEDUPE_DAYS = 7;
const DEDUPE_WINDOW_MS = DEDUPE_DAYS * 24 * 60 * 60 * 1000;
/** 保证期到期预警提前天数 */
const DUE_SOON_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 去重用的 FeishuNotification.type */
const NOTIFY_TYPE_BY_ALERT: Record<string, string> = {
  probation_due_soon: "reminder_probation",
  probation_overdue: "reminder_probation",
  onboard_overdue: "reminder_onboard",
};

function dedupeKey(candidateId: string, projectId: string, alertType: string): string {
  return `${candidateId}:${projectId}:${alertType}`;
}

/** 读近 7 天已发送的提醒记录, 构建去重 key 集合 (同一候选 + 项目 + alertType 7 天内不重复推) */
async function loadRecentReminderKeys(now: Date): Promise<Set<string>> {
  const keys = new Set<string>();
  try {
    const since = new Date(now.getTime() - DEDUPE_WINDOW_MS);
    const rows = await (prisma as any).feishuNotification.findMany({
      where: {
        type: { in: ["reminder_probation", "reminder_onboard"] },
        status: "sent",
        createdAt: { gte: since },
      },
      select: { payload: true },
      take: 2000,
    });
    for (const row of rows || []) {
      try {
        const p = JSON.parse(row.payload || "{}");
        if (p && p.candidateId && p.projectId && p.alertType) {
          keys.add(dedupeKey(p.candidateId, p.projectId, p.alertType));
        }
      } catch {
        // 坏 payload 忽略
      }
    }
  } catch (e: any) {
    console.error("[probation-reminders] 读去重记录失败, 本次不去重:", e?.message || e);
  }
  return keys;
}

/** 按优先级找收件人: 候选人 owner → 项目主顾问 → 项目 owner, 取有 openId/feishuUserId 的用户 */
async function resolveRecipients(pc: any): Promise<Array<{ userId: string; openId: string; role: string }>> {
  const ids: Array<{ id: string | null | undefined; role: string }> = [
    { id: pc?.candidate?.ownerId, role: "candidate_owner" },
    { id: pc?.project?.mainConsultantId, role: "main_consultant" },
    { id: pc?.project?.ownerId, role: "project_owner" },
  ];
  const uniq = new Map<string, string>();
  for (const it of ids) {
    if (it.id && !uniq.has(it.id)) uniq.set(it.id, it.role);
  }
  const out: Array<{ userId: string; openId: string; role: string }> = [];
  if (uniq.size === 0) return out;
  try {
    const users = await prisma.user.findMany({
      where: { id: { in: Array.from(uniq.keys()) } },
      select: { id: true, openId: true, feishuUserId: true },
    });
    // 按优先级顺序输出
    for (const [uid, role] of uniq) {
      const u: any = users.find((x: any) => x.id === uid);
      const openId = u?.openId || u?.feishuUserId || "";
      if (openId) out.push({ userId: uid, openId, role });
    }
  } catch (e: any) {
    console.error("[probation-reminders] 查收件人失败:", e?.message || e);
  }
  return out;
}

function buildReminderCard(detail: ProbationReminderDetail): any {
  const titleByType: Record<string, string> = {
    probation_due_soon: "保证期即将到期",
    probation_overdue: "保证期已到期待收尾",
    onboard_overdue: "逾期未入职提醒",
  };
  const templateByType: Record<string, string> = {
    probation_due_soon: "orange",
    probation_overdue: "red",
    onboard_overdue: "red",
  };
  return {
    config: { wide_screen_mode: true },
    header: {
      template: templateByType[detail.alertType] || "orange",
      title: {
        content: `${titleByType[detail.alertType] || "入职跟进提醒"} · ${detail.candidateName.slice(0, 20)}`,
        tag: "text",
      },
    },
    elements: [
      {
        tag: "div",
        fields: [
          { is_short: true, text: { content: `**候选人**\n${detail.candidateName}`, tag: "lark_md" } },
          { is_short: true, text: { content: `**项目**\n${detail.projectTitle}`, tag: "lark_md" } },
        ],
      },
      { tag: "hr" },
      {
        tag: "div",
        text: { content: `**说明**\n${detail.reason}`, tag: "lark_md" },
      },
      {
        tag: "div",
        text: {
          content: `由 ai-hunter 入职后提醒 cron 自动检测 (${new Date().toLocaleString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" })}) · 7 天内同一提醒不重复推送`,
          tag: "plain_text",
        },
      },
    ],
  };
}

/** 对单条提醒: 去重判断 → 找收件人 → 推飞书 → 写 FeishuNotification */
async function dispatchOne(
  detail: ProbationReminderDetail,
  recipients: Array<{ userId: string; openId: string; role: string }>,
  workspaceId: string,
  seenKeys: Set<string>,
  result: ProbationRemindersResult,
): Promise<void> {
  const key = dedupeKey(detail.candidateId, detail.projectId, detail.alertType);
  // 7 天内同一候选 + 项目 + alertType 已推过 → 跳过
  if (seenKeys.has(key)) {
    detail.skipped = true;
    detail.sent = 0;
    detail.failed = 0;
    result.skipped++;
    result.details.push(detail);
    return;
  }
  if (recipients.length === 0) {
    detail.skipped = true;
    detail.sent = 0;
    detail.failed = 0;
    result.skipped++;
    result.details.push(detail);
    return;
  }
  const card = buildReminderCard(detail);
  let sent = 0;
  let failed = 0;
  const sentUserIds: string[] = [];
  for (const r of recipients) {
    let res: FeishuNotifyResult;
    try {
      res = await sendNotifyCard(card, r.openId);
    } catch (e: any) {
      res = { ok: false, error: e?.message || String(e) };
    }
    if (res.ok) {
      sent++;
      sentUserIds.push(r.userId);
    } else {
      failed++;
    }
    // 写通知日志 (best-effort)
    try {
      const notifyType = NOTIFY_TYPE_BY_ALERT[detail.alertType] || "reminder_probation";
      await (prisma as any).feishuNotification.create({
        data: {
          workspaceId: workspaceId || "",
          userId: r.userId,
          type: notifyType,
          payload: JSON.stringify({
            candidateId: detail.candidateId,
            projectId: detail.projectId,
            alertType: detail.alertType,
            days: detail.days,
            role: r.role,
          }),
          status: res.ok ? "sent" : "failed",
          feishuMsgId: res.messageId || null,
          errorMsg: res.ok ? null : (res.error || "send failed").slice(0, 200),
          sentAt: res.ok ? new Date() : null,
        },
      });
    } catch (e: any) {
      console.error("[probation-reminders] 写通知记录失败:", e?.message || e);
    }
  }
  // 只有至少一条真正发出去了才写入去重 key (全失败下次仍可重试)
  if (sent > 0) seenKeys.add(key);
  detail.sent = sent;
  detail.failed = failed;
  detail.recipients = recipients.map((r) => `${r.role}:${r.userId}`);
  if (sent > 0) result.sent++;
  else result.failed++;
  result.details.push(detail);
}

/** 跑批入口 (cron 调用) */
export async function runProbationReminders(): Promise<ProbationRemindersResult> {
  const now = new Date();
  const result: ProbationRemindersResult = { scanned: 0, sent: 0, skipped: 0, failed: 0, details: [] };
  const seenKeys = await loadRecentReminderKeys(now);

  // ===== a. stage=hired 且 outcome 空 且 probationEndDate 存在 =====
  let hiredPcs: any[] = [];
  try {
    hiredPcs = await (prisma as any).projectCandidate.findMany({
      where: {
        stage: "hired",
        outcome: null,
        probationEndDate: { not: null },
      },
      include: {
        candidate: { select: { id: true, name: true, workspaceId: true, ownerId: true } },
        project: {
          select: { id: true, title: true, workspaceId: true, mainConsultantId: true, ownerId: true },
        },
      },
    });
  } catch (e: any) {
    console.error("[probation-reminders] 查 hired 候选人失败:", e?.message || e);
  }

  for (const pc of hiredPcs || []) {
    try {
      if (!pc.candidate || !pc.project || !pc.probationEndDate) continue;
      const end = new Date(pc.probationEndDate);
      if (Number.isNaN(end.getTime())) continue;
      const diffMs = end.getTime() - now.getTime();
      let alertType: ProbationAlertType | null = null;
      let days = 0;
      let reason = "";
      if (diffMs < 0) {
        // 已过保证期 N 天仍未标通过/未通过
        alertType = "probation_overdue";
        days = Math.max(1, Math.floor(-diffMs / DAY_MS));
        reason = `已过保证期 ${days} 天仍未标通过/未通过`;
      } else if (diffMs <= DUE_SOON_DAYS * DAY_MS) {
        alertType = "probation_due_soon";
        days = Math.ceil(diffMs / DAY_MS);
        reason = days <= 0 ? "保证期今日到期, 请尽快确认是否转正" : `保证期还有 ${days} 天到期, 请提前明确是否转正`;
      }
      if (!alertType) continue;

      result.scanned++;
      const detail: ProbationReminderDetail = {
        candidateId: pc.candidateId,
        candidateName: pc.candidate.name || "(未知候选人)",
        projectId: pc.projectId,
        projectTitle: pc.project?.title || "(未知项目)",
        alertType,
        days,
        reason,
      };
      const recipients = await resolveRecipients(pc);
      const workspaceId = pc.project?.workspaceId || pc.candidate?.workspaceId || "";
      await dispatchOne(detail, recipients, workspaceId, seenKeys, result);
    } catch (e: any) {
      console.error("[probation-reminders] 处理保证期提醒失败:", e?.message || e);
      result.failed++;
    }
  }

  // ===== b. Offer accepted 且 startDate < 今天 且对应 PC 未到 hired/onJob/left =====
  let overdueOffers: any[] = [];
  try {
    const todayStart = new Date(now);
    todayStart.setHours(0, 0, 0, 0);
    overdueOffers = await (prisma as any).offer.findMany({
      where: {
        status: "accepted",
        startDate: { not: null, lt: todayStart },
      },
      include: {
        candidate: { select: { id: true, name: true, workspaceId: true, ownerId: true } },
        project: {
          select: { id: true, title: true, workspaceId: true, mainConsultantId: true, ownerId: true },
        },
      },
    });
  } catch (e: any) {
    console.error("[probation-reminders] 查逾期未入职 Offer 失败:", e?.message || e);
  }

  if ((overdueOffers || []).length > 0) {
    const pairs = overdueOffers
      .filter((o: any) => o.candidateId && o.projectId)
      .map((o: any) => ({ candidateId: o.candidateId, projectId: o.projectId }));
    let existingPcs: any[] = [];
    try {
      existingPcs = await (prisma as any).projectCandidate.findMany({
        where: {
          OR: pairs.map((p: any) => ({ candidateId: p.candidateId, projectId: p.projectId })),
        },
        select: { candidateId: true, projectId: true, stage: true },
      });
    } catch (e: any) {
      console.error("[probation-reminders] 查已入职 PC 失败:", e?.message || e);
    }
    const joinedSet = new Set<string>(
      (existingPcs || [])
        .filter((pc: any) => ["hired", "onJob", "left"].includes(pc.stage))
        .map((pc: any) => `${pc.candidateId}:${pc.projectId}`),
    );
    for (const o of overdueOffers || []) {
      try {
        if (!o.candidate || !o.project || !o.startDate) continue;
        if (joinedSet.has(`${o.candidateId}:${o.projectId}`)) continue;
        const start = new Date(o.startDate);
        if (Number.isNaN(start.getTime())) continue;
        const days = Math.max(1, Math.floor((now.getTime() - start.getTime()) / DAY_MS));
        result.scanned++;
        const detail: ProbationReminderDetail = {
          candidateId: o.candidateId,
          candidateName: o.candidate.name || "(未知候选人)",
          projectId: o.projectId,
          projectTitle: o.project?.title || "(未知项目)",
          alertType: "onboard_overdue",
          days,
          reason: `已过预计上班日 ${days} 天仍未入职`,
        };
        const recipients = await resolveRecipients(o);
        const workspaceId = o.project?.workspaceId || o.candidate?.workspaceId || "";
        await dispatchOne(detail, recipients, workspaceId, seenKeys, result);
      } catch (e: any) {
        console.error("[probation-reminders] 处理逾期未入职提醒失败:", e?.message || e);
        result.failed++;
      }
    }
  }

  return result;
}
