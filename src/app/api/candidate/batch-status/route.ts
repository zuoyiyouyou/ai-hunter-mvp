// AI Hunter · M5 P4 P3 列表批量 (2026-09-02 维护者 22:45 继续)
// POST /api/candidate/batch-status
// Body: { candidateIds: string[], status: 'active'|'passive'|'interviewing'|'offered'|'placed'|'archived' }
// 返: { ok, updated, failed }
// 鉴权: requireUser + checkProjectMemberOrEditor (advisor 只能改自己 scope 内 candidate)
// 行为: 批量更新 status, 同时写 audit 字段 (updatedAt 自动), 不写 stageEvent (Candidate 状态机不同于 ProjectCandidate)

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse, getScopedUserIds } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VALID_STATUSES = ["active", "passive", "interviewing", "offered", "placed", "archived"] as const;

export async function POST(req: NextRequest) {
  let user;
  try { user = requireUser(req); } catch (e) { const authErr = authErrorResponse(e); if (authErr) return NextResponse.json(authErr.body, { status: authErr.status }); throw e; }

  let body: { candidateIds?: string[]; status?: string };
  try { body = await req.json(); }
  catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }

  const candidateIds = Array.isArray(body.candidateIds) ? body.candidateIds.filter((id) => typeof id === "string" && id.length > 0) : [];
  const status = String(body.status || "").trim();

  if (candidateIds.length === 0) {
    return NextResponse.json({ error: "candidateIds_empty", message: "请至少选择 1 个候选人" }, { status: 400 });
  }
  if (candidateIds.length > 200) {
    return NextResponse.json({ error: "too_many", message: "单次最多批量 200 个候选人" }, { status: 400 });
  }
  if (!VALID_STATUSES.includes(status as any)) {
    return NextResponse.json({
      error: "invalid_status",
      message: `status 必须是 ${VALID_STATUSES.join("/")} 之一, 收到: ${status}`,
    }, { status: 400 });
  }

  try {
    // 范围限制: advisor/leader/boss 只能改自己 scope 内 candidate; admin/finance 全改
    const scopedIds = await getScopedUserIds(user.id);
    const where: any = { id: { in: candidateIds } };
    if (scopedIds) {
      where.ownerId = { in: scopedIds };
    }

    // 一次 updateMany (in 操作) — 高效, 不需要先 select 再 update
    const result = await prisma.candidate.updateMany({
      where,
      data: { status },
    });

    return NextResponse.json({
      ok: true,
      requested: candidateIds.length,
      updated: result.count,
      // 失败数 = 请求数 - 实际更新数 (可能因为 scope 限制)
      failed: candidateIds.length - result.count,
      status,
    });
  } catch (e: any) {
    console.error("[api/candidate/batch-status] 失败:", e);
    return NextResponse.json(
      { error: "internal_error", message: "服务器内部错误, 请稍后重试; 详情见服务端日志" },
      { status: 500 }
    );
  }
}
