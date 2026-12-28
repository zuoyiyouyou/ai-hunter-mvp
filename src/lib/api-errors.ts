// AI Hunter · D-12 refactor 阶段 1: 错误归类统一 (2026-08-17 维护者拍板)
// D-12 refactor 阶段 4: 5xx 兜底 + trace id (2026-08-19)
//
// 4 大类错误 (HTTP status) + 业务 sub_code:
//   1. validation_error (400)   - 入参缺失/格式错/超长
//   2. auth_error (401/403)     - 鉴权失败
//   3. not_found_error (404)    - 资源不存在
//   4. internal_error (500)     - LLM 失败/db 失败/未知错误/unhandled_error
//
// 设计 (维护者 8/17 17:46 拍板 D-12 阶段 1, 8/19 拍板阶段 4):
//   - 旧: invalid_* 9 变体 / _failed 9 变体 / _not_found 9 变体 (无统一归类, 客户端需记忆每个 error string)
//   - 新: { category, sub_code, message, traceId } (前端按 category 统一处理, traceId 排障用)
//   - D-12 阶段 4 增强: ApiErrorBody 加 traceId 字段, 跟 stage 1 试水 5 route 联动
//
// 试水 5 route (D-12 阶段 1):
//   - /api/fcg-recommend (POST + GET)
//   - /api/agent/source
//   - /api/agent/greet
//   - /api/agent/followup
//   - /api/agent/im-trigger
//
// 跟 D-101 实战铁律一致: e2e test 用 readFileSync + 正则 + HTTP 风格

import { NextResponse } from "next/server";
import { ensureTraceId } from "./trace-id.ts";

/** 4 大类错误 (跟 HTTP status 一一对应) */
export type ErrorCategory = "validation_error" | "auth_error" | "not_found_error" | "internal_error";

/** 业务 sub_code (前端按 sub_code 细化提示) */
export type ErrorSubCode =
  // validation_error
  | "missing_candidateId" | "missing_projectId" | "missing_rawResumeText" | "missing_clientName_or_jobTitle"
  | "missing_candidates" | "missing_platform" | "missing_message" | "missing_senderOpenId"
  | "missing_chatId" | "missing_id" | "missing_userId" | "missing_cronSecret"
  | "invalid_json" | "invalid_request" | "invalid_candidate" | "invalid_query"
  | "resume_too_long" | "text_too_long" | "rate_limited"
  // 2026-12-09: LLM 额度窗口用尽 (Token Plan 5 小时滚动窗口, 会自愈)
  //   归到 validation_error 类别 (前端已有的处理分支), 但用独立 sub_code
  //   ⇒ 前端可以给"等一会就好"的提示, 而不是当成 5xx 服务故障。
  | "llm_quota_exhausted"
  // validation_error (agent-trajectory, 2026-09-11 交接优化: 补录实际使用的子码)
  | "invalid_traceId"
  // not_found_error
  | "trace_not_found"
  // auth_error
  | "unauthorized" | "forbidden" | "invalid_cron_secret" | "session_expired"
  // not_found_error
  | "candidate_not_found" | "project_not_found" | "job_not_found" | "report_not_found" | "audit_not_found"
  // internal_error
  | "llm_failed" | "db_failed" | "fetch_failed" | "persist_failed" | "no_audit"
  | "internal_error" | "unhandled_error" | "service_unavailable"
  // internal_error (agent-trajectory, 2026-09-11 交接优化: 补录实际使用的子码)
  | "trajectory_query_failed" | "trajectory_stats_failed";

/** 错误响应体 (前端统一解析) */
export interface ApiErrorBody {
  ok: false;
  category: ErrorCategory;
  sub_code: ErrorSubCode;
  message: string;
  /**
   * 兼容别名: 等于 sub_code (2026-12-08 新增)
   *   背景: 全仓前端有 61 处读 `data.error` (形如 `data.message || data.error || "兜底"`),
   *   而 apiError 原本只输出 category/sub_code ⇒ 这些位置拿到 undefined。
   *   加这个别名字段是【只增不减】的向后兼容改动, 且让 apiError 的 53 个调用点
   *   与手写 `{ error: "unauthorized" }` 的响应体字段对齐。
   *   auth_error 类的 sub_code 正好是 "unauthorized" / "forbidden",
   *   与旧手写版的 error 值一致 ⇒ withAuth 收口不会改变前端可见行为。
   */
  error?: ErrorSubCode;
  /** D-12 阶段 4: traceId (UUID v4, 排障用, 跟请求头 X-Trace-Id 对应) */
  traceId?: string;
  /** 可选: 额外字段 (例如 rate_limited 返 maxLength) */
  [key: string]: any;
}

