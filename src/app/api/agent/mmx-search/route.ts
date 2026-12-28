// AI Hunter · v0.8.49+ M5-1: mmx search API (mmx-cli 网页搜索)
//
// POST /api/agent/mmx-search
//   body: { query: string, limit?: number }
//   鉴权:
//     - 方式 1: advisor+ (cookie) — 内部用户用
//     - 方式 2: X-Cron-Secret — mac 端 wrapper script 调
//   maxDuration: 30s (mmx search 1-3s/次, 30s 上限安全)
//
// GET /api/agent/mmx-search
//   → 元信息 (4 字段说明 + 0 emoji)
//
// 设计 (跟 M4 阶段一 4 agent 路线一致):
//   1. 双鉴权 — 老板/顾问走 cookie, mac 端 wrapper script 走 X-Cron-Secret
//   2. 同步执行 — 1 个 search 完整返 (1-3s/次)
//   3. 失败不抛 — 走 ok: false + error 统一格式
//   4. 复用 mmx-cli wrapper — 主流程在 lib/mmx-cli.ts
//
// 跟 D-12 阶段 4 兼容:
//   - getOrGenTraceId(req) + handleApiError 5xx 兜底
//   - apiError / apiErrorByCode 4xx 统一格式
//
// 跟 D-109 实战铁律兼容:
//   - mmx-cli wrapper 内部 cleanEnv 隔离 MINIMAX_BASE_URL 等 AI Hunter LLM env
//
// 维护者 8/19 15:10 拍板: M5-1 寻源接 mmx search (Phase 1 PoC 半天)

import { NextRequest, NextResponse } from "next/server";
import { mmxSearch, MmxError } from "@/lib/mmx-cli";
import { apiError, apiErrorByCode, handleApiError } from "@/lib/api-errors";
import { withDualAuth } from "@/lib/with-auth";
import { getOrGenTraceId } from "@/lib/trace-id";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;  // mmx search 1-3s/次, 30s 上限安全

export async function GET() {
  return NextResponse.json({
    ok: true,
    name: "M5-1 mmx search Agent",
    description: "走 mmx-cli 1.0.16 (MiniMax 官方 CLI) 网页搜索, 真实 SEO 数据 (10 organic), 跟 M4-1 寻源 mock 不同",
    features: [
      "数据源: mmx-cli search (MiniMax 官方 API, 双区域 global/cn 自动)",
      "Agent 友好: stdout 干净 JSON, 语义化 Exit Code, 失败降级 throw MmxError",
      "鉴权: advisor+ (跟 M4 寻源一致, finance 不能)",
      "隔离: cleanEnv 清空 AI Hunter LLM env (MINIMAX_BASE_URL 等) 避免 endpoint 冲突 (D-109)",
      "限流: 1-20 条, 默认 10, 走 client 侧 slice (mmx 不支持 --limit)",
      "D-12 阶段 4 兼容: trace id + 5xx 兜底 (handleApiError)",
    ],
    inputs: {
      query: "必填, 搜索关键词, ≤ 200 字 (例: '字节跳动 P7 架构师 北京')",
      limit: "可选, 返回条数, 默认 10, 范围 1-20",
    },
    auth: {
      "cookie (advisor+)": "内部用户 (boss/leader/admin)",
      "X-Cron-Secret / Bearer CRON_SECRET": "mac 端 wrapper script 调",
    },
    limits: {
      maxDurationSeconds: 30,
      mmxCliRequired: "npm i -g mmx-cli (维护者 8/19 已装 1.0.16)",
      apiKeyRequired: "~/.mmx/config.json (维护者 8/19 已 auth)",
    },
    errors: [
      "missing_query",
      "invalid_json",
      "mmx_invalid_args (exit 2)",
      "mmx_auth_failed (exit 3)",
      "mmx_rate_limited (exit 4)",
      "mmx_timeout (exit 5)",
      "mmx_network (exit 6)",
      "mmx_not_installed (exit 127)",
      "mmx_invalid_json (stdout 非 JSON)",
      "unhandled_error (5xx 兜底)",
    ],
  });
}

export const POST = withDualAuth(async (req: NextRequest, _user) => {
  void _user;
  const t0 = Date.now();
  // D-12 阶段 4: trace id
  const traceId = getOrGenTraceId(req);

  // 1. 解析 body
  let body: any;
  try {
    body = await req.json();
  } catch {
    return apiErrorByCode("invalid_json", "请求体 JSON 解析失败", undefined, traceId);
  }

  // 2. 校验 query
  const query = body?.query;
  if (!query || typeof query !== "string" || query.length > 200) {
    return apiError(
      "validation_error",
      "invalid_query",
      "query 必填 (string, ≤ 200 字)",
      400,
      undefined,
      traceId,
    );
  }

  const limit = body?.limit;
  if (limit !== undefined && (typeof limit !== "number" || limit < 1 || limit > 20)) {
    return apiError(
      "validation_error",
      "invalid_request",
      "limit 可选, 必须是 1-20 的数字",
      400,
      undefined,
      traceId,
    );
  }

  // 3. 调 mmxSearch (走 mmx-cli wrapper)
  try {
    const response = await mmxSearch(query, { limit: limit ?? 10 });

    return NextResponse.json({
      ok: true,
      query,
      limit: limit ?? 10,
      total: response.organic.length,
      results: response.organic.map((r) => ({
        title: r.title,
        link: r.link,
        snippet: r.snippet,
        date: r.date,
      })),
      durationMs: Date.now() - t0,
    });
  } catch (e: any) {
    // MmxError 走语义化错误码
    if (e instanceof MmxError) {
      const status = e.exitCode === 3 ? 403 :  // auth_failed
        e.exitCode === 4 ? 429 :  // rate_limited
        e.exitCode === 5 ? 504 :  // timeout
        e.exitCode === 6 ? 502 :  // network
        e.exitCode === 127 ? 500 :  // not_installed (dev 环境)
        500;  // 其他 (含 invalid_args, invalid_json)
      return apiError(
        "internal_error",
        "service_unavailable",
        e.message,
        status,
        {
          mmxCode: e.code,
          exitCode: e.exitCode,
          stderr: e.stderr,
        },
        traceId,
      );
    }

    // 5xx 兜底
    console.error("[api/agent/mmx-search POST] error:", e);
    return handleApiError(e, "api/agent/mmx-search POST", "unhandled_error", traceId);
  }
});
