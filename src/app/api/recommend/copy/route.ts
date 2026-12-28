import { requireUser, authErrorResponse } from "@/lib/admin-auth";
// AI Hunter · 工具 #4 · 一键复制 API
// POST /api/recommend/copy
// Body: { recommendation: <RecommendOutput>, format: "single_dimension"|"full"|"feishu", dimension?: string }
// Response: { ok: true, format, text, charCount } | { error, message }
//
// 设计:
//   - 不查 DB, 不调 LLM, 纯格式化 (前端拿 /api/recommend 结果后, 用户点"复制"时调用)
//   - 3 种格式:
//       single_dimension  - 单维度精炼 (微信/邮件正文), 需传 dimension
//       full              - 完整 markdown (邮件/飞书长消息)
//       feishu            - 飞书 lark_md 富文本 (post 类型)

import { NextRequest, NextResponse } from "next/server";
import { formatRecommendation, RecommendError, type RecommendOutput } from "@/lib/recommend";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 10; // 纯格式化, 1s 足够

const RATE_LIMIT_WINDOW = 60_000;
const RATE_LIMIT_MAX = 60; // 轻负载, 60/min
const buckets = new Map<string, number[]>();

function checkRate(ip: string): boolean {
  const now = Date.now();
  const arr = buckets.get(ip) || [];
  const fresh = arr.filter((t) => now - t < RATE_LIMIT_WINDOW);
  if (fresh.length >= RATE_LIMIT_MAX) {
    buckets.set(ip, fresh);
    return false;
  }
  fresh.push(now);
  buckets.set(ip, fresh);
  return true;
}

function getClientIp(req: NextRequest): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "unknown"
  );
}

function validateCopyInput(body: any): {
  recommendation: RecommendOutput;
  format: "single_dimension" | "full" | "feishu";
  dimension?: string;
} {
  if (!body || typeof body !== "object") {
    throw new RecommendError("invalid_input", "请求体必须为 JSON 对象");
  }
  const rec = body.recommendation;
  if (!rec || typeof rec !== "object") {
    throw new RecommendError("missing_recommendation", "recommendation 必填 (完整 RecommendOutput 对象)", 400);
  }
  // 最小校验: 至少有 candidate + recommendations
  if (!rec.candidate || !Array.isArray(rec.recommendations)) {
    throw new RecommendError("invalid_recommendation", "recommendation 缺 candidate 或 recommendations 字段", 400);
  }
  const format = String(body.format || "").trim();
  if (!["single_dimension", "full", "feishu"].includes(format)) {
    throw new RecommendError(
      "invalid_format",
      "format 必须是 single_dimension | full | feishu",
      400
    );
  }
  const dimension = body.dimension ? String(body.dimension).trim() : undefined;
  return { recommendation: rec as RecommendOutput, format: format as any, dimension };
}

export async function POST(req: NextRequest) {
  // 2026-12-04 安全收口: 原实现无任何身份校验。
  //   src/middleware.ts:88-96 在生产只检查 ai-hunter-session cookie 是否存在、不验签,
  //   ⇒ 任意伪造 cookie 即可调用本端点。补路由级守卫 (requireUser)。
  //   GET 仍公开: 返回的是纯静态工具元数据, 无 DB 访问、无数据。
  try {
    requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const ip = getClientIp(req);
  if (!checkRate(ip)) {
    return NextResponse.json(
      { error: "rate_limited", message: "请求过于频繁,请稍后再试" },
      { status: 429, headers: { "Retry-After": "60" } }
    );
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "invalid_json", message: "请求体格式错误 (需要 application/json)" },
      { status: 400 }
    );
  }

  let validated;
  try {
    validated = validateCopyInput(body);
  } catch (e) {
    if (e instanceof RecommendError) {
      return NextResponse.json(
        { error: e.code, message: e.message },
        { status: e.status }
      );
    }
    throw e;
  }

  try {
    const text = formatRecommendation(
      validated.recommendation,
      validated.format,
      validated.dimension
    );
    return NextResponse.json({
      ok: true,
      format: validated.format,
      dimension: validated.dimension,
      text,
      charCount: text.length,
      lineCount: text.split("\n").length,
    });
  } catch (e: any) {
    if (e instanceof RecommendError) {
      return NextResponse.json(
        { error: e.code, message: e.message },
        { status: e.status }
      );
    }
    console.error("[recommend/copy] error:", e);
    return NextResponse.json(
      { error: "internal_error", message: e?.message || "未知错误" },
      { status: 500 }
    );
  }
}

export async function GET() {
  return NextResponse.json({
    status: "ok",
    tool: "recommend-copy",
    version: "1.0.0",
    description: "把 /api/recommend 返回的 JSON 按 3 种格式转成可复制文本",
    inputs: {
      recommendation: "object (required, 完整 /api/recommend 响应体)",
      format: "single_dimension | full | feishu (required)",
      dimension: "string (required when format=single_dimension, 必填)",
    },
    outputs: {
      text: "格式化后的 markdown 文本 (直接复制粘贴)",
      charCount: "字符数",
      lineCount: "行数",
    },
  });
}
