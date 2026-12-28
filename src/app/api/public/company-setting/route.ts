// AI Hunter · /api/public/company-setting (v0.8.7 新增)
// 公开 GET 端点, 无需登录, 给 /login 页面 + favicon 用
// 返: { shortName, loginLogo, favicon, loginBackground, loginCarousel, companyUrl }
// 不返: updatedBy, updatedAt, meetingRoomRememberUsername 等内部字段

import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PUBLIC_FIELDS = [
  "shortName",
  "loginLogo",
  "favicon",
  "loginBackground",
  "loginCarousel",
  "companyUrl",
] as const;

export async function GET(_req: NextRequest) {
  try {
    const cs = await prisma.companySetting.findFirst({
      select: {
        workspaceId: true,
        shortName: true,
        loginLogo: true,
        favicon: true,
        loginBackground: true,
        loginCarousel: true,
        companyUrl: true,
      },
    });
    if (!cs) {
      // 没记录返默认值, 前端用 fallback
      return new Response(
        JSON.stringify({
          shortName: "左宜右有",
          loginLogo: null,
          favicon: null,
          loginBackground: null,
          loginCarousel: null,
          companyUrl: null,
        }),
        { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=60" } }
      );
    }
    // 过滤 null 字段, 减少 payload
    const result: Record<string, any> = { workspaceId: cs.workspaceId };
    for (const f of PUBLIC_FIELDS) {
      result[f] = (cs as any)[f] ?? null;
    }
    return new Response(JSON.stringify(result), {
      status: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=300" },
    });
  } catch (e: any) {
    return new Response(
      JSON.stringify({ error: "server_error", message: e?.message?.substring(0, 200) || "unknown" }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
}
