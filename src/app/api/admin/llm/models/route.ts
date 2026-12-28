// AI Hunter · Admin LLM Models API
// GET  /api/admin/llm/models?providerId=xxx    列所有 models
// POST /api/admin/llm/models                   创建新 model
// 权限: admin only

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
import { createLLMModel, listLLMModels } from "@/lib/llm-key-manager";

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
  const providerId = searchParams.get("providerId") || undefined;

  const models = await listLLMModels({ providerId });
  return NextResponse.json({ ok: true, models, count: models.length });
}

export async function POST(req: NextRequest) {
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
    const model = await createLLMModel({
      providerId: String(body.providerId || ""),
      name: String(body.name || "").trim(),
      displayName: String(body.displayName || "").trim(),
      description: body.description || null,
      contextWindow: body.contextWindow ? Number(body.contextWindow) : undefined,
      supportsJson: body.supportsJson,
      supportsStream: body.supportsStream,
      supportsTools: body.supportsTools,
      hasThinking: body.hasThinking,
      defaultTemperature: body.defaultTemperature != null ? Number(body.defaultTemperature) : null,
      defaultMaxTokens: body.defaultMaxTokens != null ? Number(body.defaultMaxTokens) : null,
      useCases: Array.isArray(body.useCases) ? body.useCases : null,
      isDefault: body.isDefault,
    });
    return NextResponse.json({ ok: true, model }, { status: 201 });
  } catch (e: any) {
    if (e?.code === "P2002") {
      return NextResponse.json(
        { error: "duplicate_name", message: `Model name "${body.name}" 在该 provider 下已存在` },
        { status: 409 }
      );
    }
    return NextResponse.json(
      { error: "create_failed", message: e?.message || String(e) },
      { status: 400 }
    );
  }
}
