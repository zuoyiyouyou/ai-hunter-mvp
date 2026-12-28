// AI Hunter · M4-3 自动跟进 API (2026-08-05 维护者拍板, M5 Day 1 改造)
//   M5 重构: 走 withAgent wrapper
//   关联: lib/agents/followup.ts (注册 agent), lib/with-agent.ts (route wrapper)

import { NextRequest, NextResponse } from "next/server";
import { withDualAuth } from "@/lib/with-auth";
import { withAgent, withAgentMeta } from "@/lib/with-agent";
import { apiError } from "@/lib/api-errors";
import { getOrGenTraceId } from "@/lib/trace-id";
import { prisma } from "@/lib/prisma";
import "@/lib/agents/followup";  // 触发 registerAgent(followupAgent) 顶层副作用

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;  // 4 个 LLM 顺序调用, 每个 30-60s + 缓冲

// GET 双模式:
//   - 无 candidateId → 走 withAgentMeta (统一元信息)
//   - 有 candidateId → 走双鉴权 + db 查 (原 route 保留的 "拉候选人最新 edited 跟进" 逻辑)
async function handleFollowupMeta(req: NextRequest) {
  const url = new URL(req.url);
  const candidateId = url.searchParams.get("candidateId");
  const traceId = getOrGenTraceId(req);

  if (!candidateId) {
    return withAgentMeta("followup", {
      auth: "dual",
      features: [
        "AI 输出: 跟进策略 (7 选 1) + 跟进话术 (≤ 200 字) + 跟进时机 (5 档) + boss-cli send 命令",
        "7 种跟进策略: answer_question / push_resume / schedule_interview / share_jd / soft_followup / address_concern / stop_followup",
        "5 档跟进时机: immediate / 3days / 7days / 14days / stop",
        "人工编辑: 前端 form 改文案 + 改策略 + 改时机, 改完保存到 Communication",
        "审计: Communication type=ai_followup, content 含 LLM 原文 + 人工编辑版本 + 操作人",
        "回执: 飞书 P1 卡片 (含 LLM 原文 + 编辑页链接 + 复制命令按钮)",
        "mac 端 wrapper: GET ?candidateId=xxx 拿候选人最新 edited 文案 (含 strategy + timing + send 命令)",
      ],
      inputs: {
        candidateId: "必填, 候选人 ID (POST) / 可选 (GET, 用于 wrapper 拉最新 edited)",
        projectId: "可选, 关联项目 ID (用于 JD 上下文, 不传走 P1 保守分级)",
        editorId: "可选, 老板 User.id (传了则 edited 字段有效, 持久化审计)",
        editedFollowupText: "可选, 老板编辑后跟进话术 (≤ 200 字)",
        editedStrategy: "可选, 老板编辑后跟进策略 (覆盖 LLM 输出)",
        editedTiming: "可选, 老板编辑后跟进时机 (覆盖 LLM 输出)",
        source: "可选, 触发场景 (kanban / candidate_detail / feishu_im / manual)",
      },
    })(req);
  }

  // 有 candidateId → 拉候选人最新 edited 跟进 (mac 端 wrapper 用)
  const candidate = await prisma.candidate.findUnique({
    where: { id: candidateId },
    select: { id: true, name: true },
  }).catch(() => null);
  if (!candidate) {
    return apiError("not_found_error", "candidate_not_found", `候选人 ${candidateId} 不存在`, 404, undefined, traceId);
  }

  const latestAudit = await prisma.communication.findFirst({
    where: { candidateId, type: "ai_followup" },
    orderBy: { id: "desc" },
    select: { id: true, subject: true, content: true, occurredAt: true },
  }).catch(() => null);

  if (!latestAudit) {
    return apiError("not_found_error", "no_audit", `候选人 ${candidateId} 还没有 ai_followup 审计记录, 请先在 lh 端生成跟进话术`, 404, undefined, traceId);
  }

  let parsed: any = {};
  try { parsed = JSON.parse(latestAudit.content); } catch {}

  return NextResponse.json({
    ok: true,
    candidate: { id: candidate.id, name: candidate.name },
    audit: {
      id: latestAudit.id,
      subject: latestAudit.subject,
      occurredAt: latestAudit.occurredAt.toISOString(),
    },
    strategy: parsed.editedStrategy || parsed.llmStrategy || "soft_followup",
    timing: parsed.editedTiming || parsed.llmTiming || "3days",
    followupText: parsed.editedFollowupText || parsed.llmFollowupText || "",
    reason: parsed.llmReason || "",
    bossSendCommand: parsed.llmBossSendCommand || "",
    editedBy: parsed.editedBy || null,
    source: parsed.source || "manual",
  });
}

export const GET = withDualAuth(handleFollowupMeta);

// POST 调度 agent
export const POST = withAgent("followup", { auth: "dual" });
