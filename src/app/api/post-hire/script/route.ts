// AI Hunter · 工具 #8 加模块 API
// POST /api/post-hire/script
// Body: { candidateId?, candidateName, position, monthsEmployed, status?, scenario }
// Response: { ok, candidateId, scenario, scenarioLabel, script, model }
//
// 流程:
//   1) 鉴权 (adminAuth → requireAdmin)
//   2) 入参校验
//   3) 调 generateFollowUpScript (LLM, 5 大场景)
//   4) 返回 JSON (不落库 — 发完即用)
//
// 适用: HR 跟进入职候选人,微信/钉钉/飞书一键复制话术

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
import {
  generateFollowUpScript,
  ALL_SCENARIOS,
  SCENARIO_LABELS,
  type FollowUpScenario,
} from "@/lib/follow-up-scripts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30; // 单条 LLM 调用, 30s 足够

// 简单 rate-limit
const RATE_LIMIT_WINDOW = 60_000;
const RATE_LIMIT_MAX = 60; // 话术调用频繁,放宽到 60/min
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
  const ip = getClientIp(req);
  if (!checkRate(ip)) {
    return NextResponse.json(
      { error: "rate_limited", message: "请求过于频繁,请稍后再试" },
      { status: 429, headers: { "Retry-After": "60" } }
    );
  }

  // 1. 鉴权
  try {
    requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // 2. 解析 JSON
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "invalid_json", message: "请求体格式错误 (需要 application/json)" },
      { status: 400 }
    );
  }

  // 3. 入参校验
  const {
    candidateId,
    candidateName,
    position,
    monthsEmployed,
    status,
    scenario,
  } = body;

  if (!ALL_SCENARIOS.includes(scenario)) {
    return NextResponse.json(
      { error: "invalid_scenario", message: `无效场景: ${scenario}, 合法: ${ALL_SCENARIOS.join("/")}` },
      { status: 400 }
    );
  }
  if (!candidateName || typeof candidateName !== "string") {
    return NextResponse.json(
      { error: "missing_field", message: "candidateName 必填" },
      { status: 400 }
    );
  }
  if (!position || typeof position !== "string") {
    return NextResponse.json(
      { error: "missing_field", message: "position 必填" },
      { status: 400 }
    );
  }
  if (typeof monthsEmployed !== "number" || monthsEmployed < 0) {
    return NextResponse.json(
      { error: "invalid_months", message: "monthsEmployed 必须是 >= 0 的数字" },
      { status: 400 }
    );
  }

  // 4. 调 LLM
  try {
    const result = await generateFollowUpScript({
      scenario: scenario as FollowUpScenario,
      candidateName,
      position,
      monthsEmployed,
      status,
    });

    if (!result.script) {
      return NextResponse.json(
        { error: "empty_script", message: "AI 未返回有效话术,请重试" },
        { status: 502 }
      );
    }

    return NextResponse.json({
      ok: true,
      candidateId: candidateId || null,
      scenario: result.scenario,
      scenarioLabel: result.scenarioLabel,
      script: result.script,
      model: result.model,
    });
  } catch (e: any) {
    console.error("[post-hire/script] 生成失败:", e);
    const msg = e?.message || "未知错误";
    if (/所有 key 都失败|insufficient|quota|exceeded/i.test(msg)) {
      return NextResponse.json(
        { error: "llm_unavailable", message: "AI 服务暂不可用,请稍后再试或联系管理员" },
        { status: 503 }
      );
    }
    if (e instanceof SyntaxError) {
      return NextResponse.json(
        { error: "llm_invalid_response", message: "AI 输出无法解析,请重试" },
        { status: 502 }
      );
    }
    return NextResponse.json(
      { error: "internal_error", message: msg.slice(0, 300) },
      { status: 500 }
    );
  }
}

export async function GET() {
  return NextResponse.json({
    status: "ok",
    tool: "post-hire-script",
    version: "1.1.0",
    spec: "D1 #8 v1.1 加模块 — 候选人跟进话术",
    inputs: {
      candidateId: "string (optional) - 候选人 ID,仅用于追踪",
      candidateName: "string (required) - 候选人姓名",
      position: "string (required) - 入职岗位",
      monthsEmployed: "number (required, >= 0) - 已入职月数",
      status: "string (optional, default '已入职') - 已入职/试用期中/已转正",
      scenario: "enum (required) - care/progress/close/retain/referral",
    },
    outputs: {
      ok: "true",
      candidateId: "string | null",
      scenario: "echo",
      scenarioLabel: "中文标签",
      script: "100 字以内话术正文 (微信/钉钉/飞书可直接复制)",
      model: "minimax M3",
    },
    scenarios: ALL_SCENARIOS.map((s) => ({
      key: s,
      label: SCENARIO_LABELS[s],
    })),
    notes: [
      "复用 llm.ts 的 llmChat (minimax M3 + 2 KEY failover)",
      "温度 0.7,话术更自然",
      "不落库,HR 复制话术后自行发送 (避免 DB 噪音)",
      "v1.1 加模块 — D1 #8 入职跟进的轻量补充,主流程仍走 /api/post-hire/plan",
    ],
    rateLimit: `${RATE_LIMIT_MAX} req / ${RATE_LIMIT_WINDOW / 1000}s per IP`,
  });
}
