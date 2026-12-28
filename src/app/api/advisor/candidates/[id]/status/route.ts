// AI Hunter · 候选人状态机 toggle (v0.7.28 新增, OA 字段对齐 路线 A Day 2)
// PATCH /api/advisor/candidates/[id]/status
// Body: { status: "active"|"passive"|"interviewing"|"offered"|"placed"|"archived" }
//
// 鉴权: 任何已登录用户 (requireUser, 5 角色都允许)
// 业务规则:
//   - 6 状态枚举校验
//   - 候选人存在
//   - placed 状态记录 updatedAt, 用于将来 "实际入职汇总" 报表

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VALID_STATUSES = ["active", "passive", "interviewing", "offered", "placed", "archived"] as const;
type CandidateStatus = typeof VALID_STATUSES[number];

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const candidateId = decodeURIComponent(params.id);

  let body: { status?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }
  const status = body.status as CandidateStatus;
  if (!VALID_STATUSES.includes(status)) {
    return NextResponse.json(
      {
        ok: false,
        error: "invalid_status",
        message: `status 必须是以下之一: ${VALID_STATUSES.join(", ")}`,
      },
      { status: 400 }
    );
  }

  // 验候选人存在
  const exists = await (prisma as any).candidate.findUnique({
    where: { id: candidateId },
    select: { id: true, status: true },
  });
  if (!exists) {
    return NextResponse.json({ ok: false, error: "candidate_not_found" }, { status: 404 });
  }

  // 改 status
  const updated = await (prisma as any).candidate.update({
    where: { id: candidateId },
    data: { status },
    select: { id: true, status: true, updatedAt: true },
  });

  return NextResponse.json({
    ok: true,
    candidate: {
      id: updated.id,
      status: updated.status,
      updatedAt: updated.updatedAt,
    },
    previous: { status: exists.status },
  });
}
