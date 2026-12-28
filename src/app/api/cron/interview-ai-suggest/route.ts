// AI Hunter · P1-7 飞书 AI 智能面试安排 cron (M3 阶段三, 2026-08-04)
//
// POST /api/cron/interview-ai-suggest
//   → 给所有 interviewing 阶段的候选人批量跑 AI 推荐, 写 Communication 审计
//   → 返 summary: { total, ok, failed, durationMs, results: [...] }
//
// 鉴权: X-Cron-Secret (跟 D1 #9 CalDAV 一致, 走 cron daemon 不需要 user cookie)
// 限流: max 50 候选人/次 (避免 LLM 配额爆)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { generateAiInterviewSuggest } from "@/lib/interview-ai";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300; // 批量 LLM 慢, 300s 兜底 (5min)

const BATCH_LIMIT = 50;

export async function POST(req: NextRequest) {
  const t0 = Date.now();

  // 1. 鉴权: X-Cron-Secret
  const secret = req.headers.get("x-cron-secret");
  const expectedSecret = process.env.CRON_SECRET || "";
  if (!expectedSecret) {
    return NextResponse.json({ ok: false, error: "cron_secret_not_configured", message: "CRON_SECRET env 未设置, 拒绝访问" }, { status: 503 });
  }
  if (!secret || secret !== expectedSecret) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  // 2. 拉 interviewing 阶段的候选人
  const projectCandidates = await prisma.projectCandidate.findMany({
    where: {
      stage: "interviewing",
    },
    select: {
      id: true,
      candidateId: true,
      projectId: true,
    },
    take: BATCH_LIMIT,
    orderBy: { updatedAt: "desc" },
  }).catch((e) => {
    console.error("[cron/interview-ai-suggest] findMany failed:", e);
    return [];
  });

  if (projectCandidates.length === 0) {
    return NextResponse.json({
      ok: true,
      total: 0,
      okCount: 0,
      failedCount: 0,
      message: "无 interviewing 阶段候选人",
      durationMs: Date.now() - t0,
    });
  }

  // 3. 逐个调 AI 推荐 (并发限速, 3 个一批)
  const results: Array<{
    pcId: string;
    candidateId: string;
    projectId: string;
    ok: boolean;
    persistId?: string;
    error?: string;
    durationMs: number;
  }> = [];

  const BATCH_SIZE = 3;
  for (let i = 0; i < projectCandidates.length; i += BATCH_SIZE) {
    const batch = projectCandidates.slice(i, i + BATCH_SIZE);
    const batchResults = await Promise.all(
      batch.map(async (pc) => {
        const t1 = Date.now();
        try {
          const r = await generateAiInterviewSuggest({
            candidateId: pc.candidateId,
            projectId: pc.projectId || undefined,
          });
          return {
            pcId: pc.id,
            candidateId: pc.candidateId,
            projectId: pc.projectId,
            ok: r.ok,
            persistId: r.persistId || undefined,
            error: r.ok ? undefined : r.error,
            durationMs: Date.now() - t1,
          };
        } catch (e: any) {
          return {
            pcId: pc.id,
            candidateId: pc.candidateId,
            projectId: pc.projectId,
            ok: false,
            error: e?.message || "unknown",
            durationMs: Date.now() - t1,
          };
        }
      })
    );
    results.push(...batchResults);
  }

  const okCount = results.filter((r) => r.ok).length;
  const failedCount = results.length - okCount;

  return NextResponse.json({
    ok: true,
    total: results.length,
    okCount,
    failedCount,
    results: results.slice(0, 20), // 只返前 20 条详情, 避免响应过大
    summary: results.length > 20 ? `(展示前 20 条, 总 ${results.length})` : undefined,
    durationMs: Date.now() - t0,
  });
}

export async function GET() {
  return NextResponse.json({
    ok: true,
    name: "P1-7 飞书 AI 智能面试安排 cron",
    description: "批量给 interviewing 阶段候选人跑 AI 推荐, 写 Communication 审计",
    auth: "X-Cron-Secret header (跟 D1 #9 CalDAV 一致)",
    batch: {
      size: BATCH_LIMIT,
      concurrency: 3,
      maxDurationSeconds: 300,
    },
    trigger: "POST 走 systemd timer (类似 P1-8 入职跟进, 每日 09:00 跑)",
  });
}
