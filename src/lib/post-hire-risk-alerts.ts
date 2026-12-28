// AI Hunter · P1-8 入职跟进 风险告警引擎 (v0.8.43 新增)
//
// 用途: 扫所有 hired/onJob 候选人, 检测异常状态, 推飞书给顾问+项目负责人
//
// 告警规则 (维护者 8/3 拍板):
//   - alert_no_feedback_30d: 入职 30 天没 post_hire_feedback 沟通
//   - alert_no_checkin_90d: 入职 90 天没 onboarding_checkin
//   - alert_no_conversion_180d: 入职 180 天还没转正 (Communication.content 没含 "转正" 关键字)
//
// 接收人:
//   - medium: 顾问 + 项目负责人
//   - high: 顾问 + 项目负责人 + HRBP
//   - critical: 顾问 + 项目负责人 + HRBP + 维护者 (mvs_a506b68b48a44a68a0fb7540f966efcf)
//
// 复用:
//   - feishu-notify.ts: sendNotifyCard (不修改)
//   - post-hire.ts: getUsageSnapshot (LLM 用量追踪)
//
// 数据源:
//   - ProjectCandidate: stage = "hired" | "onJob" (post hire)
//   - Communication: 查最近 type=post_hire_feedback / onboarding_checkin

import { prisma } from "./prisma.ts";
import { sendNotifyCard, type FeishuNotifyResult } from "./feishu-notify.ts";

export type AlertType =
  | "no_feedback_30d"
  | "no_checkin_90d"
  | "no_conversion_180d"
  | "error";

export type AlertSeverity = "medium" | "high" | "critical";

export interface AlertDetail {
  candidateId: string;
  candidateName: string;
  projectId: string;
  projectTitle: string;
  alertType: AlertType;
  severity: AlertSeverity;
  daysSinceHire: number;
  reason: string;
  notificationStatus?: {
    sent: number;
    failed: number;
    recipients: string[];
  };
}

export interface RiskAlertsResult {
  scanned: number;
  alerts: number;
  failed: number;
  details: AlertDetail[];
}

/** 入职日期推断: 优先 stageEvent (sourced → placed), fallback Communication.createdAt */
async function inferHireDate(candidateId: string, projectId: string): Promise<Date | null> {
  // 1) 找 ProjectCandidateStageEvent where toStage in (hired, onJob, placed)
  const event = await (prisma as any).projectCandidateStageEvent.findFirst({
    where: {
      projectCandidate: { candidateId, projectId },
      toStage: { in: ["hired", "onJob", "placed"] },
    },
    orderBy: { at: "asc" },
  });
  if (event?.at) return new Date(event.at);

  // 2) fallback: 找 Communication type=offer + status=accepted
  const offerCom = await prisma.communication.findFirst({
    where: { candidateId, type: "offer" },
    orderBy: { occurredAt: "asc" },
  });
  if (offerCom?.occurredAt) return offerCom.occurredAt;

  // 3) fallback: ProjectCandidate createdAt (粗略)
  const pc = await (prisma as any).projectCandidate.findFirst({
    where: { candidateId, projectId },
    select: { createdAt: true },
  });
  return pc?.createdAt || null;
}

async function daysSince(date: Date | null): Promise<number> {
  if (!date) return -1;
  return Math.floor((Date.now() - date.getTime()) / 86400000);
}

interface AlertRecipient {
  openId: string;
  role: "advisor" | "owner" | "hrbp" | "boss";
}

/**
 * HRBP 收件人 (当前用 admin 角色) —— 进程内缓存
 * 2026-12-08 (第三批 · 性能): 一批告警里 admin 只有一个人, 原实现每个候选人都查一次
 *   prisma.user.findFirst ⇒ N 次查询。缓存 60s 后同一批只用 1 次。
 */
let _hrbpCache: { openId: string | null; id: string } | null = null;
let _hrbpCacheAt = 0;
const HRBP_CACHE_TTL_MS = 60_000;