/** category → HTTP status 映射 (跟 RESTful 规范一致) */
const CATEGORY_TO_STATUS: Record<ErrorCategory, number> = {
  validation_error: 400,
  auth_error: 401,  // 403 也走 auth_error, 但 status 按 sub_code 调
  not_found_error: 404,
  internal_error: 500,
};

/**
 * 统一错误响应 (替代散落的 return NextResponse.json({ ok: false, error: "..." }))
 *
 * 用法:
 *   return apiError("validation_error", "missing_candidateId", "candidateId 必填");
 *   return apiError("not_found_error", "candidate_not_found", `候选人 ${id} 不存在`, 404);
 *   return apiError("validation_error", "resume_too_long", "简历超长", 400, { maxLength: 10_000 });
 *
 * D-12 阶段 4: traceId 参数 (optional, 没传就用 ensureTraceId fallback)
 *   实战: route handler 入口 getOrGenTraceId(req) 拿, 然后透传到 apiError(traceId)
 */
export function apiError(
  category: ErrorCategory,
  sub_code: ErrorSubCode,
  message: string,
  statusOverride?: number,
  extra?: Record<string, any>,
  traceId?: string | null
): NextResponse {
  const status = statusOverride ?? CATEGORY_TO_STATUS[category];
  const body: ApiErrorBody = {
    ok: false,
    category,
    sub_code,
    // 2026-12-08: 兼容别名 (前端 61 处读 data.error) —— 只增不减, 不影响既有解析
    error: sub_code,
    message,
    traceId: ensureTraceId(traceId),
    ...(extra || {}),
  };
  return NextResponse.json(body, { status });
}

/**
 * 兼容旧 API: 旧调用 { error: "missing_candidateId" } 也能被新 helper 接收
 * 自动按 sub_code 推断 category
 */
const SUBCODE_TO_CATEGORY: Record<ErrorSubCode, ErrorCategory> = {
  // validation
  missing_candidateId: "validation_error", missing_projectId: "validation_error",
  missing_rawResumeText: "validation_error", missing_clientName_or_jobTitle: "validation_error",
  missing_candidates: "validation_error", missing_platform: "validation_error",
  missing_message: "validation_error", missing_senderOpenId: "validation_error",
  missing_chatId: "validation_error", missing_id: "validation_error",
  missing_userId: "validation_error", missing_cronSecret: "validation_error",
  invalid_json: "validation_error", invalid_request: "validation_error",
  invalid_candidate: "validation_error", invalid_query: "validation_error",
  resume_too_long: "validation_error", text_too_long: "validation_error",
  rate_limited: "validation_error",
  llm_quota_exhausted: "validation_error",
  invalid_traceId: "validation_error",
  // auth
  unauthorized: "auth_error", forbidden: "auth_error",
  invalid_cron_secret: "auth_error", session_expired: "auth_error",
  // not_found
  candidate_not_found: "not_found_error", project_not_found: "not_found_error",
  job_not_found: "not_found_error", report_not_found: "not_found_error",
  audit_not_found: "not_found_error",
  trace_not_found: "not_found_error",
  // internal
  llm_failed: "internal_error", db_failed: "internal_error",
  fetch_failed: "internal_error", persist_failed: "internal_error",
  no_audit: "internal_error",
  internal_error: "internal_error", unhandled_error: "internal_error",
  service_unavailable: "internal_error",
  trajectory_query_failed: "internal_error",
  trajectory_stats_failed: "internal_error",
};

/** 简版: 只传 sub_code + message, 自动推断 category */
export function apiErrorByCode(sub_code: ErrorSubCode, message: string, extra?: Record<string, any>, traceId?: string | null): NextResponse {
  const category = SUBCODE_TO_CATEGORY[sub_code] || "internal_error";
  return apiError(category, sub_code, message, undefined, extra, traceId);
}

/** 未捕获错误兜底 (D-12 阶段 4 全面铺开, 默认 unhandled_error 5xx)
 *  @param e 错误对象
 *  @param context 上下文 (用于 log, e.g. "agent/source.POST")
 *  @param defaultSubCode 业务 sub_code (默认 unhandled_error, 跟阶段 4 5xx 统一)
 *  @param traceId 请求 trace id (从 getOrGenTraceId(req) 拿, 排障用)
 */
export function handleApiError(
  e: any,
  context: string,
  defaultSubCode: ErrorSubCode = "unhandled_error",
  traceId?: string | null
): NextResponse {
  console.error(`[${context}] error (traceId=${ensureTraceId(traceId)}):`, e?.message?.slice(0, 500) || e);
  return apiError(
    SUBCODE_TO_CATEGORY[defaultSubCode],
    defaultSubCode,
    e?.message?.slice(0, 500) || String(e) || "未知错误",
    undefined,
    undefined,
    traceId
  );
}
