// AI Hunter · 单条客户联系记录 API (2026-12-28 品聘借鉴 · 客户模块)
// DELETE /api/advisor/clients/[id]/contact-logs/[logId]  删除联系记录
// 可删: 记录创建人 / 客户维护人 / admin; 鉴权: session + workspace 隔离 + 对该客户有权限

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkClientMaintainer, authErrorResponse } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = Promise<{ id: string; logId: string }>;

export async function DELETE(req: NextRequest, props: { params: Params }) {
  const params = await props.params;
  try {
    const clientId = decodeURIComponent(params.id);
    const guard = await checkClientMaintainer(req, clientId);
    if (!guard.allowed) {
      return NextResponse.json(
        { ok: false, error: "forbidden", message: guard.reason || "无权访问该客户" },
        { status: 403 },
      );
    }
    const workspaceId = await resolveDefaultWorkspaceId();
    if (!guard.client || guard.client.workspaceId !== workspaceId) {
      return NextResponse.json(
        { ok: false, error: "client_not_found", message: "客户不存在" },
        { status: 404 },
      );
    }

    const logId = decodeURIComponent(params.logId);
    const log = await (prisma as any).clientContactLog.findUnique({ where: { id: logId } });
    if (!log || log.clientId !== clientId || log.workspaceId !== workspaceId) {
      return NextResponse.json(
        { ok: false, error: "log_not_found", message: "联系记录不存在" },
        { status: 404 },
      );
    }

    const canDelete =
      log.createdById === guard.user.id ||
      guard.client.maintainerId === guard.user.id ||
      guard.user.role === "admin";
    if (!canDelete) {
      return NextResponse.json(
        { ok: false, error: "forbidden", message: "只能删除自己创建的记录" },
        { status: 403 },
      );
    }

    await (prisma as any).clientContactLog.delete({ where: { id: logId } });
    return NextResponse.json({ ok: true, deletedId: logId });
  } catch (e: any) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json({ ok: false, ...r.body }, { status: r.status });
    return NextResponse.json(
      { ok: false, error: "delete_failed", message: e?.message || String(e) },
      { status: 500 },
    );
  }
}
