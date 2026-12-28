// AI Hunter · Admin LLM Keys Reorder API
// POST /api/admin/llm/reorder
//   body: { orders: [{ keyId, priority }] }   批量改 priority (拖拽排序)
// 权限: admin only

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
import { reorderLLMKeys } from "@/lib/llm-key-manager";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let user;
  try {
    user = requireAdmin(req);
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

  const orders = body.orders;
  if (!Array.isArray(orders) || orders.length === 0) {
    return NextResponse.json(
      { error: "invalid_orders", message: "orders 必须是 [{ keyId, priority }] 数组" },
      { status: 400 }
    );
  }

  // 入参校验
  for (const o of orders) {
    if (!o.keyId || typeof o.priority !== "number" || !Number.isFinite(o.priority)) {
      return NextResponse.json(
        { error: "invalid_order_item", message: "每项必须是 { keyId: string, priority: number }" },
        { status: 400 }
      );
    }
  }

  try {
    const result = await reorderLLMKeys(orders);
    return NextResponse.json({
      ok: true,
      updated: result.updated,
      keys: result.keys,
      reorderedBy: user.id,
    });
  } catch (e: any) {
    return NextResponse.json(
      { error: "reorder_failed", message: e?.message || String(e) },
      { status: 400 }
    );
  }
}
