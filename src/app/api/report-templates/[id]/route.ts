// AI Hunter · 报告模板单条 API (2026-12-15)
//
// PATCH  /api/report-templates/[id]   改名 / 改描述 / 改状态 (active | archived)
// DELETE /api/report-templates/[id]   软归档 (status = "archived")
//
// 鉴权: requireUser

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VALID_STATUS = ["active", "archived"];

function parseJsonArray(raw: unknown): any[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** 模板摘要 (不含 docxBase64 / docxText) */
function summarizeTemplate(t: any) {
  return {
    id: t.id,
    name: t.name,
    description: t.description ?? null,
    filenamePattern: t.filenamePattern ?? null,
    fields: parseJsonArray(t.parsedFields),
    contentSections: parseJsonArray(t.contentSections),
    placeholders: parseJsonArray(t.placeholders),
    createdAt: t.createdAt,
  };
}

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
  void user;

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "invalid_json", message: "请求体不是合法 JSON" },
      { status: 400 },
    );
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json(
      { ok: false, error: "invalid_json", message: "请求体必须是 JSON 对象" },
      { status: 400 },
    );
  }

  const data: any = {};

  if (body.name !== undefined) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) {
      return NextResponse.json(
        { ok: false, error: "invalid_name", message: "模板名称不能为空" },
        { status: 400 },
      );
    }
    data.name = name;
  }

  if (body.description !== undefined) {
    data.description =
      typeof body.description === "string" && body.description.trim()
        ? body.description.trim()
        : null;
  }

  if (body.status !== undefined) {
    if (typeof body.status !== "string" || !VALID_STATUS.includes(body.status)) {
      return NextResponse.json(
        { ok: false, error: "invalid_status", message: "status 只能是 active 或 archived" },
        { status: 400 },
      );
    }
    data.status = body.status;
  }

  try {
    const existing = await (prisma as any).reportTemplate.findUnique({
      where: { id: params.id },
      select: { id: true },
    });
    if (!existing) {
      return NextResponse.json(
        { ok: false, error: "not_found", message: "模板不存在" },
        { status: 404 },
      );
    }

    const updated = await (prisma as any).reportTemplate.update({
      where: { id: params.id },
      data,
    });

    return NextResponse.json({ ok: true, template: summarizeTemplate(updated) });
  } catch (e: any) {
    console.error("[api/report-templates/[id] PATCH] error:", e);
    return NextResponse.json(
      { ok: false, error: "update_failed", message: e?.message || "更新失败" },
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
  void user;

  try {
    const existing = await (prisma as any).reportTemplate.findUnique({
      where: { id: params.id },
      select: { id: true },
    });
    if (!existing) {
      return NextResponse.json(
        { ok: false, error: "not_found", message: "模板不存在" },
        { status: 404 },
      );
    }

    await (prisma as any).reportTemplate.update({
      where: { id: params.id },
      data: { status: "archived" },
    });

    return NextResponse.json({ ok: true });
  } catch (e: any) {
    console.error("[api/report-templates/[id] DELETE] error:", e);
    return NextResponse.json(
      { ok: false, error: "delete_failed", message: e?.message || "归档失败" },
      { status: 500 },
    );
  }
}
