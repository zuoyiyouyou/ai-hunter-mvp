// AI Hunter · 小有周报 cron 端点 (M2 周任务 #4, v0.8.50+)
//
// POST /api/cron/xiaoyou-weekly-report
//   给老板 (u-9) 生成周报 + 推飞书 P1 卡片 (6 维, 7 天窗口)
//
// 鉴权:
//   - Header X-Cron-Secret 必须 = env CRON_SECRET
//
// 调度:
//   - lh 端 systemd timer (每周五 17:00 跑一次, 周会前推)
//   - 跟 daily-report / caldav-sync timer 同套
//
// 请求:
//   POST { userId?: "u-9" (默认 boss), role?: "boss"|"admin", weekRange?: { start, end } }
//
// 响应:
//   { ok, report, pushResult, durationMs, error, errorKind }
//
// 错误归类:
//   - db_error (500): prisma 查库失败
//   - llm_unavailable: 不阻断 (6 维 LLM 失败已降级为 fallback)
//   - feishu_notify_failed: 推送失败, 记录但不让整个 cron fail
//   - no_data (200): 全部维度都 0 数据, 仍返 200 + 空 report

import { NextRequest, NextResponse } from "next/server";
import {
  generateAndPushWeeklyReport,
  DEFAULT_WEEKLY_TARGET,
  getCurrentWeekRange,
  type WeekRange,
} from "@/lib/xiaoyou/weekly-report";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;  // 5 维并行 db 查询 5-10s + LLM 30-60s + 飞书 1-2s + retry 2s, 120s 兜底

const CRON_SECRET = process.env.CRON_SECRET || "";

interface WeeklyRequest {
  userId?: string;
  role?: "boss" | "admin";
  skipPush?: boolean;
  weekRange?: WeekRange;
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

  // 2) 解析 body (可空, 默认走 u-9 boss)
  let body: WeeklyRequest = {};
  try {
    const text = await req.text();
    if (text) body = JSON.parse(text);
  } catch {
    return NextResponse.json(
      { ok: false, error: "invalid_json", message: "请求体必须是合法 JSON (可空)" },
      { status: 400 }
    );
  }

  const userId = body.userId || DEFAULT_WEEKLY_TARGET.userId;
  const role = body.role || DEFAULT_WEEKLY_TARGET.role;

  if (role !== "boss" && role !== "admin") {
    return NextResponse.json(
      {
        ok: false,
        error: "invalid_input",
        errorKind: "invalid_input",
        message: "role 必须是 'boss' 或 'admin' (周报只给管理层推)",
      },
      { status: 400 }
    );
  }

  // 3) 调核心 generateAndPushWeeklyReport
  let result;
  try {
    result = await generateAndPushWeeklyReport({
      userId,
      role,
      skipPush: body.skipPush === true,
      retryOnFailure: true,
      weekRange: body.weekRange,
    });
  } catch (e: any) {
    console.error(`[cron/xiaoyou-weekly-report] 跑批异常:`, e);
    return NextResponse.json(
      {
        ok: false,
        errorKind: "unknown",
        error: e?.message || String(e),
        durationMs: Date.now() - start,
        at: new Date().toISOString(),
      },
      { status: 500 }
    );
  }

  // 4) 错误归类 → HTTP 状态
  let status: number;
  if (result.ok && result.pushResult?.ok) {
    status = 200;
  } else if (result.ok && !result.pushResult?.ok) {
    status = 200;  // 报告生成成功, 只是飞书推送失败, 仍返 200
  } else if (result.errorKind === "db_error") {
    status = 500;
  } else if (result.errorKind === "llm_unavailable") {
    status = 200;  // LLM 失败已降级, 仍返 200
  } else {
    status = 500;
  }

  return NextResponse.json(
    {
      ...result,
      mode: "cron-xiaoyou-weekly-report",
      weekRange: result.report?.weekRange || getCurrentWeekRange(),
      at: new Date().toISOString(),
      durationMs: Date.now() - start,
    },
    { status }
  );
}

export async function GET(req: NextRequest) {
  // 健康检查
  const secret = req.headers.get("x-cron-secret") || req.nextUrl.searchParams.get("secret");
  if (secret !== CRON_SECRET) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  return NextResponse.json({
    ok: true,
    tool: "xiaoyou-weekly-report-cron",
    version: "1.0.0",
    config: { cronSecretConfigured: Boolean(CRON_SECRET) },
    defaultTarget: DEFAULT_WEEKLY_TARGET,
    currentWeekRange: getCurrentWeekRange(),
    dimensions: [
      "projects (项目周报)",
      "candidates (候选人周报)",
      "comms (沟通周报 4 渠道)",
      "okrs (OKR 周报)",
      "team (团队周报, boss/admin)",
      "suggestions (下周建议, LLM)",
    ],
    schedule: "weekly Fri 17:00 (lh systemd timer, M2 周任务 #4)",
  });
}
