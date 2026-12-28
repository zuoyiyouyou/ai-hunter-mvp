// AI Hunter · /api/admin/llm/refresh-clients (v0.8.15 新增)
// 手动触发刷新 client pool (admin 改 key 后调)
//
// 鉴权: 仅 admin
import { NextRequest } from "next/server";
import { refreshLLMClients } from "@/lib/llm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_req: NextRequest) {
  // 鉴权: admin only
  const { getSessionFromCookiesAsync } = await import("@/lib/admin-auth");
  const { prisma } = await import("@/lib/prisma");
  const session = await getSessionFromCookiesAsync();
  if (!session || session.role !== "admin") {
    return new Response(JSON.stringify({ error: "forbidden", message: "仅 admin 可触发 refresh" }), {
      status: 403, headers: { "Content-Type": "application/json" },
    });
  }

  // 真正触发刷新
  try {
    const result = await refreshLLMClients();
    return new Response(JSON.stringify({ ok: true, ...result, message: `✓ llm.ts clientPool 已刷新 (${result.source}, ${result.count} key)` }), {
      status: 200, headers: { "Content-Type": "application/json" },
    });
  } catch (e: any) {
    return new Response(JSON.stringify({ error: "refresh_failed", message: e?.message?.slice(0, 200) }), {
      status: 500, headers: { "Content-Type": "application/json" },
    });
  }
}
