// AI Hunter · OKR KR 推进 API (v0.7.8 新增)
// PATCH /api/advisor/okr/[id]/progress
//   Body: { krId, current }  // 单个 KR 改 current
//   鉴权: 上下级编辑权限 (跟 PATCH /api/advisor/okr/[id] 一样)
//   自动重算: 整个 OKR 的 progress + health
//
// 这是 v0.7.7.17 修过的"推进"按钮 (之前是 disabled, 现在接真功能)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireNonAdmin, getSession, authErrorResponse } from "@/lib/admin-auth";
import { computeKrProgress, computeKrHealth, computeObjectiveProgress } from "@/lib/okr-templates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function canEditOkr(meId: string, okrUserId: string): Promise<boolean> {
  if (meId === okrUserId) return true;

  // 上级链递归 (u-1 → u-7 → u-8 → null)
  const okrOwner = await (prisma as any).user.findUnique({ where: { id: okrUserId } });
  if (!okrOwner) return false;

  let current: any = okrOwner;
  let depth = 0;
  while (current?.managerId && depth < 10) {
    if (current.managerId === meId) return true;
    const next: any = await (prisma as any).user.findUnique({ where: { id: current.managerId } });
    if (!next) break;
    current = next;
    depth++;
  }
  return false;
}

function progressToHealth(p: number): string {
  if (p >= 0.75) return "on_track";
  if (p >= 0.5) return "at_risk";
  return "off_track";
}

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    await requireNonAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const me = getSession(req);
  if (!me) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });
  const okr = await (prisma as any).okr.findUnique({ where: { id: params.id } });
  if (!okr) return NextResponse.json({ error: "not_found", message: "OKR 不存在" }, { status: 404 });

  const allowed = await canEditOkr(me.id, okr.userId);
  if (!allowed) {
    return NextResponse.json({ error: "forbidden", message: "不是 OKR 拥有者本人或上级" }, { status: 403 });
  }

  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }

  const krId = String(body.krId || "").trim();
  if (!krId) return NextResponse.json({ error: "missing_kr_id", message: "krId 必填" }, { status: 400 });

  const newCurrent = Number(body.current);
  if (isNaN(newCurrent) || newCurrent < 0) {
    return NextResponse.json({ error: "invalid_current", message: "current 必须是非负数" }, { status: 400 });
  }

  // 解析 keyResults JSON
  let krs: any[];
  try { krs = JSON.parse(okr.keyResults || "[]"); }
  catch { return NextResponse.json({ error: "corrupt_krs", message: "keyResults JSON 损坏" }, { status: 500 }); }

  const idx = krs.findIndex((k: any) => k.id === krId);
  if (idx < 0) return NextResponse.json({ error: "kr_not_found", message: `KR ${krId} 不存在` }, { status: 404 });

  // 推进上限: 不能超 target 太离谱 (允许 1.5x 缓冲, 防止手滑)
  const target = Number(krs[idx].target) || 0;
  if (krs[idx].direction === "up" && newCurrent > target * 1.5) {
    return NextResponse.json({ error: "exceed_target", message: `推进值不能超 target (${target}) 的 1.5 倍` }, { status: 400 });
  }

  // 更新 KR current
  krs[idx].current = newCurrent;
  krs[idx].lastUpdatedById = me.id;
  krs[idx].lastUpdatedAt = new Date().toISOString();

  // 重算 O 整体 progress + health
  const objProgress = computeObjectiveProgress(krs);
  const newHealth = progressToHealth(objProgress);

  try {
    const updated = await (prisma as any).okr.update({
      where: { id: params.id },
      data: {
        keyResults: JSON.stringify(krs),
        progress: objProgress,
        health: newHealth,
      },
    });
    return NextResponse.json({
      ok: true,
      okr: updated,
      krProgress: computeKrProgress(krs[idx]),
      krHealth: computeKrHealth(computeKrProgress(krs[idx])),
      objectiveProgress: objProgress,
      message: "KR 已推进, 整体 OKR 已重算",
    });
  } catch (e: any) {
    return NextResponse.json({ error: "save_failed", message: e?.message || String(e) }, { status: 500 });
  }
}
