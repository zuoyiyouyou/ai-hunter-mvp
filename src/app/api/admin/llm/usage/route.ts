// AI Hunter · Admin LLM Usage API
// GET /api/admin/llm/usage?keyId=&modelId=&providerId=&startDate=&endDate=
//   返: { snapshot: [...], aggregate: {...} }
// 权限: admin only

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
import { getUsageSnapshot, getUsageAggregate } from "@/lib/llm-key-manager";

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
  const keyId = searchParams.get("keyId") || undefined;
  const modelId = searchParams.get("modelId") || undefined;
  const providerId = searchParams.get("providerId") || undefined;
  const modelName = searchParams.get("modelName") || undefined;
  const providerName = searchParams.get("providerName") || undefined;
  const caller = searchParams.get("caller") || undefined;
  const startDateStr = searchParams.get("startDate");
  const endDateStr = searchParams.get("endDate");
  const startDate = startDateStr ? new Date(startDateStr) : undefined;
  const endDate = endDateStr ? new Date(endDateStr) : undefined;

  // 1. 实时用量快照 (按 key)
  const snapshot = await getUsageSnapshot({ modelId, providerId });

  // 2. 聚合 (按 query 过滤)
  const aggregate = await getUsageAggregate({
    keyId,
    modelName,
    providerName,
    caller,
    startDate,
    endDate,
  });

  // 3. 摘要: 触达 80%/95% 的 key 数
  const summary = {
    totalKeys: snapshot.length,
    activeKeys: snapshot.filter((s) => s.isActive && !s.isDead).length,
    deadKeys: snapshot.filter((s) => s.isDead).length,
    warningKeys: snapshot.filter((s) => s.alertLevel === "warning").length,
    criticalKeys: snapshot.filter((s) => s.alertLevel === "critical").length,
    totalUsedTokens: snapshot.reduce((sum, s) => sum + s.usedTokens, 0),
    totalQuota: snapshot.reduce((sum, s) => sum + (s.quota || 0), 0),
  };

  return NextResponse.json({
    ok: true,
    summary,
    snapshot,
    aggregate,
    filters: { keyId, modelId, providerId, modelName, providerName, caller, startDate, endDate },
  });
}
