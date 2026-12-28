// AI Hunter · Advisor OKR API (v0.7.8 新增)
// /api/advisor/okr
//   GET  - 列表 (advisor 看自己, leader 看自己+下级, boss 看自己+全员)
//   POST - 新建 (requireNonAdmin, 顾问录自己的 OKR)
//
// 鉴权: 业务数据 requireNonAdmin (v0.7.7.16 决策, admin 排除)
// 上级编辑下级: PATCH /api/advisor/okr/[id] 单独处理

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireNonAdmin, authErrorResponse } from "@/lib/admin-auth";
import { getSession } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VALID_STATUS = ["draft", "active", "archived"];

function quarterDateRange(quarter: string) {
  // "Q3 2026" → 2026-07-01 ~ 2026-09-30
  const m = quarter.match(/^Q([1-4])\s+(\d{4})$/);
  if (!m) return null;
  const q = Number(m[1]);
  const y = Number(m[2]);
  const startMonth = (q - 1) * 3;
  const start = new Date(y, startMonth, 1);
  const end = new Date(y, startMonth + 3, 0, 23, 59, 59);
  return { start, end };
}

export async function GET(req: NextRequest) {
  try {
    await requireNonAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const me = getSession(req);
  if (!me) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });
  const scope = req.nextUrl.searchParams.get("scope") || "mine";

  // 默认: 顾问看自己
  // leader/boss: scope=team 看自己+下级; scope=all 看全员
  const where: any = { workspaceId: await resolveDefaultWorkspaceId() };
  if (scope === "mine" || me.role === "advisor") {
    where.userId = me.id;
  } else if (scope === "team") {
    // 自己 + 下级
    where.OR = [{ userId: me.id }, { user: { managerId: me.id } }];
  }
  // scope === "all" 走 where (无 userId 限制, 返全 workspace)

  const okrs = await (prisma as any).okr.findMany({
    where,
    include: { user: { select: { id: true, name: true, role: true, title: true, avatar: true } } },
    orderBy: [{ status: "asc" }, { periodStart: "desc" }],
  });

  return NextResponse.json({ ok: true, okrs });
}

export async function POST(req: NextRequest) {
  try {
    await requireNonAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const me = getSession(req);
  if (!me) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });

  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }

  const objective = String(body.objective || "").trim();
  if (!objective) return NextResponse.json({ error: "missing_objective", message: "目标 (objective) 必填" }, { status: 400 });

  const period = String(body.period || "quarterly").trim();
  if (!["weekly", "monthly", "quarterly"].includes(period)) {
    return NextResponse.json({ error: "invalid_period", message: "period 必须是 weekly/monthly/quarterly" }, { status: 400 });
  }

  const quarter = String(body.quarter || "").trim(); // 例: "Q3 2026"
  let periodStart: Date, periodEnd: Date;
  if (period === "quarterly" && quarter) {
    const r = quarterDateRange(quarter);
    if (!r) return NextResponse.json({ error: "invalid_quarter", message: "quarter 格式 Q1-Q4 + 年份, 例 Q3 2026" }, { status: 400 });
    periodStart = r.start;
    periodEnd = r.end;
  } else {
    periodStart = new Date(body.periodStart || new Date());
    periodEnd = new Date(body.periodEnd || new Date(Date.now() + 90 * 24 * 60 * 60 * 1000));
  }

  const status = String(body.status || "active").trim();
  if (!VALID_STATUS.includes(status)) {
    return NextResponse.json({ error: "invalid_status", message: `status 必须是 ${VALID_STATUS.join("/")}` }, { status: 400 });
  }

  // KR 列表
  if (!Array.isArray(body.keyResults) || body.keyResults.length === 0) {
    return NextResponse.json({ error: "no_krs", message: "至少添加 1 个 KR" }, { status: 400 });
  }
  const krs = body.keyResults.map((k: any) => ({
    id: String(k.id || `kr_${Math.random().toString(36).slice(2, 8)}`),
    templateId: k.templateId || null,
    title: String(k.title || "").trim(),
    unit: String(k.unit || "").trim(),
    target: Number(k.target) || 0,
    current: Number(k.current) || 0,
    direction: k.direction === "down" ? "down" : "up",
    weight: Number(k.weight) || 0,
    category: String(k.category || "").trim(),
    note: k.note ? String(k.note) : null,
  })).filter((k: any) => k.title);

  if (krs.length === 0) {
    return NextResponse.json({ error: "no_valid_krs", message: "所有 KR 都需要 title" }, { status: 400 });
  }

  try {
    // 用 upsert 模式: 同 userId + period + periodStart 同周期只 1 个 OKR
    const existing = await (prisma as any).okr.findFirst({
      where: { userId: me.id, period, periodStart },
    });

    let saved;
    if (existing) {
      saved = await (prisma as any).okr.update({
        where: { id: existing.id },
        data: { objective, keyResults: JSON.stringify(krs), status, periodEnd },
      });
    } else {
      saved = await (prisma as any).okr.create({
        data: {
          workspaceId: await resolveDefaultWorkspaceId(),
          userId: me.id,
          period,
          periodStart,
          periodEnd,
          objective,
          keyResults: JSON.stringify(krs),
          status,
          progress: 0,
          health: "on_track",
          autoTrack: false,
        },
      });
    }

    return NextResponse.json({ ok: true, okr: saved, message: existing ? "OKR 已更新" : "OKR 已创建" });
  } catch (e: any) {
    return NextResponse.json({ error: "save_failed", message: e?.message || String(e) }, { status: 500 });
  }
}
