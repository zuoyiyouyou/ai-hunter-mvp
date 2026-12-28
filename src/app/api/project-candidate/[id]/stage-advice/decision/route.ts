// AI Hunter · v0.7.5x.1 智能 stage 推进建议决策 API
// POST /api/project-candidate/[id]/stage-advice/decision
//   body: { decision: "accepted" | "rejected", reasonCode?, reason?, finalStage? }
//   → 找最近 5 分钟内这条 pc 的、未决的 StageAdviceLog
//   → 更新 hrDecision + hrDecisionAt + hrDecisionReason + hrDecisionReasonCode + finalStage
//
// 鉴权: requireUser + checkProjectMemberOrEditor (跟 PATCH stage 保持一致)
// 训练数据价值:
//   - 6 个月后 fine-tune 时, reject reason 是 reward signal
//   - 帮模型学会 "什么时候不该建议" (e.g. 60% 拒绝 = 候选人没准备好 → 调整建议阈值)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, checkProjectMemberOrEditor, authErrorResponse } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// v0.7.5x.1: 6 预设 reason code + other
// 设计原则: 覆盖 HR 拒绝 AI 建议的 80% 场景, 其他走自由输入
const VALID_REASON_CODES = new Set([
  "candidate_not_ready",  // 候选人还没准备好 (时机不到 / 需要更多沟通)
  "mismatch_skill",       // 技能/资历不匹配 (overqualified/underqualified)
  "location_issue",       // 城市/地点/远程问题
  "comp_mismatch",        // 薪资/期权/福利不匹配
  "client_changed",       // 客户/项目需求变化/暂停/取消
  "candidate_declined",   // 候选人主动拒绝 (其他原因)
  "other",                // 其他 (必须填 reason 自由输入)
]);

// 只在 sourced / interview 阶段建议推进, 其余 stage 不会产生 advice log
// 但 decision 端点不严格限制, 允许前端任意 stage 提交 (防漏报)

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  // 1. 鉴权
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const pcId = params.id;

  // 2. 解析 body
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "invalid_json", message: "请求体格式错误" },
      { status: 400 }
    );
  }

  const decision = String(body.decision || "").trim();
  if (decision !== "accepted" && decision !== "rejected") {
    return NextResponse.json(
      { error: "invalid_decision", message: "decision 必须是 'accepted' 或 'rejected'" },
      { status: 400 }
    );
  }

  const reasonCode = body.reasonCode ? String(body.reasonCode).trim() : "";
  const reason = body.reason ? String(body.reason).trim().slice(0, 200) : "";
  const finalStage = body.finalStage ? String(body.finalStage).trim() : "";

  // 3. rejected 时校验 reasonCode
  if (decision === "rejected") {
    if (!reasonCode) {
      return NextResponse.json(
        { error: "missing_reason_code", message: "拒绝时必须填 reasonCode" },
        { status: 400 }
      );
    }
    if (!VALID_REASON_CODES.has(reasonCode)) {
      return NextResponse.json(
        { error: "invalid_reason_code", message: `reasonCode 必须是 ${Array.from(VALID_REASON_CODES).join(",")} 之一, 收到: ${reasonCode}` },
        { status: 400 }
      );
    }
    if (reasonCode === "other" && !reason) {
      return NextResponse.json(
        { error: "missing_reason_text", message: "reasonCode=other 时必须填 reason 自由输入" },
        { status: 400 }
      );
    }
  }

  // 4. 查 ProjectCandidate 拿 projectId (用于权限校验)
  let pc: any;
  try {
    pc = await (prisma as any).projectCandidate.findUnique({
      where: { id: pcId },
      select: { id: true, projectId: true, stage: true },
    });
  } catch (e: any) {
    console.error("[stage-advice decision] 查 ProjectCandidate 失败:", e?.message);
    return NextResponse.json({ error: "数据库查询失败" }, { status: 500 });
  }
  if (!pc) {
    return NextResponse.json(
      { error: "not_found", message: `ProjectCandidate ${pcId} 不存在` },
      { status: 404 }
    );
  }

  // 5. 项目级权限校验
  try {
    const access = await checkProjectMemberOrEditor(req, pc.projectId);
    if (!access.allowed) {
      return NextResponse.json(
        { error: "project_forbidden", message: access.reason || `无权操作项目 ${pc.projectId}` },
        { status: 403 }
      );
    }
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // 6. 找最近 5 分钟内未决的 StageAdviceLog
  // 防御: 防止 5 分钟内多次 advice 时取错条
  //   - 按 createdAt DESC 拿最新一条
  //   - WHERE hrDecision IS NULL 限定未决
  //   - 5 分钟窗口防 stale (加载慢 / 切 tab)
  const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000);
  const targetLog = await (prisma as any).stageAdviceLog.findFirst({
    where: {
      projectCandidateId: pcId,
      hrDecision: null,
      createdAt: { gte: fiveMinAgo },
    },
    orderBy: { createdAt: "desc" },
  });

  if (!targetLog) {
    // 兜底: 没找到未决 advice log, 创一条 "decision-only" 记录
    //   场景: 客户端建议过期被 dismissed, HR 又手动点接受/拒绝
    //   仍然保留训练数据 (只是 reason / confidence 字段是 "N/A")
    try {
      const newLog = await (prisma as any).stageAdviceLog.create({
        data: {
          projectCandidateId: pcId,
          candidateId: pc.candidateId || "unknown",
          currentStage: pc.stage,
          suggestedStage: "null",  // 没有 advice, 只记 decision
          reason: "decision-only (advice log expired or never created)",
          confidence: 0,
          alert: null,
          hrDecision: decision,
          hrDecisionAt: new Date(),
          finalStage: finalStage || null,
          hrDecisionReasonCode: decision === "rejected" ? reasonCode : null,
          hrDecisionReason: decision === "rejected" ? reason : null,
          llmModel: "no-advice",
          llmLatencyMs: 0,
          llmTokensInput: 0,
          llmTokensOutput: 0,
        },
      });
      return NextResponse.json({
        ok: true,
        log: newLog,
        mode: "decision-only",
        message: "未找到未决 advice log, 已创建 decision-only 记录",
      });
    } catch (e: any) {
      console.error("[stage-advice decision] 创建 decision-only log 失败:", e?.message);
      return NextResponse.json({ error: "log_create_failed", message: e?.message }, { status: 500 });
    }
  }

  // 7. 更新 StageAdviceLog
  try {
    const updated = await (prisma as any).stageAdviceLog.update({
      where: { id: targetLog.id },
      data: {
        hrDecision: decision,
        hrDecisionAt: new Date(),
        finalStage: decision === "accepted" ? (finalStage || targetLog.suggestedStage) : null,
        hrDecisionReasonCode: decision === "rejected" ? reasonCode : null,
        hrDecisionReason: decision === "rejected" ? reason : null,
      },
    });
    return NextResponse.json({ ok: true, log: updated, mode: "matched" });
  } catch (e: any) {
    console.error("[stage-advice decision] 更新 StageAdviceLog 失败:", e?.message);
    return NextResponse.json(
      { error: "update_failed", message: e?.message || String(e) },
      { status: 500 }
    );
  }
}
