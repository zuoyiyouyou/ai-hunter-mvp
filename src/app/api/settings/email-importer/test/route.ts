// AI Hunter · IMAP 简历邮箱测试连接 API (v0.8.42 / M3 阶段一 / P1-6)
//
// POST /api/settings/email-importer/test
//   测 IMAP 连接 + 拉未读邮件数
//
// 鉴权: admin / boss (跟 /settings 页面权限一致)

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { testEmailConnection } from "@/lib/email-importer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  if (user.role !== "admin" && user.role !== "boss") {
    return NextResponse.json(
      { ok: false, error: "forbidden", message: "只有 admin / boss 能测试 IMAP 凭证" },
      { status: 403 },
    );
  }

  try {
    const result = await testEmailConnection();
    return NextResponse.json(result);
  } catch (e: any) {
    return NextResponse.json(
      { ok: false, error: e?.message || "test_failed", message: `测试失败: ${e?.message || "unknown"}` },
      { status: 500 },
    );
  }
}
