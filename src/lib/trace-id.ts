// AI Hunter · D-12 refactor 阶段 4: trace id 工具 (2026-08-19 维护者拍板)
//
// 设计 (维护者 8/17 17:46 拍板 D-12 阶段 4):
//   - 每个 API 请求带 1 个 UUID v4 traceId
//   - 客户端可以从请求头 X-Trace-Id 传入 (用于跨服务追踪)
//   - 没有客户端 traceId 时, server 端生成
//   - 响应头 X-Trace-Id 透出 (客户端排障用)
//   - 5xx 错误响应体含 traceId 字段 (跟 4xx 错误归一对称, D-12 阶段 1 + 阶段 4 联动)
//
// 实战铁律:
//   - UUID v4 用 crypto.randomUUID() (Node 14.17+ 内置, 无依赖)
//   - 失败降级: randomUUID 异常 → 返 fallback 'trace-' + Date.now() + '-' + Math.random()
//   - 0 外部依赖, 0 LLM 调用
//
// 关联:
//   - api-errors.ts: ApiErrorBody 加 traceId 字段, apiError/apiErrorByCode/handleApiError 自动加
//   - with-auth.ts: withAuth/withCronAuth/withDualAuth 透传 traceId
//   - 5 route (fcg-recommend + agent/*): handler 入口调 getOrGenTraceId, 透传到 apiError

import { randomUUID } from "crypto";
import type { NextRequest } from "next/server";

/** trace id 请求头 (跟 X-Request-Id 同义, 选 X-Trace-Id 是为了跟 M2 日报等 OTel 风格一致) */
export const TRACE_ID_HEADER = "x-trace-id";

/** 生成 1 个 UUID v4 trace id (失败降级: 返 fallback 字符串) */
export function generateTraceId(): string {
  try {
    return randomUUID();
  } catch {
    // crypto 模块不可用 (极少见, 如 sandbox 禁用) → fallback
    return `trace-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

/** 从请求头拿 traceId, 没有就生成 1 个
 *  实战: 客户端传 X-Trace-Id (例如前端 fetch 时 generateClientTraceId) 走链路追踪
 *        server 端内部 (cron 调用) 走 generateTraceId
 */
export function getOrGenTraceId(req: { headers: { get(name: string): string | null } }): string {
  const incoming = req.headers.get(TRACE_ID_HEADER);
  if (incoming && typeof incoming === "string" && incoming.length > 0 && incoming.length <= 128) {
    return incoming;
  }
  return generateTraceId();
}

/** 简化版: 直接从 string 拿 (用于 server-side logger 拼接)
 *  @param traceId 已有 traceId
 *  @returns 校验后返 traceId, 无效则生成 1 个
 */
export function ensureTraceId(traceId?: string | null): string {
  if (traceId && typeof traceId === "string" && traceId.length > 0 && traceId.length <= 128) {
    return traceId;
  }
  return generateTraceId();
}
