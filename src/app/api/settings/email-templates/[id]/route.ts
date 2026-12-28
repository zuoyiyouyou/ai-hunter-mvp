// AI Hunter · EmailTemplate 单条 CRUD (v0.8.42 / M3 阶段二 / P2 #12)
//
// GET    /api/settings/email-templates/[id]  详情
// PUT    /api/settings/email-templates/[id]  更新
// DELETE /api/settings/email-templates/[id]  软删 (isActive=false)

import { parseJsonLoose } from "@/lib/json-safe";
import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  try {
    const dbUser = await prisma.user.findUnique({
      where: { id: user.id },
      select: { workspaceId: true },
    });
    if (!dbUser) {
      return NextResponse.json({ ok: false, error: "user_not_found" }, { status: 404 });
    }

    const template = await prisma.emailTemplate.findFirst({
      where: { id: params.id, workspaceId: dbUser.workspaceId },
    });
    if (!template) {
      return NextResponse.json({ ok: false, error: "not_found" }, { status: 404 });
    }

    return NextResponse.json({
      ok: true,
      template: {
        ...template,
        tags: template.tags ? parseJsonLoose(template.tags, []) : [],
      },
    });
  } catch (e: any) {
    return NextResponse.json(
      { ok: false, error: e?.message || "get_failed" },
      { status: 500 },
    );
  }
}

export async function PUT(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  try {
    const dbUser = await prisma.user.findUnique({
      where: { id: user.id },
      select: { workspaceId: true },
    });
    if (!dbUser) {
      return NextResponse.json({ ok: false, error: "user_not_found" }, { status: 404 });
    }

    // 校验权限: 创建人或 admin 可改
    const existing = await prisma.emailTemplate.findFirst({
      where: { id: params.id, workspaceId: dbUser.workspaceId },
    });
    if (!existing) {
      return NextResponse.json({ ok: false, error: "not_found" }, { status: 404 });
    }
    if (existing.createdById !== user.id && user.role !== "admin" && user.role !== "boss") {
      return NextResponse.json(
        { ok: false, error: "forbidden", message: "只有创建人或 admin/boss 可改" },
        { status: 403 },
      );
    }

    const body = await req.json();
    const { name, subject, body: bodyText, category, industry, tags, isActive } = body;

    const template = await prisma.emailTemplate.update({
      where: { id: params.id },
      data: {
        name: name ?? existing.name,
        subject: subject ?? existing.subject,
        body: bodyText ?? existing.body,
        category: category ?? existing.category,
        industry: industry !== undefined ? industry : existing.industry,
        tags: tags !== undefined ? (Array.isArray(tags) ? JSON.stringify(tags) : tags) : existing.tags,
        isActive: isActive !== undefined ? isActive : existing.isActive,
      },
    });

    return NextResponse.json({
      ok: true,
      template: {
        ...template,
        tags: template.tags ? parseJsonLoose(template.tags, []) : [],
      },
    });
  } catch (e: any) {
    return NextResponse.json(
      { ok: false, error: e?.message || "update_failed" },
      { status: 500 },
    );
  }
}

export async function DELETE(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  try {
    const dbUser = await prisma.user.findUnique({
      where: { id: user.id },
      select: { workspaceId: true },
    });
    if (!dbUser) {
      return NextResponse.json({ ok: false, error: "user_not_found" }, { status: 404 });
    }

    const existing = await prisma.emailTemplate.findFirst({
      where: { id: params.id, workspaceId: dbUser.workspaceId },
    });
    if (!existing) {
      return NextResponse.json({ ok: false, error: "not_found" }, { status: 404 });
    }
    if (existing.createdById !== user.id && user.role !== "admin" && user.role !== "boss") {
      return NextResponse.json(
        { ok: false, error: "forbidden", message: "只有创建人或 admin/boss 可删" },
        { status: 403 },
      );
    }

    // 软删: isActive=false (保留 audit, 不真删)
    await prisma.emailTemplate.update({
      where: { id: params.id },
      data: { isActive: false },
    });

    return NextResponse.json({ ok: true, deleted: params.id, softDelete: true });
  } catch (e: any) {
    return NextResponse.json(
      { ok: false, error: e?.message || "delete_failed" },
      { status: 500 },
    );
  }
}

