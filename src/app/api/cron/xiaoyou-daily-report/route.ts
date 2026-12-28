// AI Hunter · 小有日报 cron 端点 (M2 周任务 #1, v0.8.50+)
//
// POST /api/cron/xiaoyou-daily-report
//   跑批: 给 5 角色 (u-1/u-7/u-8/u-9/u-10) 各生成一份日报 + 推飞书 P1 卡片
//
// 鉴权:
//   - Header X-Cron-Secret 必须 = env CRON_SECRET
//   - 不对普通用户开放 (admin 也用不了, 纯 cron 入口)
//
// 调度:
//   - lh 端 systemd timer (每天 8:00 跑一次, 早会前推)
//   - 跟 caldav-sync timer 同套 (D-43 实战铁律 2.0, middleware matcher 排除 /api/cron/)
//
// 响应:
//   { ok, date, roleResults: [{ userId, role, ok, errorKind, messageId, retried }], durationMs, error }
//
// 错误归类:
//   - db_error (500): 任一角色 DB 失败 → 整个 cron 返 500, 但已成功的 role 仍记录
//   - llm_unavailable: 不阻断 (5 维 LLM 失败已降级为 fallback 文本)
//   - feishu_notify_failed: 任一角色推送失败, 记录但不让整个 cron fail
//   - no_data (200): 所有角色都无数据, 仍返 200 + 空 roleResults

import { NextRequest, NextResponse } from "next/server";
import {
  generateAndPushDailyReport,
  DAILY_REPORT_TARGETS,
  type ReportRole,
} from "@/lib/xiaoyou/daily-report";
import { dailyReportHasData } from "@/lib/xiaoyou/daily-report-data-check";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120; // 5 角色 × (DB 5-10s + LLM 30-60s + 飞书 1-2s + retry 2s) = 100-300s, 120s 兜底

const CRON_SECRET = process.env.CRON_SECRET || "";

interface RoleRunResult {
  userId: string;
  role: ReportRole;
  ok: boolean;
  errorKind?: string;
  error?: string;
  messageId?: string;
  retried?: number;
  durationMs?: number;
  hasData?: boolean;
}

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

  // 2) 跑批: 5 角色逐个 (不并行, 避免 LLM 并发把 clientPool 打爆)
  const roleResults: RoleRunResult[] = [];
  let hasAnyDbError = false;
  let hasAnySuccess = false;

  for (const target of DAILY_REPORT_TARGETS) {
    const roleStart = Date.now();
    try {
      const result = await generateAndPushDailyReport({
        userId: target.userId,
        role: target.role,
        skipPush: false,
        retryOnFailure: true,
      });

      const roleOk = result.ok;
      if (result.errorKind === "db_error") hasAnyDbError = true;
      if (roleOk && result.pushResult?.ok) hasAnySuccess = true;

      const r: RoleRunResult = {
        userId: target.userId,
        role: target.role,
        ok: roleOk,
        errorKind: result.errorKind,
        error: result.error,
        messageId: result.pushResult?.messageId,
        retried: result.pushResult?.retried,
        durationMs: Date.now() - roleStart,
        // 口径统一走 reportHasData (2026-11-29 修 P0-1): 原来这里漏了团队总览,
        // boss/admin 的日子团队有数据也会被记成 false, 汇总 summary.withData 少报。
        hasData:
          !result.errorKind || result.errorKind === "no_data"
            ? dailyReportHasData(result.report)
            : false,
      };
      roleResults.push(r);
    } catch (e: any) {
      // generateAndPushDailyReport 不应抛, 但兜底
      console.error(`[cron/xiaoyou-daily-report] 角色 ${target.role} 跑批异常:`, e);
      hasAnyDbError = true;
      roleResults.push({
        userId: target.userId,
        role: target.role,
        ok: false,
        errorKind: "unknown",
        error: e?.message || String(e),
        durationMs: Date.now() - roleStart,
        hasData: false,
      });
    }
  }

  const ok = !hasAnyDbError;
  const status = hasAnyDbError ? 500 : (hasAnySuccess ? 200 : 200); // 5 角色全失败也返 200 (cron 端不重试), 但 ok=false

  // 返 ok=true 当至少一个角色成功推送; 全失败返 ok=false
  const allFail = roleResults.every((r) => !r.ok);
  return NextResponse.json({
    ok: !allFail,
    mode: "cron-daily-5-roles",
    date: new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10),
    roleResults,
    summary: {
      total: roleResults.length,
      success: roleResults.filter((r) => r.ok && r.messageId).length,
      failed: roleResults.filter((r) => !r.ok).length,
      withData: roleResults.filter((r) => r.hasData).length,
      llmFallback: roleResults.filter((r) => r.errorKind === "llm_unavailable").length,
    },
    durationMs: Date.now() - start,
    at: new Date().toISOString(),
  }, { status: hasAnyDbError ? 500 : 200 });
}

export async function GET(req: NextRequest) {
  // 健康检查 (不跑批)
  const secret = req.headers.get("x-cron-secret") || req.nextUrl.searchParams.get("secret");
  if (secret !== CRON_SECRET) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  return NextResponse.json({
    ok: true,
    tool: "xiaoyou-daily-report-cron",
    version: "1.0.0",
    config: { cronSecretConfigured: Boolean(CRON_SECRET) },
    targets: DAILY_REPORT_TARGETS.map((t) => ({ userId: t.userId, role: t.role, label: t.label })),
    schedule: "daily 8:00 (lh systemd timer, M2 周任务 #1)",
  });
}