async function getHrbpRecipients(): Promise<{ openId: string | null; id: string } | null> {
  if (_hrbpCache && Date.now() - _hrbpCacheAt < HRBP_CACHE_TTL_MS) return _hrbpCache;
  const row = await prisma.user.findFirst({
    where: { role: "admin" },
    select: { openId: true, id: true },
  });
  _hrbpCache = row ? { openId: row.openId ?? null, id: row.id } : null;
  _hrbpCacheAt = Date.now();
  return _hrbpCache;
}

async function getRecipients(
  projectId: string,
  candidateId: string,
  severity: AlertSeverity
): Promise<AlertRecipient[]> {
  const pc = await (prisma as any).projectCandidate.findFirst({
    where: { candidateId, projectId },
    include: {
      project: {
        include: {
          owner: true,
          mainConsultant: true,
        },
      },
    },
  });
  if (!pc) return [];

  const recipients: AlertRecipient[] = [];
  // 顾问
  if (pc.project.mainConsultantId) {
    recipients.push({ openId: pc.project.mainConsultant.openId || pc.project.mainConsultantId, role: "advisor" });
  }
  // 项目负责人
  if (pc.project.owner?.openId) {
    recipients.push({ openId: pc.project.owner.openId, role: "owner" });
  }
  // HRBP (high+)
  if (severity !== "medium") {
    // v0.8.43: HRBP 暂用 admin 角色 (后续加 HRBP 角色)
    const hrbp = await getHrbpRecipients();
    if (hrbp?.openId) recipients.push({ openId: hrbp.openId, role: "hrbp" });
  }
  // 维护者 (critical only) — anfeng root 的飞书私聊
  if (severity === "critical") {
    recipients.push({ openId: process.env.FEISHU_BOSS_OPEN_ID || "ou_boss_placeholder", role: "boss" });
  }

  return recipients.filter((r) => r.openId && !r.openId.startsWith("ou_boss_placeholder"));
}

function buildAlertCard(detail: AlertDetail): any {
  const severityColor = {
    medium: "#f59e0b",
    high: "#ea580c",
    critical: "#dc2626",
  }[detail.severity];
  const severityLabel = {
    medium: "中等",
    high: "高",
    critical: "严重",
  }[detail.severity];
  return {
    config: { wide_screen_mode: true },
    header: {
      title: { tag: "plain_text", content: `入职跟进异常 · ${severityLabel}` },
      template: severityColor,
    },
    elements: [
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content:
            `**候选人**: ${detail.candidateName}\n` +
            `**项目**: ${detail.projectTitle}\n` +
            `**入职天数**: ${detail.daysSinceHire} 天\n` +
            `**告警类型**: ${detail.alertType}\n` +
            `**原因**: ${detail.reason}`,
        },
      },
      {
        tag: "hr",
      },
      {
        tag: "note",
        elements: [
          { tag: "plain_text", content: `由 ai-hunter P1-8 cron 自动检测 (${new Date().toLocaleString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" })})` },
        ],
      },
    ],
  };
}

