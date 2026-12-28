// AI Hunter · P1-8 入职跟进 cron 端点 (v0.8.43 新增)
//
// POST /api/cron/post-hire-reminders
//   跑批: 扫所有 followup 计划, 推当月回访提醒 + 风险升级
//
// 鉴权:
//   - Header X-Cron-Secret 必须 = env CRON_SECRET
//   - 不对普通用户开放 (admin 也用不了, 纯 cron 入口)
//
// 调度:
//   - lh 端 systemd timer (每天 9:00 跑一次)
//   - 跟 caldav-sync timer 同套 (D-43 实战铁律 2.0, middleware matcher 排除 /api/cron/)
//
// 响应:
//   { ok, scanned, sent, skipped, failed, alerts, durationMs, error, ... }

import { NextRequest, NextResponse } from "next/server";
import { runPostHireReminders } from "@/lib/post-hire";
import { runPostHireRiskAlerts } from "@/lib/post-hire-risk-alerts";
import { runProbationReminders } from "@/lib/probation-reminders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180; // 扫描 + N 个飞书推送 + 风险告警, 3 分钟兜底

const CRON_SECRET = process.env.CRON_SECRET || "";

export async function POST(req: NextRequest) {
  const start = Date.now();

  // 1) 鉴权
  const secret = req.headers.get("x-cron-secret") || req.nextUrl.searchParams.get("secret");
  if (!CRON_SECRET) {
    return NextResponse.json(
      { ok: false, error: "cron_secret_not_configured", message: "CRON_SECRET env 未设置, 拒绝访问" },
      { status: 503 }
    );
  }
  if (secret !== CRON_SECRET) {
    return NextResponse.json(
      { ok: false, error: "unauthorized", message: "X-Cron-Secret 不匹配" },
      { status: 401 }
    );
  }

  // 2) 跑批 (回访提醒)
  let remindersResult: Awaited<ReturnType<typeof runPostHireReminders>>;
  try {
    remindersResult = await runPostHireReminders({ force: false });
  } catch (e: any) {
    console.error("[cron/post-hire-reminders] 跑批失败:", e);
    return NextResponse.json(
      {
        ok: false,
        error: "reminders_failed",
        message: e?.message || String(e),
        durationMs: Date.now() - start,
      },
      { status: 500 }
    );
  }

  // 3) 风险告警 (入职 1 月没反馈 / 3 月没转正)
  let alertsResult: Awaited<ReturnType<typeof runPostHireRiskAlerts>>;
  try {
    alertsResult = await runPostHireRiskAlerts();
  } catch (e: any) {
    console.error("[cron/post-hire-reminders] 风险告警失败:", e);
    alertsResult = {
      scanned: 0,
      alerts: 0,
      failed: 1,
      // 2026-09-11 交接优化: 补齐 AlertDetail 必填字段占位 (catch 时拿不到具体候选人信息)
      details: [{
        candidateId: "unknown",
        candidateName: "unknown",
        projectId: "unknown",
        projectTitle: "unknown",
        alertType: "error",
        severity: "high", // 2026-09-11: AlertSeverity 枚举为 medium/high/critical, 无 "error"
        daysSinceHire: 0,
        reason: e?.message || String(e),
      }],
    };
  }

  // 4) 保证期到期提醒 + 逾期未入职提醒 (2026-12-27 优化项 4)
  let probationResult: Awaited<ReturnType<typeof runProbationReminders>>;
  try {
    probationResult = await runProbationReminders();
  } catch (e: any) {
    console.error("[cron/post-hire-reminders] 保证期/入职提醒失败:", e);
    probationResult = {
      scanned: 0,
      sent: 0,
      skipped: 0,
      failed: 1,
      details: [{
        candidateId: "unknown",
        candidateName: "unknown",
        projectId: "unknown",
        projectTitle: "unknown",
        alertType: "error",
        days: 0,
        reason: e?.message || String(e),
      }],
    };
  }

  return NextResponse.json({
    ok: true,
    mode: "cron-daily",
    reminders: {
      scanned: remindersResult.scanned,
      sent: remindersResult.sent,
      skipped: remindersResult.skipped,
      failed: remindersResult.failed,
    },
    alerts: {
      scanned: alertsResult.scanned,
      alerts: alertsResult.alerts,
      failed: alertsResult.failed,
      details: alertsResult.details,
    },
    probation: {
      scanned: probationResult.scanned,
      sent: probationResult.sent,
      skipped: probationResult.skipped,
      failed: probationResult.failed,
      details: probationResult.details,
    },
    durationMs: Date.now() - start,
    at: new Date().toISOString(),
  });
}

export async function GET(req: NextRequest) {
  // 健康检查 (不跑批)
  const secret = req.headers.get("x-cron-secret") || req.nextUrl.searchParams.get("secret");
  if (secret !== CRON_SECRET) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  return NextResponse.json({
    ok: true,
    tool: "post-hire-reminders-cron",
    version: "1.0.0",
    config: { cronSecretConfigured: Boolean(CRON_SECRET) },
    schedule: "daily 9:00 (lh systemd timer)",
  });
}
