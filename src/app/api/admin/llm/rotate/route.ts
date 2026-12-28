// AI Hunter · Admin LLM Key Rotate API
// POST /api/admin/llm/rotate
//   body: { keyId, newKey }
//   加密入库 + 验证 decrypt 成功
// 权限: admin only

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
import { rotateLLMKey } from "@/lib/llm-key-manager";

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

  const keyId = String(body.keyId || "");
  const newKey = String(body.newKey || "");

  if (!keyId) {
    return NextResponse.json({ error: "missing_keyId", message: "keyId 必填" }, { status: 400 });
  }
  if (!newKey) {
    return NextResponse.json({ error: "missing_newKey", message: "newKey 必填" }, { status: 400 });
  }
  if (newKey.length < 8) {
    return NextResponse.json({ error: "key_too_short", message: "newKey 长度至少 8 位" }, { status: 400 });
  }

  try {
    const key = await rotateLLMKey(keyId, newKey);
    return NextResponse.json({
      ok: true,
      key,
      rotatedBy: user.id,
      rotatedAt: new Date().toISOString(),
    });
  } catch (e: any) {
    if (e?.code === "P2025") {
      return NextResponse.json({ error: "not_found", message: `Key ${keyId} 不存在` }, { status: 404 });
    }
    return NextResponse.json(
      { error: "rotate_failed", message: e?.message || String(e) },
      { status: 400 }
    );
  }
}
