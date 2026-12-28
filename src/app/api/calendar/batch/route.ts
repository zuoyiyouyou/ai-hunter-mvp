// AI Hunter · 多候选人批量日历 API (D1 #9 v2.1 升级 / T2.2 飞书做深)
// POST /api/calendar/batch
// Body: {
//   projectId: string (必填, 关联项目 ID),
//   candidateIds: string[] (必填, 1-30 个候选人 ID),
//   startTime: string ISO 8601 (必填, 起始时间),
//   endTime: string ISO 8601 (必填, 结束时间),
//   position?: string (岗位, 用于 summary),
//   location?: string (地点),
//   offsetMinutes?: number (候选人之间时间间隔分钟, 默认 0 = 同一时间)
// }
// Response: {
//   ok: true,
//   total, success, failed,
//   events: [{candidateId, candidateName, eventId?, eventUrl?, status, error?, errorMessage?}],
//   projectId, projectTitle, durationMs
// } | { error, message }
//
// 权限: admin only
//
// 流程:
//   1) 鉴权 (admin)
//   2) 解析 body + 入参校验
//   3) 调 multi-calendar-sync.ts 的 syncBatchInterviews
//   4) 返 { ok, total, success, failed, events, projectId, projectTitle, durationMs }
//
// 与已有 D1 #7 interview-scheduler.batch 的区别:
//   - D1 #7 batch: **LLM 解析 + 落库 + 推飞书卡片** (基于 rawText 解析出时间)
//   - 本 API: **直接给 N 个候选人创建日历事件** (时间由 caller 显式传入, 不调 LLM)
//
// 用途 (维护者敲定 2026-07-17):
//   1) HR 给 5 个候选人同时安排"AI 架构师 P7 终面" (同一时间)
//   2) 顾问 1 键批量给 3 个候选人排"客户来访面谈"
//   3) 项目负责人批量把 10 个"初面通过"的候选人加进面试日程
//
// 缺 scope 时 (现状, 飞书开放平台飞书 App 暂未加 4 个 calendar scope):
//   - 单个候选人 events[i].status = "scope_missing"
//   - events[i].scopeMissing 含 actionUrl + steps
//   - HTTP 200 返, 但 success: 0, failed: N (让前端展示原因)

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
import {
  syncBatchInterviews,
  loadCandidatesMeta,
  type CandidateMeta,
} from "@/lib/multi-calendar-sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// 90s timeout — 30 个候选人并发调 lark-cli, 单个 5-10s, 留余量
export const maxDuration = 90;

// ============== GET 入口 (API 元信息) ==============

export async function GET() {
  return NextResponse.json({
    ok: true,
    name: "AI Hunter 多候选人批量日历",
    version: "0.1.0",
    spec: "D1 #9 v2.1 / T2.2 飞书做深",
    inputSchema: {
      projectId: "string (必填, 关联项目 ID, 用于查项目 title/client/owner)",
      candidateIds: "string[] (必填, 1-30 个候选人 ID)",
      startTime: "string ISO 8601 (必填, 起始时间)",
      endTime: "string ISO 8601 (必填, 结束时间)",
      position: "string? (岗位, 用于日历 summary)",
      location: "string? (地点, 用于日历 location)",
      offsetMinutes: "number? (候选人之间时间间隔分钟, 默认 0 = 同一时间面试)",
    },
    outputSchema: {
      ok: "boolean",
      total: "number (候选人数)",
      success: "number (成功数, status=created)",
      failed: "number (失败数, status=scope_missing/failed/skipped)",
      events: `Array<{
        candidateId, candidateName, eventId?, eventUrl?,
        status: "created" | "scope_missing" | "failed" | "skipped",
        error?, errorMessage?, scopeMissing?
      }>`,
      projectId: "string",
      projectTitle: "string?",
      durationMs: "number (总耗时)",
    },
    auth: "HMAC session cookie ai-hunter-session + admin 角色 (生产不接受 x-user-id 头)",
    keyDesign: {
      parallel: "Promise.all 并行调 createCalendarEvent, 不串行",
      "scope-missing-tolerant": "单候选人缺 scope 不阻塞其他",
      "attendee-auto": "自动加候选人 + owner + 项目负责人 + 维护者自己 (兜底)",
    },
  });
}

