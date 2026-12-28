// AI Hunter · P1-7 飞书 AI 智能面试安排 API (M3 阶段三)
//
// POST /api/interview/ai-suggest
//   body: { candidateId, projectId?, durationMin?, maxInterviewers?, maxSlots? }
//   → 4 维 AI 输出: suggestedInterviewers + suggestedSlots + inviteText + agenda
//
// GET /api/interview/ai-suggest
//   → 元信息 (4 维说明 + 0 emoji)
//
// 鉴权: advisor+ (跟 D1 #7 智能面试安排一致)
// maxDuration: 180s (LLM 慢 + freebusy 多个面试官)

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { generateAiInterviewSuggest, type AiSuggestResult } from "@/lib/interview-ai";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

export async function GET() {
  return NextResponse.json({
    ok: true,
    name: "P1-7 飞书 AI 智能面试安排",
    description: "AI 智能推荐面试官 + 智能排时间 + 邀约话术 + 面试 agenda",
    features: [
      "智能推荐面试官: LLM 从 leader/boss/admin 中选 2-3 个最匹配",
      "智能排时间: 查飞书日历 freebusy 找共同空闲, 给 3 个推荐时段",
      "邀约话术: LLM 生成给候选人的微信/Boss 邀约话术 (≤ 200 字)",
      "面试 agenda: LLM 生成面前必读 + 4-5 道结构化面试题",
    ],
    inputs: {
      candidateId: "必填, 候选人 ID",
      projectId: "可选, 项目 ID (无则走通用推荐)",
      durationMin: "面试时长分钟数, 默认 60",
      maxInterviewers: "推荐面试官最大数, 默认 3",
      maxSlots: "推荐时间槽最大数, 默认 3",
    },
    output: {
      suggestedInterviewers: "面试官列表 { id, name, title, role, openId, reason }",
      suggestedSlots: "时间槽列表 { start, end, durationMin, reason, availableInterviewerIds }",
      inviteText: "邀约话术 Markdown (≤ 200 字)",
      agenda: "面试 agenda Markdown (面前必读 + 4-5 道题)",
    },
    limits: {
      maxResumeChars: 10000,
      maxDurationSeconds: 180,
    },
    errors: [
      "missing_candidateId",
      "candidate_not_found",
      "project_not_found",
      "no_interviewers",
      "llm_failed",
      "json_parse_failed",
      "scope_missing",
    ],
  });
}

export async function POST(req: NextRequest) {
  const t0 = Date.now();

  // 鉴权
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
  void user;

  // 解析 body
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }

  const candidateId = body?.candidateId;
  const projectId = body?.projectId || undefined;
  const durationMin = typeof body?.durationMin === "number" ? Math.min(Math.max(body.durationMin, 15), 240) : undefined;
  const maxInterviewers = typeof body?.maxInterviewers === "number" ? Math.min(Math.max(body.maxInterviewers, 1), 10) : undefined;
  const maxSlots = typeof body?.maxSlots === "number" ? Math.min(Math.max(body.maxSlots, 1), 10) : undefined;

  if (!candidateId || typeof candidateId !== "string") {
    return NextResponse.json({ ok: false, error: "missing_candidateId" }, { status: 400 });
  }

  try {
    const result = await generateAiInterviewSuggest({
      candidateId,
      projectId,
      durationMin,
      maxInterviewers,
      maxSlots,
    });

    if (!result.ok) {
      const status = result.error === "candidate_not_found" || result.error === "project_not_found" ? 404 :
        result.error === "llm_failed" || result.error === "json_parse_failed" ? 502 : 500;
      return NextResponse.json({
        ok: false,
        error: result.error,
        message: result.message,
        durationMs: result.durationMs,
        totalDurationMs: Date.now() - t0,
      }, { status });
    }

    return NextResponse.json({
      ok: true,
      candidateId: result.candidateId,
      projectId: result.projectId,
      suggestedInterviewers: result.suggestedInterviewers,
      suggestedSlots: result.suggestedSlots,
      inviteText: result.inviteText,
      agenda: result.agenda,
      model: result.model,
      promptTokens: result.promptTokens,
      completionTokens: result.completionTokens,
      durationMs: result.durationMs,
      persistId: result.persistId,
      totalDurationMs: Date.now() - t0,
    });
  } catch (e: any) {
    console.error("[api/interview/ai-suggest POST] error:", e);
    return NextResponse.json({
      ok: false,
      error: "internal_error",
      message: e?.message || String(e),
      totalDurationMs: Date.now() - t0,
    }, { status: 500 });
  }
}
