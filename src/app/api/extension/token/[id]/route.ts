// AI Hunter · 扩展令牌撤销 (2026-12-10)
//
// DELETE /api/extension/token/[id]
//   → 把这枚令牌标记为已撤销 (revokedAt), 立即失效
//
// 鉴权: 扩展令牌本人 (Bearer) 或 admin (可撤销任意一枚)
//
// 为什么用 revokedAt 而不是删行:
//   - 留痕 (库里能看到"这枚令牌什么时候被谁撤了")
//   - 扩展端拿到 401 后提示"令牌已失效, 请重新换取"

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
import { verifyExtensionToken, extractBearer } from "@/lib/extension-token";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;

  // 1. 扩展令牌本人
  const bearer = extractBearer(req);
  const self = bearer ? await verifyExtensionToken(bearer) : null;
  let isAdmin = false;
  if (!self) {
    try {
      requireAdmin(req);
      isAdmin = true;
    } catch (e) {
      const r = authErrorResponse(e);
      if (r) return NextResponse.json(r.body, { status: r.status });
      throw e;
    }
  }

  // 2. 令牌本人只能撤自己
  if (self && self.id !== params.id) {
    return NextResponse.json(
      { error: "forbidden", message: "只能撤销自己的令牌" },
      { status: 403 },
    );
  }

  const row = await prisma.extensionToken.findUnique({ where: { id: params.id } });
  if (!row) {
    return NextResponse.json({ error: "not_found", message: "令牌不存在" }, { status: 404 });
  }

  await prisma.extensionToken.update({
    where: { id: row.id },
    data: { revokedAt: new Date() },
  });

  return NextResponse.json({
    ok: true,
    id: row.id,
    name: row.name,
    revokedBy: isAdmin ? "admin" : "self",
  });
}
