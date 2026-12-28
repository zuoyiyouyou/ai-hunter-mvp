// AI Hunter · 审计日志列表 API (v0.7.33 新增)
// GET /api/admin/audit-logs
//   query: limit (default 50), userId?, action?, resourceType?
// 用途: 老板/财务看 "谁什么时候改了什么"
// 权限: requirePermission(COMPLIANCE_AUDIT) -- 暂未实现, 先用 requireAdmin (admin 才能看)
//
// v0.7.33 决策:
//   - 暂只 admin 能看, leader/boss 需要 v0.7.33+ 加 COMPLIANCE_AUDIT 权限
//   - 不返回 body 太长的字段 (oldValue/newValue 默认不返)
//   - 默认按 createdAt desc

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  let admin;
  try {
    admin = requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const limit = Math.min(parseInt(req.nextUrl.searchParams.get("limit") || "50", 10) || 50, 200);
  const userId = req.nextUrl.searchParams.get("userId");
  const action = req.nextUrl.searchParams.get("action");
  const resourceType = req.nextUrl.searchParams.get("resourceType");

  const where: any = {};
  if (userId) where.userId = userId;
  if (action) where.action = action;
  if (resourceType) where.resourceType = resourceType;

  const items = await (prisma as any).auditLog.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: limit,
    select: {
      id: true,
      userId: true,
      action: true,
      method: true,
      path: true,
      resourceType: true,
      resourceId: true,
      statusCode: true,
      ipAddress: true,
      userAgent: true,
      durationMs: true,
      errorMsg: true,
      createdAt: true,
      // 不返 oldValue/newValue (可能很大)
    },
  });

  return NextResponse.json({
    ok: true,
    total: items.length,
    items,
  });
}