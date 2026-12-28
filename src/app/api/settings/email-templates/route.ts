// AI Hunter · EmailTemplate CRUD (v0.8.42 / M3 阶段二 / P2 #12)
//
// GET  /api/settings/email-templates         列表 (按 workspaceId 隔离)
// POST /api/settings/email-templates         创建
// PUT  /api/settings/email-templates         批量更新顺序 / 启用状态
//
// 鉴权: admin / boss / advisor (任何登录用户可读自己 ws 的模板)
// 创建: advisor 以上

import { parseJsonLoose } from "@/lib/json-safe";
import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  try {
    // 拿当前 user 的 workspaceId (从 prisma, 不用 admin-auth mock)
    const dbUser = await prisma.user.findUnique({
      where: { id: user.id },
      select: { workspaceId: true },
    });
    if (!dbUser) {
      return NextResponse.json({ ok: false, error: "user_not_found" }, { status: 404 });
    }

    const { searchParams } = new URL(req.url);
    const category = searchParams.get("category");
    const industry = searchParams.get("industry");
    const isActive = searchParams.get("isActive");

    const where: any = { workspaceId: dbUser.workspaceId };
    if (category) where.category = category;
    if (industry) where.industry = industry;
    if (isActive !== null) where.isActive = isActive === "true";

    const templates = await prisma.emailTemplate.findMany({
      where,
      orderBy: [{ usageCount: "desc" }, { updatedAt: "desc" }],
      select: {
        id: true,
        name: true,
        subject: true,
        body: true,
        category: true,
        industry: true,
        tags: true,
        usageCount: true,
        isActive: true,
        createdById: true,
        createdAt: true,
        updatedAt: true,
      },
      take: 200,
    });

    return NextResponse.json({
      ok: true,
      workspaceId: dbUser.workspaceId,
      templates: templates.map((t) => ({
        ...t,
        tags: t.tags ? parseJsonLoose(t.tags, []) : [],
      })),
    });
  } catch (e: any) {
    return NextResponse.json(
      { ok: false, error: e?.message || "list_failed" },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // advisor 以上可创建
  if (!["advisor", "leader", "boss", "admin"].includes(user.role)) {
    return NextResponse.json(
      { ok: false, error: "forbidden", message: "权限不足" },
      { status: 403 },
    );
  }

  try {
    const dbUser = await prisma.user.findUnique({
      where: { id: user.id },
      select: { workspaceId: true },
    });
    if (!dbUser) {
      return NextResponse.json({ ok: false, error: "user_not_found" }, { status: 404 });
    }

    const body = await req.json();
    const { name, subject, body: bodyText, category, industry, tags } = body;

    if (!name || !subject || !bodyText || !category) {
      return NextResponse.json(
        { ok: false, error: "missing_fields", message: "name / subject / body / category 必填" },
        { status: 400 },
      );
    }

    const template = await prisma.emailTemplate.create({
      data: {
        workspaceId: dbUser.workspaceId,
        name,
        subject,
        body: bodyText,
        category,
        industry: industry || null,
        tags: tags && Array.isArray(tags) ? JSON.stringify(tags) : null,
        createdById: user.id,
        isActive: true,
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
      { ok: false, error: e?.message || "create_failed" },
      { status: 500 },
    );
  }
}

