// AI Hunter · Project PATCH API (v0.7.7.6 新增, v0.7.30.1 改权限)
// PATCH /api/admin/projects/[id]
//   body: { stage?, status?, stalledDays?, title? }
// 用途: 项目详情页改 stage (sourced → screened → interview → offered → hired ...)
// 权限 v0.7.30.1 修:
//   - checkProjectMemberOrEditor (admin 例外 + ownerId/mainConsultantId + ProjectMember consultant/owner + 上级链)
//   - 不再硬绑 admin, 业务用户改自己项目该能改
//
// 实现: prisma Project.update, stageHistory 存 JSON 时间线

import { NextRequest, NextResponse } from "next/server";
import { checkProjectMemberOrEditor, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteParams {
  params: Promise<{ id: string }>;
}

const VALID_STAGES = new Set([
  "sourced", "screened", "interviewed", "offered", "hired",
  "onJob", "left", "paused", "rejected", "closed",
]);
const VALID_STATUS = new Set([
  "active", "on_hold", "cancelled", "completed", "failed",
]);

export async function PATCH(req: NextRequest, props: RouteParams) {
  const params = await props.params;
  // v0.7.30.1: 项目级权限校验 (业务用户改自己项目)
  try {
    const access = await checkProjectMemberOrEditor(req, params.id);
    if (!access.allowed) {
      return NextResponse.json(
        { error: "project_forbidden", message: access.reason || `无权修改项目 ${params.id}` },
        { status: 403 }
      );
    }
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

  const updates: any = {};
  if (body.stage !== undefined) {
    if (!VALID_STAGES.has(body.stage)) {
      const list = Array.from(VALID_STAGES).join("/");
      return NextResponse.json({ error: "invalid_stage", message: `stage 必须是 ${list} 之一` }, { status: 400 });
    }
    updates.stage = body.stage;
  }
  if (body.status !== undefined) {
    if (!VALID_STATUS.has(body.status)) {
      const list = Array.from(VALID_STATUS).join("/");
      return NextResponse.json({ error: "invalid_status", message: `status 必须是 ${list} 之一` }, { status: 400 });
    }
    updates.status = body.status;
  }
  if (body.stalledDays !== undefined) {
    updates.stalledDays = Number(body.stalledDays) || 0;
  }
  if (body.title !== undefined) {
    updates.title = String(body.title).trim();
  }

  if (Object.keys(updates).length === 0) {
    return NextResponse.json({ error: "no_fields", message: "至少传 1 个字段" }, { status: 400 });
  }

  try {
    // v0.7.7.6.1 hotfix: db.init-db.mjs 建的 Project 表没 stageHistory 列
    //   (schema.prisma 有但 SQL 没建), 不能用 stageHistory
    //   阶段时间线由应用层管理 (v0.7.8 跟 init-db 同步再加列)
    if (body.stage && !VALID_STAGES.has(body.stage)) {
      // stage 校验已经在前面做了, 这里防御性 double-check
    }
    // 改 stage 时不再自动写 stageHistory (db 没列)

    const updated = await (prisma as any).project.update({
      where: { id: params.id },
      data: updates,
      // v0.7.7.6.1: select 也不返 stageHistory (db 没列)
      select: {
        id: true, title: true, stage: true, status: true, stalledDays: true,
        ownerId: true, clientId: true, updatedAt: true,
      },
    });
    return NextResponse.json({ ok: true, project: updated });
  } catch (e: any) {
    if (e?.code === "P2025") {
      return NextResponse.json({ error: "not_found", message: `项目 ${params.id} 不存在` }, { status: 404 });
    }
    return NextResponse.json(
      { error: "update_failed", message: e?.message || String(e) },
      { status: 500 }
    );
  }
}
