// AI Hunter · Admin LLM Keys API
// GET  /api/admin/llm/keys?modelId=xxx        列所有 keys (绝不返明文)
// POST /api/admin/llm/keys                    创建 key (明文加密入库)
// 权限: admin only

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
import { createLLMKey, listLLMKeys } from "@/lib/llm-key-manager";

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

  const { searchParams } = new URL(req.url);
  const modelId = searchParams.get("modelId") || undefined;
  const includeInactive = searchParams.get("includeInactive") === "true";

  const keys = await listLLMKeys({ modelId, includeInactive });
  return NextResponse.json({
    ok: true,
    keys,
    count: keys.length,
    // ⚠️ 安全声明: 响应绝不包含 keyCipher / plaintext
  });
}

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

  // 入参校验
  const modelId = String(body.modelId || "");
  const plaintext = String(body.plaintext || body.key || "");
  if (!modelId) {
    return NextResponse.json({ error: "missing_modelId", message: "modelId 必填" }, { status: 400 });
  }
  if (!plaintext) {
    return NextResponse.json({ error: "missing_plaintext", message: "plaintext (明文 key) 必填" }, { status: 400 });
  }
  if (plaintext.length < 8) {
    return NextResponse.json({ error: "key_too_short", message: "key 长度至少 8 位" }, { status: 400 });
  }

  try {
    const key = await createLLMKey({
      modelId,
      plaintext,
      role: body.role || "primary",
      priority: body.priority != null ? Number(body.priority) : 100,
      quotaMonthlyTokens: body.quotaMonthlyTokens != null ? Number(body.quotaMonthlyTokens) : null,
      note: body.note || null,
      createdById: user.id,
    });
    return NextResponse.json({ ok: true, key }, { status: 201 });
  } catch (e: any) {
    return NextResponse.json(
      { error: "create_failed", message: e?.message || String(e) },
      { status: 400 }
    );
  }
}
