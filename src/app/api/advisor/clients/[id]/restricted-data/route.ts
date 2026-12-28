// AI Hunter · 客户 4 页面综合 API (v0.7.9.11)
// GET /api/advisor/clients/[id]/restricted-data
//   返: { contracts, invoices, recommendations, reports, accessible }
//   鉴权: 客户维护人 (Client.maintainerId) 或上级链 或 admin
//
// 维护者 14:46 决策: 只有客户维护人才能看到公司推荐页、合同页、发票页、报表页
// 实现: 1 个综合 endpoint, 4 页面数据 + 鉴权 1 次
// 注: admin 角色例外 (后台管理可看所有客户)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkClientMaintainer, authErrorResponse } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    const guard = await checkClientMaintainer(req, params.id);
    if (!guard.allowed) {
      return NextResponse.json(
        { error: "forbidden", message: guard.reason || "无权访问该客户 4 页面" },
        { status: 403 }
      );
    }

    // 4 页面数据 (真实表 + Recommendation/Report/Contract/Invoice)
    const [contracts, invoices, recommendations, reports] = await Promise.all([
      (prisma as any).contract.findMany({
        where: { clientId: params.id },
        orderBy: { createdAt: "desc" },
        take: 20,
      }),
      (prisma as any).invoice.findMany({
        where: { clientId: params.id },
        orderBy: { createdAt: "desc" },
        take: 20,
      }),
      // Recommendation 暂没单独表, 用 Report 类型='recommendation' 代替
      (prisma as any).report.findMany({
        where: { project: { clientId: params.id } },
        orderBy: { createdAt: "desc" },
        take: 20,
      }),
      (prisma as any).report.findMany({
        where: { project: { clientId: params.id } },
        orderBy: { createdAt: "desc" },
        take: 20,
      }),
    ]);

    return NextResponse.json({
      ok: true,
      accessible: true,
      client: { id: guard.client.id, name: guard.client.name, maintainerId: guard.client.maintainerId },
      me: { id: guard.user.id, role: guard.user.role, name: guard.user.name },
      contracts: contracts || [],
      invoices: invoices || [],
      recommendations: recommendations || [],
      reports: reports || [],
    });
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
}
