// AI Hunter · Admin LLM Providers API
// GET  /api/admin/llm/providers        列所有 providers (含 models/keys 嵌套)
// POST /api/admin/llm/providers        创建新 provider
// 权限: admin only

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
import {
  createLLMProvider,
  listLLMProviders,
  type ApiFormat,
} from "@/lib/llm-key-manager";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// ============== GET ==============
export async function GET(req: NextRequest) {
  try {
    requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const { searchParams } = new URL(req.url);
  const includeInactive = searchParams.get("includeInactive") === "true";

  const providers = await listLLMProviders({ includeInactive });
  return NextResponse.json({
    ok: true,
    providers,
    count: providers.length,
  });
}

// ============== POST ==============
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

  try {
    const provider = await createLLMProvider({
      name: String(body.name || "").trim(),
      displayName: String(body.displayName || "").trim(),
      apiFormat: String(body.apiFormat || "openai_compatible") as ApiFormat,
      baseURL: body.baseURL || null,
      description: body.description || null,
      iconUrl: body.iconUrl || null,
    });
    return NextResponse.json({ ok: true, provider }, { status: 201 });
  } catch (e: any) {
    if (e?.code === "P2002") {
      return NextResponse.json(
        { error: "duplicate_name", message: `Provider name "${body.name}" 已存在` },
        { status: 409 }
      );
    }
    return NextResponse.json(
      { error: "create_failed", message: e?.message || String(e) },
      { status: 400 }
    );
  }
}