// ============== POST 入口 ==============

export async function POST(req: NextRequest) {
  const t0 = Date.now();

  // 1. 鉴权 (admin only)
  try {
    requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // 2. 解析 body
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "invalid_json", message: "请求体不是合法 JSON" },
      { status: 400 }
    );
  }

  // 3. 入参校验
  if (!body || typeof body !== "object") {
    return NextResponse.json(
      { ok: false, error: "invalid_body", message: "请求体必须为 JSON 对象" },
      { status: 400 }
    );
  }

  const projectId = String(body.projectId || "").trim();
  const candidateIds: string[] = Array.isArray(body.candidateIds)
    ? body.candidateIds.map((id: any) => String(id || "").trim()).filter((id: string) => id.length > 0)
    : [];
  const startTime = String(body.startTime || "").trim();
  const endTime = String(body.endTime || "").trim();
  const position = typeof body.position === "string" ? body.position.trim() : undefined;
  const location = typeof body.location === "string" ? body.location.trim() : undefined;
  const offsetMinutes = typeof body.offsetMinutes === "number" && Number.isFinite(body.offsetMinutes)
    ? body.offsetMinutes
    : 0;

  // 校验
  if (!projectId) {
    return NextResponse.json(
      { ok: false, error: "missing_project_id", message: "projectId 必填" },
      { status: 400 }
    );
  }
  if (candidateIds.length === 0) {
    return NextResponse.json(
      { ok: false, error: "missing_candidate_ids", message: "candidateIds 必填, 至少 1 个" },
      { status: 400 }
    );
  }
  if (candidateIds.length > 30) {
    return NextResponse.json(
      { ok: false, error: "too_many_candidate_ids", message: `candidateIds 最多 30 个/批 (实际 ${candidateIds.length})` },
      { status: 400 }
    );
  }
  if (!startTime || !endTime) {
    return NextResponse.json(
      { ok: false, error: "missing_time", message: "startTime / endTime 必填 (ISO 8601)" },
      { status: 400 }
    );
  }
  if (Number.isNaN(Date.parse(startTime)) || Number.isNaN(Date.parse(endTime))) {
    return NextResponse.json(
      { ok: false, error: "invalid_time", message: "startTime / endTime 无法解析" },
      { status: 400 }
    );
  }

  // 4. 加载候选人元信息 (1 次查询, 避免 N+1)
  let candidates: CandidateMeta[];
  try {
    candidates = await loadCandidatesMeta(candidateIds);
  } catch (e: any) {
    console.error("[api/calendar/batch] 加载候选人失败:", e);
    return NextResponse.json(
      { ok: false, error: "db_error", message: `加载候选人失败: ${e?.message?.slice(0, 200)}` },
      { status: 500 }
    );
  }

  // 校验候选人都存在
  const foundIds = new Set(candidates.map((c) => c.id));
  const missingIds = candidateIds.filter((id) => !foundIds.has(id));
  if (missingIds.length > 0) {
    return NextResponse.json(
      {
        ok: false,
        error: "candidates_not_found",
        message: `以下候选人 ID 不存在: ${missingIds.join(", ")}`,
        missing: missingIds,
      },
      { status: 404 }
    );
  }

  // 5. 调 syncBatchInterviews
  let result;
  try {
    result = await syncBatchInterviews(candidates, projectId, startTime, endTime, {
      position,
      location,
      offsetMinutes,
    });
  } catch (e: any) {
    console.error("[api/calendar/batch] 批量创建异常:", e);
    return NextResponse.json(
      { ok: false, error: "internal_error", message: e?.message?.slice(0, 300) || "未知错误" },
      { status: 500 }
    );
  }

  // 6. 返结果
  // 即使有失败, 也返 200 (events[] 内每条带 status), 让前端能展示部分成功的明细
  return NextResponse.json({
    ok: true,
    total: result.total,
    success: result.success,
    failed: result.failed,
    events: result.events,
    projectId: result.projectId,
    projectTitle: result.projectTitle,
    projectOwnerFeishuId: result.projectOwnerFeishuId,
    durationMs: result.durationMs,
    totalDurationMs: Date.now() - t0,
  });
}
