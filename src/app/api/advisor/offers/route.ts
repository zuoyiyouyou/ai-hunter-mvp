// AI Hunter · Offer 列表 / 创建 API (v0.7.10.1 新增 GET, 后补 POST 创建)
// GET /api/advisor/offers
// POST /api/advisor/offers
// 鉴权 (#6 Offer 隐私 - v0.7.10 P1 业务规则):
//   - admin/finance: 看全部
//   - advisor/leader/boss: 只看到自己 + 下级链出 Offer 的 (manager chain 向下)
//   - 其他 (offboarded): 无权限
//
// POST 鉴权说明 (不沿用 requireBusinessUser):
//   requireBusinessUser 会把 admin / finance 一律 403 拒掉 ("admin 角色不能录业务数据")。
//   维护者的账号 role 就是 admin —— 若用 requireBusinessUser, 创建 Offer 的入口会直接锁死。
//   因此 POST 走 requireUser + getSession, 只做角色白名单 (admin/finance/advisor/leader/boss)。

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, authErrorResponse, getScopedUserIds, getSession } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
// 2026-12-25 动作即状态: 建 Offer / 改 Offer 状态时联动推进项目阶段
import { linkAndAdvance } from "@/lib/pipeline-progress";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const me = await getSessionUser(req);
  // 2026-11-26 strict: 生产环境无有效 HMAC session ⇒ 401 (不再兜底 u-1 身份)
  if (!me) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });

  // admin/finance 看全部
  const scopedIds = await getScopedUserIds(me.id);
  const where: any = { workspaceId: await resolveDefaultWorkspaceId() };
  if (scopedIds !== null) {
    where.createdById = { in: scopedIds };
  }

  const offers = await (prisma as any).offer.findMany({
    where,
    include: {
      candidate: { select: { id: true, name: true } },
      project: { select: { id: true, title: true } },
      client: { select: { id: true, name: true } },
      createdBy: { select: { id: true, name: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 100,
  });

  return NextResponse.json({
    ok: true,
    offers,
    scope: scopedIds === null ? "all" : "scoped",
    myScopeIds: scopedIds,
    me: { id: me.id, role: me.role },
  });
}

const ALLOWED_CREATE_ROLES = ["admin", "finance", "advisor", "leader", "boss"];

function parseOptionalDate(value: unknown): { ok: true; date: Date | null } | { ok: false } {
  if (value === undefined || value === null) return { ok: true, date: null };
  if (typeof value === "string" && !value.trim()) return { ok: true, date: null };
  const d = new Date(value as any);
  if (Number.isNaN(d.getTime())) return { ok: false };
  return { ok: true, date: d };
}

// POST /api/advisor/offers — 创建 Offer (默认状态 draft)
export async function POST(req: NextRequest) {
  try {
    requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const me = getSession(req);
  if (!me) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });
  if (!ALLOWED_CREATE_ROLES.includes(me.role)) {
    return NextResponse.json({ error: "forbidden", message: "当前角色无权创建 Offer" }, { status: 403 });
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json", message: "请求格式错误" }, { status: 400 });
  }

  const candidateId = typeof body?.candidateId === "string" ? body.candidateId.trim() : "";
  if (!candidateId) {
    return NextResponse.json({ ok: false, error: "candidate_required", message: "请选择候选人" }, { status: 400 });
  }
  const candidate = await (prisma as any).candidate.findUnique({
    where: { id: candidateId },
    select: { id: true, name: true },
  });
  if (!candidate) {
    return NextResponse.json({ ok: false, error: "candidate_not_found", message: "候选人不存在" }, { status: 400 });
  }

  const projectId = typeof body?.projectId === "string" ? body.projectId.trim() : "";
  if (!projectId) {
    return NextResponse.json({ ok: false, error: "project_required", message: "请选择项目" }, { status: 400 });
  }
  const project = await (prisma as any).project.findUnique({
    where: { id: projectId },
    select: { id: true, title: true, clientId: true, mainConsultantId: true },
  });
  if (!project) {
    return NextResponse.json({ ok: false, error: "project_not_found", message: "项目不存在" }, { status: 400 });
  }

  const position = typeof body?.position === "string" ? body.position.trim() : "";
  if (!position) {
    return NextResponse.json({ ok: false, error: "position_required", message: "职位名称不能为空" }, { status: 400 });
  }

  const salary = Number(body?.salary);
  if (!Number.isFinite(salary) || salary <= 0) {
    return NextResponse.json({ ok: false, error: "invalid_salary", message: "年薪必须为大于 0 的数字" }, { status: 400 });
  }

  const startParsed = parseOptionalDate(body?.startDate);
  if (!startParsed.ok) {
    return NextResponse.json({ ok: false, error: "invalid_start_date", message: "预计入职日期格式不正确" }, { status: 400 });
  }
  const expireParsed = parseOptionalDate(body?.expireDate);
  if (!expireParsed.ok) {
    return NextResponse.json({ ok: false, error: "invalid_expire_date", message: "Offer 有效期格式不正确" }, { status: 400 });
  }

  const note =
    typeof body?.note === "string" ? body.note.trim().slice(0, 500) || null : null;

  // 2026-12-22 品聘借鉴: 承诺费用 / 费率 / 薪资结构 (可选)
  let fee: number | null = null;
  if (body?.fee !== undefined && body?.fee !== null && body?.fee !== "") {
    const f = Number(body.fee);
    if (!Number.isFinite(f) || f < 0) {
      return NextResponse.json({ ok: false, error: "invalid_fee", message: "承诺费用必须是不小于 0 的数字" }, { status: 400 });
    }
    fee = f;
  }
  let feeRate: number | null = null;
  if (body?.feeRate !== undefined && body?.feeRate !== null && body?.feeRate !== "") {
    const r = Number(body.feeRate);
    if (!Number.isFinite(r) || r < 0) {
      return NextResponse.json({ ok: false, error: "invalid_fee_rate", message: "费率必须是不小于 0 的数字" }, { status: 400 });
    }
    feeRate = r;
  }
  const salaryStructure =
    typeof body?.salaryStructure === "string" ? body.salaryStructure.trim().slice(0, 500) || null : null;

  try {
    const workspaceId = await resolveDefaultWorkspaceId();
    const offer = await (prisma as any).offer.create({
      data: {
        workspaceId,
        candidateId: candidate.id,
        projectId: project.id,
        clientId: project.clientId ?? null,
        position,
        salary,
        startDate: startParsed.date,
        expireDate: expireParsed.date,
        status: "draft",
        createdById: me.id,
        ownerConsultantId: project.mainConsultantId ?? me.id,
        note,
        fee,
        feeRate,
        salaryStructure,
      },
    });
    // 2026-12-25 动作即状态: 创建 Offer 后自动补推荐记录 + 阶段推进到 offered (只前进不回退)
    //   任何联动失败都不影响 Offer 创建返回
    try {
      await linkAndAdvance({
        candidateId: candidate.id,
        projectId: project.id,
        toStage: "offered",
        byUserId: me.id,
        note: "创建 Offer",
      });
    } catch (linkErr: any) {
      console.warn("[offer POST pipeline] 阶段联动失败:", linkErr?.message || linkErr);
    }
    return NextResponse.json({ ok: true, id: offer.id, offer }, { status: 201 });
  } catch (e: any) {
    return NextResponse.json(
      { ok: false, error: "create_failed", message: e?.message || String(e) },
      { status: 500 },
    );
  }
}

async function getSessionUser(req: NextRequest) {
  const { getSession } = await import("@/lib/admin-auth");
  return getSession(req); // 2026-11-26 strict: 可空, 由调用方做 401 守卫
}
