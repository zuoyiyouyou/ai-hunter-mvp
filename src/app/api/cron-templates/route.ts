// AI Hunter · T3.3 API: 定时任务模板列表
// GET /api/cron-templates?category=general|headhunter
// 权限: admin only
//
// Response:
//   { ok: true, total: 13, category: "all"|"general"|"headhunter",
//     templates: [...], stats: { general: 9, headhunter: 4, total: 13 } }

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
import {
  CRON_TEMPLATES,
  getTemplatesByCategory,
  getCategoryStats,
  type CronTemplateCategory,
} from "@/lib/cron-templates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const url = new URL(req.url);
  const categoryParam = url.searchParams.get("category");
  const category: "all" | CronTemplateCategory =
    categoryParam === "general" || categoryParam === "headhunter"
      ? categoryParam
      : "all";

  const templates =
    category === "all" ? CRON_TEMPLATES : getTemplatesByCategory(category);

  return NextResponse.json({
    ok: true,
    total: templates.length,
    category,
    templates,
    stats: getCategoryStats(),
  });
}
