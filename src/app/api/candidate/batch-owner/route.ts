// AI Hunter · M5 P4 P3 列表批量 (2026-09-03 维护者继续) — 批量改拥有者
// POST /api/candidate/batch-owner
// Body: { candidateIds: string[], newOwnerId: string }
// 返: { ok, requested, updated, failed, newOwnerId }
// 鉴权: requireUser + getScopedUserIds (advisor/leader/boss 只能改自己 scope 内 candidate; admin/finance 全改)
// 行为: updateMany 改 ownerId, 校验 newOwnerId 真实存在 (避免 FK violation)
//
// 设计: 跟 batch-status 一样, 一次 updateMany (in 操作) 高效, 失败数 = 请求数 - 实际更新数 (scope 限制 + newOwnerId 不存在)

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse, getScopedUserIds } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let user;
  try { user = requireUser(req); } catch (e) { const authErr = authErrorResponse(e); if (authErr) return NextResponse.json(authErr.body, { status: authErr.status }); throw e; }

  let body: { candidateIds?: string[]; newOwnerId?: string };
  try { body = await req.json(); }
  catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }

  const candidateIds = Array.isArray(body.candidateIds) ? body.candidateIds.filter((id) => typeof id === "string" && id.length > 0) : [];
  const newOwnerId = String(body.newOwnerId || "").trim();

  if (candidateIds.length === 0) {
    return NextResponse.json({ error: "candidateIds_empty", message: "请至少选择 1 个候选人" }, { status: 400 });
  }
  if (candidateIds.length > 200) {
    return NextResponse.json({ error: "too_many", message: "单次最多批量 200 个候选人" }, { status: 400 });
  }
  if (!newOwnerId) {
    return NextResponse.json({ error: "newOwnerId_required", message: "请选择新拥有者" }, { status: 400 });
  }

  try {
    // 校验 newOwnerId 真实存在 (避免 FK violation)
    const newOwner = await prisma.user.findUnique({
      where: { id: newOwnerId },
      select: { id: true, name: true, role: true },
    });
    if (!newOwner) {
      return NextResponse.json(
        { error: "newOwner_not_found", message: `新拥有者 ${newOwnerId} 不存在` },
        { status: 404 }
      );
    }

    // 范围限制: advisor/leader/boss 只能改自己 scope 内 candidate
    const scopedIds = await getScopedUserIds(user.id);
    const where: any = { id: { in: candidateIds } };
    if (scopedIds) {
      where.ownerId = { in: scopedIds };
    }

    const result = await prisma.candidate.updateMany({
      where,
      data: { ownerId: newOwnerId },
    });

    return NextResponse.json({
      ok: true,
      requested: candidateIds.length,
      updated: result.count,
      failed: candidateIds.length - result.count,
      newOwnerId,
      newOwnerName: newOwner.name,
    });
  } catch (e: any) {
    console.error("[api/candidate/batch-owner] 失败:", e);
    return NextResponse.json(
      { error: "internal_error", message: "服务器内部错误, 请稍后重试; 详情见服务端日志" },
      { status: 500 }
    );
  }
}
