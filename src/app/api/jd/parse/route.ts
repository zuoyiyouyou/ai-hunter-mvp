import { requireUser, authErrorResponse } from "@/lib/admin-auth";
// AI Hunter · 工具 #1 API
// POST /api/jd/parse
// Body: { jdText, clientName?, profileRaw?, profilePresetId? }
// Response: { ok: true, project, profile, searchKeywords } | { error, message }

import { NextRequest, NextResponse } from "next/server";
import { parseJdTriple, JdParserError, validateInput } from "@/lib/jd-parser";
import { getUsageSnapshot } from "@/lib/llm";

export const runtime = "nodejs"; // 需要 OpenAI SDK,不能 edge
export const dynamic = "force-dynamic";
export const maxDuration = 180; // 3 个 LLM 调用,长文本解析 + thinking 链, 实测 60s 不够 (v0.7.4 改)

// 简单 rate-limit (项目级,与 ai/route.ts 一致)
const RATE_LIMIT_WINDOW = 60_000;
const RATE_LIMIT_MAX = 30; // 较重负载, 30/min 足够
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

  // 1. 解析 JSON
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "invalid_json", message: "请求体格式错误 (需要 application/json)" },
      { status: 400 }
    );
  }

  // 2. 入参校验 (抛 JdParserError 走 catch 统一处理)
  let validated;
  try {
    validated = validateInput(body);
  } catch (e) {
    if (e instanceof JdParserError) {
      return NextResponse.json(
        { error: e.code, message: e.message },
        { status: e.status }
      );
    }
    throw e;
  }

  // 3. 调业务函数
  try {
    const result = await parseJdTriple(validated);
    return NextResponse.json({
      ok: true,
      project: result.project,
      profile: result.profile,
      searchKeywords: result.searchKeywords,
      debug: result.debug,
      _usage: getUsageSnapshot(),
    });
  } catch (e: any) {
    console.error("[jd/parse] error:", e);
    const msg = e?.message || "未知错误";
    // LLM 全部 key 失败 → 503
    if (/所有 key 都失败|insufficient|quota|exceeded/i.test(msg)) {
      return NextResponse.json(
        { error: "llm_unavailable", message: "AI 服务暂不可用,请稍后再试或联系管理员" },
        { status: 503 }
      );
    }
    // JSON 解析失败 → 502
    if (e instanceof SyntaxError || /JSON/.test(msg)) {
      return NextResponse.json(
        { error: "llm_invalid_response", message: "AI 输出无法解析,请重试" },
        { status: 502 }
      );
    }
    return NextResponse.json(
      { error: "internal_error", message: msg },
      { status: 500 }
    );
  }
}

export async function GET() {
  return NextResponse.json({
    status: "ok",
    tool: "jd-parse-triple",
    version: "1.0.0",
    spec: "7-ai-tools-spec/v1.0-spec.md §工具 #1",
    inputs: {
      jdText: "string (required, ≤ 8000 字)",
      clientName: "string (optional)",
      profileRaw: "string (optional, 与 profilePresetId 互斥)",
      profilePresetId: `string (optional, 9 预设 ID 之一: ${[
        "preset-arch-p7",
        "preset-backend-p6",
        "preset-frontend-p5",
        "preset-pm-senior",
        "preset-ux-designer",
        "preset-bd-sales",
        "preset-fresh-grad",
        "preset-mgmt-trainee",
        "preset-ops-manager",
      ].join(", ")})`,
    },
    outputs: ["project (title/urgency/estimatedDays/feePercent)", "profile (dimensions/mustHave/niceToHave/exclude)", "searchKeywords (internal/external/platforms)"],
    rateLimit: `${RATE_LIMIT_MAX} req / ${RATE_LIMIT_WINDOW / 1000}s per IP`,
  });
}
