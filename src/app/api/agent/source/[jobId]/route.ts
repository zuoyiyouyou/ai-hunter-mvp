// AI Hunter · M4 阶段一: 寻源任务进度查询 API
//
// GET /api/agent/source/[jobId]
//   → 查 SourcingJob 进度 (in-memory, 1h TTL)
//   鉴权: advisor+ (跟 POST 一致)
//
// 设计:
//   1. **轮询用** — 前端每 2s 调一次, UI 显示实时进度
//   2. **完成后返 result** — done 状态返完整 items 数组
//   3. **过期 404** — job 1h 后清, 返 not_found

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { getSourcingJob } from "@/lib/sourcing-agent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, props: { params: Promise<{ jobId: string }> }) {
  const params = await props.params;
  // 鉴权
  try {
    requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const job = getSourcingJob(params.jobId);
  if (!job) {
    return NextResponse.json({
      ok: false,
      error: "job_not_found",
      message: `任务 ${params.jobId} 不存在或已过期 (1h TTL)`,
    }, { status: 404 });
  }

  return NextResponse.json({
    ok: true,
    job: {
      jobId: job.jobId,
      projectId: job.projectId,
      platform: job.platform,
      status: job.status,
      total: job.total,
      processed: job.processed,
      imported: job.imported,
      duplicates: job.duplicates,
      skipped: job.skipped,
      failed: job.failed,
      currentName: job.currentName,
      startedAt: job.startedAt,
      updatedAt: job.updatedAt,
      finishedAt: job.finishedAt,
      // 完成后才返 result
      result: job.status === "done" ? job.result : undefined,
      error: job.error,
    },
  });
}
