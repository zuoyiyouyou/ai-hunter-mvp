// AI Hunter · Admin LLM Key (单条) API
// PATCH  /api/admin/llm/keys/[id]    修改 priority / quota / 启停 / 备注
// DELETE /api/admin/llm/keys/[id]    删除 key (二次确认: ?confirm=true)
// 权限: admin only

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
import { updateLLMKey, deleteLLMKey } from "@/lib/llm-key-manager";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function PATCH(req: NextRequest, props: RouteParams) {
  const params = await props.params;
  try {
    requireAdmin(req);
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

  try {
    const key = await updateLLMKey(params.id, {
      ...(body.role !== undefined ? { role: String(body.role) } : {}),
      ...(body.priority !== undefined ? { priority: Number(body.priority) } : {}),
      ...(body.quotaMonthlyTokens !== undefined
        ? { quotaMonthlyTokens: body.quotaMonthlyTokens == null ? null : Number(body.quotaMonthlyTokens) }
        : {}),
      ...(body.isActive !== undefined ? { isActive: Boolean(body.isActive) } : {}),
      ...(body.note !== undefined ? { note: body.note || null } : {}),
    });
    return NextResponse.json({ ok: true, key });
  } catch (e: any) {
    if (e?.code === "P2025") {
      return NextResponse.json({ error: "not_found", message: `Key ${params.id} 不存在` }, { status: 404 });
    }
    return NextResponse.json(
      { error: "update_failed", message: e?.message || String(e) },
      { status: 400 }
    );
  }
}

export async function DELETE(req: NextRequest, props: RouteParams) {
  const params = await props.params;
  try {
    requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const { searchParams } = new URL(req.url);
  if (searchParams.get("confirm") !== "true") {
    return NextResponse.json(
      {
        error: "confirm_required",
        message: "删除 key 是不可逆操作,请加 ?confirm=true 二次确认",
        hint: "DELETE /api/admin/llm/keys/{id}?confirm=true",
      },
      { status: 400 }
    );
  }

  try {
    const result = await deleteLLMKey(params.id);
    return NextResponse.json({ ok: true, deleted: result.id });
  } catch (e: any) {
    if (e?.code === "P2025") {
      return NextResponse.json({ error: "not_found", message: `Key ${params.id} 不存在` }, { status: 404 });
    }
    return NextResponse.json(
      { error: "delete_failed", message: e?.message || String(e) },
      { status: 400 }
    );
  }
}
