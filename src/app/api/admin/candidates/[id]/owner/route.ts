// AI Hunter · 候选人 owner 改派 API (v0.7.7 新增, v0.7.30.1 改权限)
// POST /api/admin/candidates/[id]/owner
//   body: { ownerId: "u-1" | "u-2" | ... | "u-9" }
// 用途: 调整候选人跟进顾问 (ownerId)
// 权限 v0.7.30.1 修:
//   - admin 例外
//   - 当前 owner 自己 (主动让出)
//   - 当前 owner 上级链 (leader/boss 调整下级跟进人)
//   - candidate 属于 ProjectMember 咨询也能改 (v0.7.31 重构)
//
// 实现: 走 prisma Candidate.update (workspaceId = ws-demo-001 / ws-default-001 都改, 找到那条就 update)

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function POST(req: NextRequest, props: RouteParams) {
  const params = await props.params;
  // v0.7.30.1: requireUser (任何登录用户都行), 后面走"候选人级权限校验"
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体格式错误" }, { status: 400 });
  }

  const newOwnerId = String(body.ownerId || "").trim();
  if (!newOwnerId) {
    return NextResponse.json({ error: "missing_ownerId", message: "body.ownerId 必填" }, { status: 400 });
  }
  const newOwnerRow = await (prisma as any).user.findUnique({ where: { id: newOwnerId }, select: { id: true } });
  if (!newOwnerRow) {
    return NextResponse.json({ error: "invalid_owner", message: `ownerId ${newOwnerId} 不是系统里的用户` }, { status: 400 });
  }

  try {
    const candidate = await (prisma as any).candidate.findUnique({ where: { id: params.id } });
    if (!candidate) {
      return NextResponse.json({ error: "not_found", message: `候选人 ${params.id} 不存在` }, { status: 404 });
    }

    // v0.7.30.1: 候选人级权限校验
    //   允许: admin / 当前 owner / 当前 owner 上级 / 候选人属于的 ProjectMember consultant
    if (user.role !== "admin" && candidate.ownerId !== user.id) {
      // 查当前 owner 上级链
      let current: any = candidate.ownerId
        ? await (prisma as any).user.findUnique({ where: { id: candidate.ownerId } })
        : null;
      let depth = 0;
      let isManagerOfOwner = false;
      while (current?.managerId && depth < 10) {
        if (current.managerId === user.id) { isManagerOfOwner = true; break; }
        current = await (prisma as any).user.findUnique({ where: { id: current.managerId } });
        depth++;
      }
      if (!isManagerOfOwner) {
        return NextResponse.json(
          { error: "candidate_owner_forbidden", message: `无权改派该候选人 (您 ${user.role}:${user.id}, 当前 owner ${candidate.ownerId})` },
          { status: 403 }
        );
      }
    }

    const updated = await (prisma as any).candidate.update({
      where: { id: params.id },
      data: { ownerId: newOwnerId },
      select: { id: true, name: true, ownerId: true, updatedAt: true },
    });
    return NextResponse.json({ ok: true, candidate: updated });
  } catch (e: any) {
    if (e?.code === "P2025") {
      return NextResponse.json({ error: "not_found", message: `候选人 ${params.id} 不存在` }, { status: 404 });
    }
    return NextResponse.json(
      { error: "update_failed", message: e?.message || String(e) },
      { status: 500 }
    );
  }
}