/** 跑批入口 (cron 调用) */
export async function runPostHireRiskAlerts(): Promise<RiskAlertsResult> {
  // 1) 找所有 stage=hired 或 onJob 的 ProjectCandidate
  const pcs = await (prisma as any).projectCandidate.findMany({
    where: { stage: { in: ["hired", "onJob", "placed"] } },
    include: {
      project: { select: { id: true, title: true, ownerId: true, mainConsultantId: true } },
      candidate: { select: { id: true, name: true, workspaceId: true } },
    },
  });

  const result: RiskAlertsResult = { scanned: pcs.length, alerts: 0, failed: 0, details: [] };

  for (const pc of pcs) {
    if (!pc.candidate) continue;
    const candidateId = pc.candidateId;
    const projectId = pc.projectId;
    const candidateName = pc.candidate.name;
    const projectTitle = pc.project?.title || "(未知项目)";

    // 推断入职日期
    const hireDate = await inferHireDate(candidateId, projectId);
    const d = await daysSince(hireDate);
    if (d < 0) continue; // 推断不出入职日期, 跳过

    // 告警 1: 30 天没 post_hire_feedback
    if (d >= 30) {
      const lastFb = await prisma.communication.findFirst({
        where: { candidateId, type: "post_hire_feedback" },
        orderBy: { occurredAt: "desc" },
      });
      const lastFbDays = lastFb ? await daysSince(lastFb.occurredAt) : 999;
      if (lastFbDays >= 30) {
        const severity: AlertSeverity = d >= 90 ? "high" : "medium";
        const detail: AlertDetail = {
          candidateId,
          candidateName,
          projectId,
          projectTitle,
          alertType: "no_feedback_30d",
          severity,
          daysSinceHire: d,
          reason: lastFb
            ? `最近一次反馈 ${lastFbDays} 天前 (入职 ${d} 天)`
            : `入职 ${d} 天从未录入反馈`,
        };
        const sent = await sendAlert(detail);
        detail.notificationStatus = sent;
        result.details.push(detail);
        if (sent.failed === 0) result.alerts++;
        else result.failed++;
        continue; // 一条候选人一个告警周期只发一次
      }
    }

    // 告警 2: 90 天没 onboarding_checkin
    if (d >= 90) {
      const lastCheckin = await prisma.communication.findFirst({
        where: { candidateId, type: "onboarding_checkin" },
        orderBy: { occurredAt: "desc" },
      });
      const lastCkDays = lastCheckin ? await daysSince(lastCheckin.occurredAt) : 999;
      if (lastCkDays >= 90) {
        const severity: AlertSeverity = d >= 180 ? "critical" : "high";
        const detail: AlertDetail = {
          candidateId,
          candidateName,
          projectId,
          projectTitle,
          alertType: "no_checkin_90d",
          severity,
          daysSinceHire: d,
          reason: lastCheckin
            ? `最近一次检查 ${lastCkDays} 天前 (入职 ${d} 天)`
            : `入职 ${d} 天从未做节点检查`,
        };
        const sent = await sendAlert(detail);
        detail.notificationStatus = sent;
        result.details.push(detail);
        if (sent.failed === 0) result.alerts++;
        else result.failed++;
        continue;
      }
    }

    // 告警 3: 180 天还没转正
    if (d >= 180) {
      const lastConv = await prisma.communication.findFirst({
        where: { candidateId, OR: [{ type: "post_hire_feedback" }, { type: "onboarding_checkin" }] },
        orderBy: { occurredAt: "desc" },
      });
      const converted = lastConv && (lastConv.content || "").includes("转正");
      if (!converted) {
        const severity: AlertSeverity = "high";
        const detail: AlertDetail = {
          candidateId,
          candidateName,
          projectId,
          projectTitle,
          alertType: "no_conversion_180d",
          severity,
          daysSinceHire: d,
          reason: `入职 ${d} 天未见"转正"记录`,
        };
        const sent = await sendAlert(detail);
        detail.notificationStatus = sent;
        result.details.push(detail);
        if (sent.failed === 0) result.alerts++;
        else result.failed++;
      }
    }
  }

  return result;
}

async function sendAlert(detail: AlertDetail): Promise<{ sent: number; failed: number; recipients: string[] }> {
  const recipients = await getRecipients(detail.projectId, detail.candidateId, detail.severity);
  if (recipients.length === 0) {
    return { sent: 0, failed: 0, recipients: [] };
  }
  const card = buildAlertCard(detail);
  let sent = 0, failed = 0;
  // 2026-12-08 (第三批 · 性能): 原来对每个收件人【串行】await sendNotifyCard ——
  //   飞书 HTTP 每次 200~500ms, 3 个收件人 = 600~1500ms 串行等待。
  //   飞书推送互不依赖且幂等 ⇒ 改并行。单次告警延迟降约 60%。
  const results: FeishuNotifyResult[] = await Promise.all(
    recipients.map((r) =>
      sendNotifyCard({
        to: r.openId,
        card,
        // workspaceId 暂时不传, 走 feishu-notify 默认逻辑
      }).catch((e) => ({ ok: false, error: e?.message || String(e) }) as FeishuNotifyResult),
    ),
  );
  for (const result of results) {
    if (result.ok) sent++;
    else failed++;
  }
  return { sent, failed, recipients: recipients.map((r) => `${r.role}:${r.openId}`) };
}
