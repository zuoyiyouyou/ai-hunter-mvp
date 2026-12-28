// AI Hunter · T3.5 面试模拟 API (D1 #7 智能面试升级)
// POST /api/interview/simulate
// Body: { jd: string, resume: string }
// Response: { ok: true, simulation: InterviewSimulation, _usage } | { error, message }
//
// 流程:
//   1) 鉴权 (admin only, 与 D1 #7 智能面试安排保持一致 — 都是面试相关功能)
//   2) 解析 JSON
//   3) 入参校验 (jd/resume 必填, ≤ 10000 字符)
//   4) 调 generateInterview (LLM 生成 5-8 道题 + 追问链 + 复盘)
//   5) 返 JSON
//
// v0 决策:
//   - **不持久化** (T3.5 是"模拟练习", 不是"真实面试", 不写 Communication 表)
//   - **不联动 D1 #7 安排** (两个独立模块, 共享 Interview 主题但不强耦合)
//   - **不推飞书** (模拟结果只在 UI 展示, 不发通知)
//
// 鉴权: admin (与 /api/interview/schedule 保持一致 — 都是面试模块敏感功能)

import { NextRequest, NextResponse } from "next/server";
import { generateInterview, validateInput } from "@/lib/interview-simulator";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { getUsageSnapshot } from "@/lib/llm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60; // M3 reasoning + 5-8 道题, 60s 兜底

// ============== Rate limit (与 D1 #7 一致) ==============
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

// ============== POST 主入口 ==============

export async function POST(req: NextRequest) {
  // 0) Rate limit
  const ip = getClientIp(req);
  if (!checkRate(ip)) {
    return NextResponse.json(
      { error: "rate_limited", message: "请求过于频繁,请稍后再试" },
      { status: 429, headers: { "Retry-After": "60" } }
    );
  }

  // 1) 鉴权 (v0.7.7.15 改: 顾问也能用面试模拟, 不再 admin only)
  //   决策: 面试模拟是顾问核心工具, admin 限制太重; 改 requireUser
  try {
    requireUser(req);
  } catch (e) {
    const err = authErrorResponse(e);
    if (err) {
      return NextResponse.json(err.body, { status: err.status });
    }
    throw e;
  }

  // 2) 解析 JSON
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "invalid_json", message: "请求体格式错误 (需要 application/json)" },
      { status: 400 }
    );
  }

  // 3) 入参校验
  let validated: { jd: string; resume: string };
  try {
    validated = validateInput(body);
  } catch (e: any) {
    return NextResponse.json(
      { error: "invalid_input", message: e?.message || "入参校验失败" },
      { status: 400 }
    );
  }

  // 4) 生成面试模拟
  try {
    const simulation = await generateInterview(validated.jd, validated.resume);

    // 5) 返 JSON
    return NextResponse.json({
      ok: true,
      simulation,
      _usage: getUsageSnapshot(),
    });
  } catch (e: any) {
    console.error("[interview/simulate] 生成失败:", e);
    const msg = e?.message || "未知错误";
    // LLM 不可用 (key 全挂 / 配额 / 限流)
    if (/所有 key 都失败|insufficient|quota|exceeded|rate.?limit/i.test(msg)) {
      return NextResponse.json(
        { error: "llm_unavailable", message: "AI 服务暂不可用,请稍后再试或联系管理员" },
        { status: 503 }
      );
    }
    // LLM 输出无法解析
    if (/JSON|safeJsonParse|所有 fallback/i.test(msg)) {
      return NextResponse.json(
        { error: "llm_invalid_response", message: "AI 输出无法解析,请重试" },
        { status: 502 }
      );
    }
    return NextResponse.json(
      { error: "internal_error", message: msg.slice(0, 200) },
      { status: 500 }
    );
  }
}

// ============== GET 探活 ==============

export async function GET() {
  return NextResponse.json({
    status: "ok",
    tool: "interview-simulator",
    version: "1.0.0",
    spec: "7-ai-tools-spec/7-interview-scheduler.md §T3.5 面试模拟 (D1 #7 升级)",
    note: 'T3.5 是 D1 #7 智能面试的「模拟练习」升级 — LLM 扮演面试官生成定制化题+追问链+复盘;不联动「安排面试」逻辑, 不持久化, 不推飞书。',
    inputs: {
      jd: "string (required, ≤ 10000 字符) - 岗位描述",
      resume: "string (required, ≤ 10000 字符) - 候选人简历",
    },
    outputs: {
      ok: "true",
      simulation: {
        questions:
          "Array<{question, category: tech|experience|scenario|soft|system_design, difficulty: easy|medium|hard, expectedAnswer, followUpChain[]}> (5-8 道题)",
        duration: "number - 建议时长 30-90 分钟",
        tips: "string[] - 候选人准备建议 3-5 条",
        redFlags: "string[] - JD 红线 1-3 条",
      },
    },
    auth: "HMAC session cookie ai-hunter-session + admin 角色 (生产不接受 x-user-id 头)",
    rateLimit: `${RATE_LIMIT_MAX} req / ${RATE_LIMIT_WINDOW / 1000}s per IP`,
  });
}
