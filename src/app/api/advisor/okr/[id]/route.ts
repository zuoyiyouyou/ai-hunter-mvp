// AI Hunter · OKR 修改/详情 API (v0.7.8 新增)
// /api/advisor/okr/[id]
//   GET    - 详情 (requireNonAdmin, 顾问自己 + 上下级可看)
//   PATCH  - 修改 (requireNonAdmin, 顾问自己 + **上级可改下级**)
//   DELETE - 软删 (requireNonAdmin, 同 PATCH 权限)
//
// 上下级编辑鉴权 (维护者 14:02 决策):
//   - 顾问 (advisor) 可改自己 OKR
//   - 上级 (manager chain) 可改下级 OKR
//   - admin 排除 (v0.7.7.16 决策)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireNonAdmin, getSession, authErrorResponse } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VALID_STATUS = ["draft", "active", "archived"];

async function canEditOkr(meId: string, okrUserId: string): Promise<{ allowed: boolean; reason?: string }> {
  if (meId === okrUserId) return { allowed: true };

  // 上级编辑下级: 递归查 manager chain (u-1 → u-7 → u-8 → null)
  // 如果 meId 在 okrUserId 的上级链上, 允许
  const okrOwner = await (prisma as any).user.findUnique({ where: { id: okrUserId } });
  if (!okrOwner) return { allowed: false, reason: "OKR 拥有者不存在" };

  let current: any = okrOwner;
  let depth = 0;
  while (current?.managerId && depth < 10) { // 最多 10 层防死循环
    if (current.managerId === meId) return { allowed: true, reason: "你是 OKR 拥有者上级链上" };
    const next: any = await (prisma as any).user.findUnique({ where: { id: current.managerId } });
    if (!next) break;
    current = next;
    depth++;
  }

  return { allowed: false, reason: `不是 OKR 拥有者本人或上级 (拥有者 ${okrOwner.name})` };
}

export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    await requireNonAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const okr = await (prisma as any).okr.findUnique({
    where: { id: params.id },
    include: { user: { select: { id: true, name: true, role: true, title: true, avatar: true } } },
  });
  if (!okr) return NextResponse.json({ error: "not_found", message: "OKR 不存在" }, { status: 404 });

  // 读取权限: 自己 / 上级 / 全员 (boss)
  const me = getSession(req);
  if (!me) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });
  if (me.role === "boss" || me.role === "leader") {
    // 上级可看团队
  } else if (me.id !== okr.userId) {
    return NextResponse.json({ error: "forbidden", message: "无权查看该 OKR" }, { status: 403 });
  }

  return NextResponse.json({ ok: true, okr });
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

  const perm = await canEditOkr(me.id, okr.userId);
  if (!perm.allowed) {
    return NextResponse.json({ error: "forbidden", message: perm.reason }, { status: 403 });
  }

  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }

  const data: any = {};
  if (body.objective !== undefined) {
    const o = String(body.objective).trim();
    if (!o) return NextResponse.json({ error: "missing_objective", message: "目标不能为空" }, { status: 400 });
    data.objective = o;
  }
  if (body.status !== undefined) {
    const s = String(body.status).trim();
    if (!VALID_STATUS.includes(s)) {
      return NextResponse.json({ error: "invalid_status", message: `status 必须是 ${VALID_STATUS.join("/")}` }, { status: 400 });
    }
    data.status = s;
  }
  if (body.keyResults !== undefined) {
    if (!Array.isArray(body.keyResults) || body.keyResults.length === 0) {
      return NextResponse.json({ error: "no_krs", message: "至少 1 个 KR" }, { status: 400 });
    }
    data.keyResults = JSON.stringify(body.keyResults);
  }
  if (body.periodEnd !== undefined) data.periodEnd = new Date(body.periodEnd);

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "no_fields", message: "至少传一个可修改字段" }, { status: 400 });
  }

  try {
    const updated = await (prisma as any).okr.update({ where: { id: params.id }, data });
    return NextResponse.json({ ok: true, okr: updated, message: "OKR 已更新" });
  } catch (e: any) {
    return NextResponse.json({ error: "update_failed", message: e?.message || String(e) }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, props: { params: Promise<{ id: string }> }) {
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

  const perm = await canEditOkr(me.id, okr.userId);
  if (!perm.allowed) {
    return NextResponse.json({ error: "forbidden", message: perm.reason }, { status: 403 });
  }

  // 软删: status=archived
  try {
    const updated = await (prisma as any).okr.update({ where: { id: params.id }, data: { status: "archived" } });
    return NextResponse.json({ ok: true, okr: updated, message: "OKR 已归档 (软删)" });
  } catch (e: any) {
    return NextResponse.json({ error: "delete_failed", message: e?.message || String(e) }, { status: 500 });
  }
}
