// AI Hunter · R1 Mapping 目标人选项 API (2026-09-02 M5 P4 R1)
// PATCH   /api/mapping/targets/[id]  改 name/currentRole/contact/note/status (状态机校验)
// DELETE  /api/mapping/targets/[id]  删 target (已 promote 的返 409, 防误删血缘)
// Body (PATCH): { name?, status?, note?, currentRole?, contact? }
// 权限: 任意登录用户
// 行为: 状态机校验 (untouched → contacted → interested → recommended/rejected)
//       illegal jump 返 400 invalid_transition
//       注: recommended 只能由 promote 端点设置 (本端点拒), 防绕过查重
//       promote 后的 target 不允许 DELETE (candidateId 已建立血缘, 必须先在 candidate 端断)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, authErrorResponse, requireMappingWrite } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VALID_STATUSES = ["untouched", "contacted", "interested", "rejected"] as const;
// recommended 故意不放在 PATCH 允许列表 — 必须经 promote

// 状态机: 单向 (untouched → contacted → interested), 任意非 recommended 态可跳 rejected
const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  untouched: ["contacted", "rejected"],
  contacted: ["interested", "rejected"],
  interested: ["rejected"],  // 拒绝可逆
  rejected: ["contacted"],    // 可重开
};

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  let user;
  try { user = requireUser(req); } catch (e) { const authErr = authErrorResponse(e); if (authErr) return NextResponse.json(authErr.body, { status: authErr.status }); throw e; }

  const targetId = params.id;
  let body: { name?: string; status?: string; note?: string; currentRole?: string; contact?: string; tags?: string[] };
  try { body = await req.json(); }
  catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }

  const current = await prisma.mappingTarget.findUnique({
    where: { id: targetId },
    include: { company: { select: { projectId: true } } },
  });
  if (!current) return NextResponse.json({ error: "target_not_found" }, { status: 404 });

  // M5 P4 #3 角色权限 (2026-09-02): 写权限校验
  try {
    await requireMappingWrite(user, current.company.projectId);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // 状态机校验
  if (body.status && body.status !== current.status) {
    if (!VALID_STATUSES.includes(body.status as any)) {
      return NextResponse.json(
        { error: "invalid_status", message: `无效状态: ${body.status}, 允许: ${VALID_STATUSES.join(",")}` },
        { status: 400 }
      );
    }
    const allowed = ALLOWED_TRANSITIONS[current.status] ?? [];
    if (!allowed.includes(body.status)) {
      return NextResponse.json(
        {
          error: "invalid_transition",
          message: `状态机非法跳转: ${current.status} → ${body.status}, 允许: ${allowed.join(",") || "终态 (请经 promote 走 recommended)"}`,
        },
        { status: 400 }
      );
    }
  }

  // 改 name 触发同公司下 (name, currentRole) 查重
  if (body.name !== undefined && body.name.trim() !== current.name) {
    const dup = await prisma.mappingTarget.findFirst({
      where: {
        companyId: current.companyId,
        name: body.name.trim(),
        currentRole: body.currentRole !== undefined ? (body.currentRole?.trim() || null) : current.currentRole,
        NOT: { id: targetId },
      },
    });
    if (dup) {
      return NextResponse.json(
        { error: "target_exists", message: `同公司下已存在该人选: ${body.name.trim()}` },
        { status: 409 }
      );
    }
  }

  const target = await prisma.mappingTarget.update({
    where: { id: targetId },
    data: {
      ...(body.name !== undefined && { name: body.name.trim() }),
      ...(body.status && { status: body.status }),
      ...(body.note !== undefined && { note: body.note?.trim() || null }),
      ...(body.currentRole !== undefined && { currentRole: body.currentRole?.trim() || null }),
      ...(body.contact !== undefined && { contact: body.contact?.trim() || null }),
      // M5 P4 R1 阶段三-4 (2026-09-03): 标签 JSON 数组字符串
      ...(body.tags !== undefined && { tags: Array.isArray(body.tags) ? JSON.stringify(body.tags) : null }),
    },
  });

  return NextResponse.json({ target });
}

export async function DELETE(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  let user;
  try { user = requireUser(req); } catch (e) { const authErr2 = authErrorResponse(e); if (authErr2) return NextResponse.json(authErr2.body, { status: authErr2.status }); throw e; }

  const targetId = params.id;
  const current = await prisma.mappingTarget.findUnique({
    where: { id: targetId },
    include: { company: { select: { projectId: true } } },
  });
  if (!current) return NextResponse.json({ error: "target_not_found" }, { status: 404 });

  // M5 P4 #3 角色权限 (2026-09-02): 写权限校验
  try {
    await requireMappingWrite(user, current.company.projectId);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // 已 promote 不允许删 (candidateId 已建立血缘)
  if (current.candidateId) {
    return NextResponse.json(
      { error: "already_promoted", message: `已 promote, candidateId=${current.candidateId}, 不可删 (请在 candidate 端断血缘)` },
      { status: 409 }
    );
  }

  await prisma.mappingTarget.delete({ where: { id: targetId } });
  return NextResponse.json({ ok: true, deleted: { targetId, name: current.name } });
}
