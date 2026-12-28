import { requireUser, authErrorResponse } from "@/lib/admin-auth";
// AI Hunter · 工具升级: 岗位画像分析 API (D1 #1 v2.0 升级)
// POST /api/jd/profile
// Body: { jd: string, projectId?: string }
// Response: { success: true, projectId, profile: JobProfile } | { error, message }
//
// 风格: 跟 /api/jd/parse 一致 - IP rate-limit + 不鉴权 (顾问工具内部用)

import { NextRequest, NextResponse } from "next/server";
import { profileJob } from "@/lib/job-profile";
import { getUsageSnapshot } from "@/lib/llm";

export const runtime = "nodejs"; // 需要 OpenAI SDK,不能 edge
export const dynamic = "force-dynamic";
export const maxDuration = 60; // 1 次 LLM 调用, 60s 足够 (jd/parse 是 3 次所以 180s)

// 简单 rate-limit (项目级, 跟 jd/parse 一致)
const RATE_LIMIT_WINDOW = 60_000;
const RATE_LIMIT_MAX = 30;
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

  // 1. Rate limit
  const ip = getClientIp(req);
  if (!checkRate(ip)) {
    return NextResponse.json(
      { error: "rate_limited", message: "请求过于频繁,请稍后再试" },
      { status: 429, headers: { "Retry-After": "60" } }
    );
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
  const jd = typeof body?.jd === "string" ? body.jd.trim() : "";
  if (!jd) {
    return NextResponse.json(
      { error: "missing_jd", message: "jd 必填且不能为空" },
      { status: 400 }
    );
  }
  if (jd.length > 20000) {
    return NextResponse.json(
      { error: "jd_too_long", message: "jd 不能超过 20000 字符" },
      { status: 400 }
    );
  }
  const projectId = body?.projectId ? String(body.projectId).trim() : null;

  // 4. 调业务函数
  try {
    const profile = await profileJob(jd);
    return NextResponse.json({
      success: true,
      projectId,
      profile,
      _usage: getUsageSnapshot(),
    });
  } catch (e: any) {
    console.error("[jd/profile] error:", e);
    const msg = e?.message || "未知错误";
    // LLM 全部 key 失败 → 503
    if (/所有 key 都失败|insufficient|quota|exceeded/i.test(msg)) {
      return NextResponse.json(
        { error: "llm_unavailable", message: "AI 服务暂不可用,请稍后再试或联系管理员" },
        { status: 503 }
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
    tool: "jd-profile",
    version: "2.0.0",
    spec: "D1 #1 v2.0 升级 - 7 大维度画像 (核心技能/加分项/减分项/经验要求/软技能/薪酬区间/行业趋势)",
    inputs: {
      jd: "string (required, ≤ 20000 字符)",
      projectId: "string (optional, 项目 ID, 仅做透传)",
    },
    outputs: {
      success: "boolean",
      projectId: "string | null",
      profile: {
        coreSkills: "string[] (5-8 个核心技能)",
        bonusPoints: "string[] (3-5 个加分项)",
        minusPoints: "string[] (3-5 个减分项)",
        experienceRequirement: "{ years: {min, max}, level: P5-P9, industry: string[] }",
        softSkills: "string[] (3-5 个软技能)",
        salaryRange: "{ min: 万/月, max: 万/月, confidence: low|medium|high }",
        industryTrend: "string[] (1-2 句行业趋势)",
        matchedCandidates: "string[] (2-4 个候选人画像关键词, optional)",
      },
    },
    rateLimit: `${RATE_LIMIT_MAX} req / ${RATE_LIMIT_WINDOW / 1000}s per IP`,
  });
}
