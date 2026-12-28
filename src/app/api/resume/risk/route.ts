// AI Hunter 简历风险分析 API (D1 工具 #22)
// POST /api/resume/risk
// 入参: { text: string, candidateId?: string }
// 出参: { ok: true, candidateId, analysis: {overallRisk, risks, redFlags, confidence}, originalLength, model, durationMs, totalDurationMs, by }
//
// 用途: 猎头公司给客户发简历前,先跑风险分析,过滤高风险
// 鉴权: admin (跟 D1 #2 ingest / D1 #11 redact 一样,用 x-user-id: u-9)
//
// 关键约束:
//   - text 长度上限 15000 字符
//   - 走 MiniMax-M3 LLM (2 key failover, temperature 0.2 低温度稳定输出)
//   - 5 大风险维度: time_gap / level_conflict / company_suspicious / education_fake / skill_overstated
//   - 实时调用, 无持久化

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
import { analyzeResumeRisk, MAX_INPUT_CHARS } from "@/lib/resume-risk-analyzer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// 60s timeout - 简历一般 < 3000 字, 兜底给 60s 应对 M3 reasoning 慢
export const maxDuration = 60;

// ============== 入口 ==============

export async function POST(req: NextRequest) {
  const t0 = Date.now();

  // ===== 1. 鉴权 (admin only) =====
  let user;
  try {
    user = requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // ===== 2. 解析 body =====
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "invalid_json", message: "请求体不是合法 JSON" },
      { status: 400 }
    );
  }

  // ===== 3. 入参校验 =====
  const text = body?.text;
  if (typeof text !== "string") {
    return NextResponse.json(
      { ok: false, error: "missing_text", message: "缺少 text 字段或不是字符串" },
      { status: 400 }
    );
  }
  if (text.trim().length === 0) {
    return NextResponse.json(
      { ok: false, error: "empty_text", message: "text 不能为空" },
      { status: 400 }
    );
  }
  if (text.length > MAX_INPUT_CHARS) {
    return NextResponse.json(
      {
        ok: false,
        error: "text_too_long",
        message: `text 不能超过 ${MAX_INPUT_CHARS} 字符 (当前 ${text.length})`,
      },
      { status: 413 }
    );
  }

  const candidateId = typeof body?.candidateId === "string" ? body.candidateId : undefined;

  // ===== 4. 调用风险分析 =====
  try {
    const result = await analyzeResumeRisk(text);

    return NextResponse.json({
      ok: true,
      candidateId: candidateId ?? null,
      analysis: result.analysis,
      originalLength: result.originalLength,
      model: result.model,
      durationMs: result.durationMs,
      totalDurationMs: Date.now() - t0,
      by: user.id,
    });
  } catch (err: any) {
    console.error("[api/resume/risk] error:", err);
    return NextResponse.json(
      {
        ok: false,
        error: "risk_analysis_failed",
        message: err?.message || "简历风险分析失败",
        totalDurationMs: Date.now() - t0,
      },
      { status: 500 }
    );
  }
}

export async function GET() {
  return NextResponse.json({
    ok: true,
    name: "AI Hunter 简历风险分析",
    version: "0.1.0",
    inputSchema: {
      text: `string (简历文本, 必填, 上限 ${MAX_INPUT_CHARS} 字符)`,
      candidateId: "string? (候选人 ID, 可选, 便于审计/追踪)",
    },
    outputSchema: {
      ok: "boolean",
      analysis: {
        overallRisk: "low|medium|high (整体风险 = 最高单项 severity)",
        risks: "Array<{category, description, evidence, severity, suggestedAction}>",
        redFlags: "Array<string> (severity=high 的简短描述, 供 UI 红条展示)",
        confidence: "number 0-1 (LLM 自评: 简历信息量越充足, 置信度越高)",
      },
    },
    riskCategories: [
      "time_gap - 时间断层 (相邻工作/教育间隔 > 6 个月)",
      "level_conflict - 职级矛盾 (经验年限 vs 职级 不匹配)",
      "company_suspicious - 公司存疑 (搜不到/已注销/刚成立)",
      "education_fake - 学历造假 (学校不正规/起止时间矛盾)",
      "skill_overstated - 技能过度 (2 年内精通 Kubernetes 等高难度技能)",
    ],
    auth: "HMAC session cookie ai-hunter-session + admin 角色 (生产不接受 x-user-id 头)",
  });
}
