// AI Hunter · 客户添加 API (v0.7.7 新增, v0.7.30.1 改权限)
// POST /api/admin/clients
//   body: { name, contact?, industry?, size?, funding?, tag? }
// 用途: 顾问手动添加客户
// 权限 v0.7.30.1 修:
//   - requireBusinessUser (advisor/leader/boss 都能, 排除 admin/finance)
//
// 简化 CRUD (v0.7.8 深化), 仅 create 即可, 列表走 prisma findMany

import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { NextRequest, NextResponse } from "next/server";
import { requireBusinessUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";


const VALID_TAGS = new Set(["KA", "PS", "PRO", "MPC"]);

export async function POST(req: NextRequest) {
  // v0.7.30.1: 录客户是顾问核心工作
  try {
    await requireBusinessUser(req);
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

  const name = String(body.name || "").trim();
  if (!name) {
    return NextResponse.json({ error: "missing_name", message: "body.name 必填" }, { status: 400 });
  }

  const tag = String(body.tag || "PS").trim().toUpperCase();
  if (!VALID_TAGS.has(tag)) {
    const validList = Array.from(VALID_TAGS).join("/");
    return NextResponse.json({ error: "invalid_tag", message: `tag 必须是 ${validList} 之一` }, { status: 400 });
  }

  try {
    const created = await (prisma as any).client.create({
      data: {
        workspaceId: (await resolveDefaultWorkspaceId()),
        name,
        industry: body.industry ? String(body.industry).trim() : null,
        size: body.size ? String(body.size).trim() : null,
        funding: body.funding ? String(body.funding).trim() : null,
        tag,
        health: "GOOD",
        keyContact: body.contact ? String(body.contact).trim() : null,
      },
      select: { id: true, name: true, industry: true, tag: true, health: true, createdAt: true },
    });
    return NextResponse.json({ ok: true, client: created });
  } catch (e: any) {
    return NextResponse.json(
      { error: "create_failed", message: e?.message || String(e) },
      { status: 500 }
    );
  }
}
