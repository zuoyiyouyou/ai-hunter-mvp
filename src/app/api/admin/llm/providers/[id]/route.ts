// AI Hunter · /api/admin/llm/providers/[id] (v0.8.17 新增, 修复 D2 扩展 TODO)
// PATCH /api/admin/llm/providers/:id
//   Body: { isActive: boolean }
//   用途: Provider 启停切换 (admin 后台点开关)
//   副作用: 关闭时级联关 model + key (避免空 provider 但 key 还活)
//   修 src/app/admin/llm-settings/page.tsx:482 stub "Provider 启停切换暂未实现 (D2 扩展)"
//
// 鉴权: 仅 admin
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
import { toggleLLMProviderActive } from "@/lib/llm-key-manager";
import { refreshLLMClients } from "@/lib/llm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  // 1) 鉴权
  try {
    requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // 2) 校验 path param
  const providerId = params.id;
  if (!providerId) {
    return NextResponse.json(
      { ok: false, error: "missing_id", message: "path :id 必填" },
      { status: 400 }
    );
  }

  // 3) 解析 body
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "invalid_json", message: "body 必须是 application/json" },
      { status: 400 }
    );
  }

  if (typeof body.isActive !== "boolean") {
    return NextResponse.json(
      { ok: false, error: "missing_isActive", message: "isActive 必填且必须是 boolean" },
      { status: 400 }
    );
  }

  // 4) 切 provider
  try {
    const result = await toggleLLMProviderActive(providerId, body.isActive);

    // 5) 刷新 client pool (避免缓存里还指向旧 active)
    //    失败不阻塞 — 反正 refresh-clients 端点可手动触发
    let refresh: { source?: string; count?: number; error?: string } = {};
    try {
      const r = await refreshLLMClients();
      refresh = { source: r.source, count: r.count };
    } catch (e: any) {
      refresh = { error: e?.message?.slice(0, 200) || "refresh 失败, 请手动调 /api/admin/llm/refresh-clients" };
    }

    return NextResponse.json({
      ok: true,
      provider: { id: result.providerId, isActive: result.isActive },
      cascaded: { models: result.cascadedModels, keys: result.cascadedKeys },
      clientPool: refresh,
      message: body.isActive
        ? `已启用 provider (${result.cascadedModels} model + ${result.cascadedKeys} key 仍 inactive, 需单独开启)`
        : `已停用 provider, 级联关 ${result.cascadedModels} model + ${result.cascadedKeys} key`,
    });
  } catch (e: any) {
    if (e?.code === "P2025") {
      return NextResponse.json(
        { ok: false, error: "not_found", message: `provider ${providerId} 不存在` },
        { status: 404 }
      );
    }
    console.error("[admin/llm/providers/[id] PATCH] 失败:", e);
    return NextResponse.json(
      { ok: false, error: "internal_error", message: e?.message?.slice(0, 200) || "切换失败" },
      { status: 500 }
    );
  }
}
