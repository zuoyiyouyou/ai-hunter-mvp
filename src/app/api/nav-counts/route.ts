// AI Hunter · 侧栏角标计数 API (2026-12-11)
//
// 起因: 侧栏的角标原来是**写死的** ("候选人 28" / "风险预警 3" / "安全审计 3"),
//   生产清完数据后仍显示 28 —— 跟页面里的假数字一样, 会误导人。
//   现在改成**真实计数**。
//
// GET /api/nav-counts
//   → { candidates: number, risks: number, security: number }
//   (没数据 ⇒ 0; 0 不显示角标)

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 7 天无进展算"风险预警" */
const STALE_DAYS = 7;

export async function GET(req: NextRequest) {
  try {
    requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  try {
    const staleBefore = new Date(Date.now() - STALE_DAYS * 24 * 3600 * 1000);

    const [candidates, staleProjects, inactiveUsers, openErrors] = await Promise.all([
      prisma.candidate.count(),
      prisma.project.count({ where: { status: "active", updatedAt: { lt: staleBefore } } }),
      prisma.user.count({ where: { status: { not: "active" } } }),
      prisma.errorLog.count({ where: { resolved: false } }),
    ]);

    return NextResponse.json({
      ok: true,
      candidates,
      // 风险预警 = 停滞项目 + 不可登录用户
      risks: staleProjects + inactiveUsers,
      // 安全审计 = 不可登录用户 + 未处理错误
      security: inactiveUsers + openErrors,
    });
  } catch (e: any) {
    console.error("[nav-counts] error:", e);
    return NextResponse.json(
      { error: "internal_error", message: e?.message || "统计失败" },
      { status: 500 },
    );
  }
}
