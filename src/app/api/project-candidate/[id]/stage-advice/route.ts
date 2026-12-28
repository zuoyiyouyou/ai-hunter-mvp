// AI Hunter · v0.7.5x 智能 stage 推进 API
// GET /api/project-candidate/[id]/stage-advice
//   → 读 prisma 拿候选人 + 项目 + 沟通 + stageHistory → 调 LLM → 返建议
//
// 鉴权: requireUser (5 角色都可调, 不区分业务/管理)
// maxDuration: 30s (LLM 调用慢)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { getStageAdvice } from "@/lib/stage-advisor";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  // v0.7.5x.1: requireUser 抛 AuthError, 用 authErrorResponse 捕
  try {
    requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const pcId = params.id;

  // 1. 读 ProjectCandidate + Candidate + Project + Client
  let pc: any;
  try {
    pc = await prisma.projectCandidate.findUnique({
      where: { id: pcId },
      include: {
        candidate: true,
        project: { include: { client: true } },
      },
    });
  } catch (e: any) {
    console.error("[stage-advice API] prisma 失败:", e?.message);
    return NextResponse.json({ error: "数据库查询失败" }, { status: 500 });
  }

  if (!pc) {
    return NextResponse.json({ error: "ProjectCandidate 不存在" }, { status: 404 });
  }

  // 2. 读 Communication 最近 5 条
  let communications: any[] = [];
  try {
    communications = await prisma.communication.findMany({
      where: { candidateId: pc.candidateId },
      orderBy: { occurredAt: "desc" },
      take: 5,
    });
  } catch (e: any) {
    // Communication 表可能不存在, 不阻塞
    console.warn("[stage-advice API] Communication 查询失败 (表不存在?):", e?.message);
  }

  // 3. 读 stageHistory (从 ProjectCandidate.stageHistory 解析)
  let stageHistory: Array<{ stage: string; at: string; note?: string | null }> = [];
  try {
    const sh = pc.stageHistory;
    if (typeof sh === "string" && sh) {
      stageHistory = JSON.parse(sh);
    } else if (Array.isArray(sh)) {
      stageHistory = sh;
    }
  } catch (e: any) {
    console.warn("[stage-advice API] stageHistory 解析失败:", e?.message);
  }

  // 4. 调 LLM
  const advice = await getStageAdvice({
    projectCandidateId: pcId,
    candidateId: pc.candidateId,
    candidateSnapshot: {
      name: pc.candidate?.name || "未知",
      currentLevel: pc.candidate?.currentLevel ?? null,
      currentPosition: pc.candidate?.currentPosition ?? null,
      totalWorkYears: pc.candidate?.totalWorkYears ?? null,
      latestCompany: pc.candidate?.latestCompany ?? null,
      city: pc.candidate?.city ?? null,
    },
    projectSnapshot: {
      title: pc.project?.title || "未知项目",
      clientName: pc.project?.client?.name ?? null,
      industry: pc.project?.industry ?? null,
      jobFunction: pc.project?.jobFunction ?? null,
      priority: pc.project?.priority ?? null,
    },
    currentStage: pc.stage,
    recentCommunications: communications.map((c) => ({
      occurredAt: c.occurredAt?.toISOString?.() || new Date().toISOString(),
      type: c.type || "沟通",
      summary: c.summary || c.content || null,
      direction: c.direction || null,
    })),
    stageHistory,
    lastStageChangeAt: pc.updatedAt?.toISOString?.() || null,
  });

  // 5. 写训练日志 (无论建议是否显示, 都记录)
  // 异步写, 不阻塞响应
  if (advice.llmModel !== "rule-skip") {
    prisma.stageAdviceLog
      .create({
        data: {
          projectCandidateId: pcId,
          candidateId: pc.candidateId,
          currentStage: pc.stage,
          suggestedStage: advice.nextStage || "null",
          reason: advice.reason,
          confidence: advice.confidence,
          alert: advice.alert,
          hrDecision: null,
          hrDecisionAt: null,
          finalStage: null,
          llmModel: advice.llmModel,
          llmLatencyMs: advice.llmLatencyMs,
          llmTokensInput: advice.llmTokensInput,
          llmTokensOutput: advice.llmTokensOutput,
        },
      })
      .catch((e: any) => console.error("[stage-advice API] 写 StageAdviceLog 失败:", e?.message));
  }

  return NextResponse.json(advice);
}
