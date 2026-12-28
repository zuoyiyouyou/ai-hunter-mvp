// AI Hunter · M4-2 打招呼 + 邀约话术 API (2026-08-04 维护者拍板, M5 Day 1 改造)
//   M5 重构: 走 withAgent wrapper
//   关联: lib/agents/greet.ts (注册 agent), lib/with-agent.ts (route wrapper)

import { NextRequest, NextResponse } from "next/server";
import { withDualAuth } from "@/lib/with-auth";
import { withAgent, withAgentMeta } from "@/lib/with-agent";
import { apiError } from "@/lib/api-errors";
import { getOrGenTraceId } from "@/lib/trace-id";
import { prisma } from "@/lib/prisma";
import "@/lib/agents/greet";  // 触发 registerAgent(greetAgent) 顶层副作用

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;  // 4 个 LLM 顺序调用, 每个 30-60s + 缓冲

// GET 双模式:
//   - 无 candidateId → 走 withAgentMeta (统一元信息)
//   - 有 candidateId → 走双鉴权 + db 查 (原 route 保留的 "拉候选人最新 edited 招呼" 逻辑)
async function handleGreetMeta(req: NextRequest) {
  const url = new URL(req.url);
  const candidateId = url.searchParams.get("candidateId");
  const traceId = getOrGenTraceId(req);

  if (!candidateId) {
    // 走统一元信息
    return withAgentMeta("greet", {
      auth: "dual",
      features: [
        "AI 输出: 候选人分级 (P0/P1/P2) + 微信邀约话术 (≤ 200 字) + Boss 招呼话术 (≤ 100 字) + boss-cli 命令",
        "人工编辑: 前端 form 改文案 + 改候选人画像 (age/degree/city/salary/keywords), 改完保存到 Communication",
        "boss-cli 命令: greet-templates set + criteria + dry-run + send 4 个命令, 老板复制去 mac 终端跑",
        "审计: Communication type=ai_greet, content 含 LLM 原文 + 人工编辑版本 + 操作人",
        "回执: 飞书 P1 卡片 (含 LLM 原文 + 编辑页链接 + 复制命令按钮)",
        "Phase 1: 老板手动跑 boss-cli 复制 (不真发, 不消耗打招呼次数)",
        "mac 端 wrapper: GET ?candidateId=xxx 拿候选人最新 edited 文案 (含 job + criteria + bossText + inviteText)",
      ],
      inputs: {
        candidateId: "必填, 候选人 ID (POST) / 可选 (GET, 用于 wrapper 拉最新 edited)",
        projectId: "可选, 关联项目 ID (用于 JD 上下文, 不传走 P1 保守分级)",
        editorId: "可选, 老板 User.id (传了则 edited 字段有效, 持久化审计)",
        editedBossText: "可选, 老板编辑后 boss 端文案 (≤ 100 字)",
        editedInviteText: "可选, 老板编辑后微信端文案 (≤ 200 字)",
        editedJobKeyword: "可选, 老板编辑后岗位关键字 (boss-cli 用)",
        editedCriteria: "可选, 老板编辑后候选人画像 {age, degree, city, salary, keywords}",
        source: "可选, 触发场景 (kanban / candidate_detail / feishu_im / manual)",
      },
    })(req);
  }

  // 有 candidateId → 拉候选人最新 edited 招呼 (mac 端 wrapper 用)
  const candidate = await prisma.candidate.findUnique({
    where: { id: candidateId },
    select: { id: true, name: true },
  }).catch(() => null);
  if (!candidate) {
    return apiError("not_found_error", "candidate_not_found", `候选人 ${candidateId} 不存在`, 404, undefined, traceId);
  }

  const latestAudit = await prisma.communication.findFirst({
    where: { candidateId, type: "ai_greet" },
    orderBy: { id: "desc" },
    select: { id: true, subject: true, content: true, occurredAt: true },
  }).catch(() => null);

  if (!latestAudit) {
    return apiError("not_found_error", "no_audit", `候选人 ${candidateId} 还没有 ai_greet 审计记录, 请先在 lh 端生成话术`, 404, undefined, traceId);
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
    jobKeyword: parsed.editedJobKeyword || parsed.llmBossCliCommand?.match(/greet-templates set\s+(\S+)/)?.[1] || "",
    bossText: parsed.editedBossText || parsed.llmBossText || "",
    inviteText: parsed.editedInviteText || parsed.llmInviteText || "",
    criteria: parsed.editedCriteria || {},
    tier: parsed.llmTier || "P2",
    editedBy: parsed.editedBy || null,
    source: parsed.source || "manual",
  });
}

export const GET = withDualAuth(handleGreetMeta);

// POST 调度 agent
export const POST = withAgent("greet", { auth: "dual" });
