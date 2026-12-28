// AI Hunter · v0.7.30.4 修 /projects/new 第 3 步"试运行 AI 提取"bug
// 之前是 mock 假数据写死"高级产品经理岗位画像", 改成真调 profileJob (D1 #1 v2.0)
// 7 大维度: 核心技能 / 加分项 / 减分项 / 经验要求 / 软技能 / 薪酬区间 / 行业趋势
//
// Body: { jdText: string, projectTitle?: string }
// Response: {
//   ok: true,
//   profile: JobProfile (v2.0 7 维度),
//   mapped: { hard_constraints, experience, level, key_signals, summary } // 老 schema,前端 setExtractedProfile 用
// }

import { NextRequest, NextResponse } from "next/server";
import { profileJob } from "@/lib/job-profile";
import { authErrorResponse, requireUser } from "@/lib/admin-auth";

export const runtime = "nodejs"; // 需要 OpenAI SDK, 不能 edge
export const dynamic = "force-dynamic";
export const maxDuration = 180; // LLM reasoning, 实测 60s+ (v0.7.4 D1 #1 jd-parser 同)

// 简单 rate-limit (60s/30 req) - 防止用户狂点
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

/** v2.0 JobProfile → 老 schema (前端 setExtractedProfile 兼容) */
function mapToLegacySchema(jd: string, projectTitle: string | undefined, p: any) {
  const exp = p.experienceRequirement || {};
  const sal = p.salaryRange || {};
  const years = exp.years || {};

  // 硬约束 (硬性条件)
  const hard_constraints: any = {};
  if (exp.education && exp.education.length) {
    hard_constraints.education = exp.education; // ["985", "211", "本科"]
  }
  if (years.min) {
    hard_constraints.years_min = years.min;
  }
  if (exp.level) {
    hard_constraints.level = exp.level; // "P5" / "P6" / "P7"
  }

  // 经验要求
  const experience: any = {
    industries: exp.industry || [],
  };
  if (years.min) experience.min_years = years.min;
  if (years.max) experience.max_years = years.max;
  if (exp.level) experience.level = exp.level;

  // 关键信号 = 核心技能 + 加分项
  const key_signals = [
    ...(p.coreSkills || []).slice(0, 5),
    ...(p.bonusPoints || []).slice(0, 2),
  ];

  // 减分项 = 红线
  const red_flags = p.minusPoints || [];

  // 动态 summary (从 JD 提标题, 避免写死"高级产品经理")
  // 1) 优先 projectTitle (用户输入的)
  // 2) fallback 从 jdText 第一行提
  // 3) fallback 用经验要求 + 行业
  let summary = "";
  // 优先用 projectTitle (调用方传的, 最精准)
  if (projectTitle && projectTitle.trim()) {
    summary = `AI 提取完成 - ${projectTitle.trim()} 岗位画像`;
  } else if (jd && jd.trim()) {
    const firstLine = jd.split("\n").map((l) => l.trim()).find((l) => l.length > 0);
    if (firstLine && firstLine.length <= 30) {
      summary = `AI 提取完成 - ${firstLine.replace(/[【】\s]/g, "").slice(0, 20)} 岗位画像`;
    } else {
      const lvl = exp.level || "P?";
      const ind = (exp.industry || [])[0] || "通用";
      summary = `AI 提取完成 - ${lvl} ${ind} 岗位画像`;
    }
  } else {
    summary = "AI 提取完成";
  }

  return {
    hard_constraints,
    experience,
    level: exp.level || "P5",
    key_signals,
    red_flags,
    summary,
    // 薪酬 (给前端展示用)
    salary: sal.min ? `${sal.min}-${sal.max}万/月` : null,
    soft_skills: p.softSkills || [],
    industry_trend: p.industryTrend || [],
  };
}

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);
  if (!checkRate(ip)) {
    return NextResponse.json(
      { error: "rate_limited", message: "请求过于频繁, 请稍后再试" },
      { status: 429, headers: { "Retry-After": "60" } }
    );
  }

  // 鉴权 (任何登录用户都能用, 但要登录)
  try {
    requireUser(req);
  } catch (e: any) {
    const errResp = authErrorResponse(e);
    if (errResp) {
      return NextResponse.json(errResp.body, { status: errResp.status });
    }
    return NextResponse.json({ error: "unauthorized", message: "未登录" }, { status: 401 });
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

  const { jdText, projectTitle } = body;
  if (!jdText || typeof jdText !== "string" || jdText.trim().length < 5) {
    return NextResponse.json(
      { error: "invalid_jdText", message: "jdText 必填, 至少 5 字" },
      { status: 400 }
    );
  }

  // 2. 调 profileJob (D1 #1 v2.0)
  let profile: any;
  try {
    profile = await profileJob(jdText);
  } catch (e: any) {
    console.error("[extract-profile] profileJob failed:", e?.message || String(e));
    return NextResponse.json(
      { error: "llm_failed", message: `LLM 调用失败: ${(e?.message || String(e)).slice(0, 200)}` },
      { status: 500 }
    );
  }

  // 3. 映射到前端老 schema
  const mapped = mapToLegacySchema(jdText, projectTitle, profile);

  return NextResponse.json({
    ok: true,
    profile, // v2.0 完整 7 维度
    mapped,  // 老 schema, 前端 setExtractedProfile 用
    projectTitle: projectTitle || null,
  });
}
