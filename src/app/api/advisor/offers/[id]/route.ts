// AI Hunter · Offer 修改 API (v0.7.9.3 新增)
// /api/advisor/offers/[id]
//   GET    - 详情
//   PATCH  - 修改 (鉴权: 出 Offer 顾问+上级 OR finance/admin when invoiced)
//   DELETE - 软删
//
// 维护者 14:46 决策 #3 申请发票后锁定 Offer, 只有财务/admin 改:
//   status='invoiced' 后, PATCH 必须 finance/admin role
//   status=draft/issued/accepted, PATCH 出 Offer 顾问 + 上级

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, getSession, authErrorResponse } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { appUrl } from "@/lib/data-auth";
// 2026-12-25 动作即状态: Offer 状态变化联动项目阶段
import { linkAndAdvance, advanceProjectStage, stageRank, isOnMainFlow } from "@/lib/pipeline-progress";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function canEditOffer(meId: string, meRole: string, offer: any): Promise<{ allowed: boolean; reason?: string }> {
  // admin 例外
  if (meRole === "admin") return { allowed: true };

  // finance 可改 (申请发票后锁定但财务有权限)
  if (meRole === "finance") return { allowed: true };

  // 出 Offer 顾问本人
  if (offer.createdById === meId) return { allowed: true };

  // 出 Offer 顾问的上级链 (u-1 → u-7 → u-8)
  if (offer.createdById) {
    let current: any = await (prisma as any).user.findUnique({ where: { id: offer.createdById } });
    let depth = 0;
    while (current?.managerId && depth < 10) {
      if (current.managerId === meId) return { allowed: true };
      current = await (prisma as any).user.findUnique({ where: { id: current.managerId } });
      depth++;
    }
  }

  return {
    allowed: false,
    reason: `不是出 Offer 顾问本人/上级/财务/admin (Offer 状态: ${offer.status})`,
  };
}

const VALID_STATUS = ["draft", "issued", "accepted", "invoiced", "closed"];
// 2026-12-27 优化项 3: Offer 接受后到入职之间的子状态
const VALID_RESIGN_STATUS = ["resigning", "done"];

export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const offer = await (prisma as any).offer.findUnique({
    where: { id: params.id },
    include: {
      candidate: { select: { id: true, name: true } },
      project: { select: { id: true, title: true } },
      client: { select: { id: true, name: true } },
      createdBy: { select: { id: true, name: true } },
      invoice: { select: { id: true, status: true, amount: true } },
      // 2026-12-22 品聘借鉴: 多对多发票关联 (首款/尾款 多张发票对应同一 Offer)
      invoiceLinks: {
        include: {
          invoice: { select: { id: true, status: true, amount: true, kind: true } },
        },
      },
    },
  });
  if (!offer) return NextResponse.json({ error: "not_found", message: "Offer 不存在" }, { status: 404 });

  return NextResponse.json({ ok: true, offer });
}

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const me = getSession(req);
  if (!me) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });
  const offer = await (prisma as any).offer.findUnique({ where: { id: params.id } });
  if (!offer) return NextResponse.json({ error: "not_found", message: "Offer 不存在" }, { status: 404 });

  const perm = await canEditOffer(me.id, me.role, offer);
  if (!perm.allowed) {
    return NextResponse.json({ error: "forbidden", message: perm.reason }, { status: 403 });
  }

  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }

  const data: any = {};
  if (body.status !== undefined) {
    const s = String(body.status).trim();
    if (!VALID_STATUS.includes(s)) {
      return NextResponse.json({ error: "invalid_status", message: `status 必须是 ${VALID_STATUS.join("/")}` }, { status: 400 });
    }
    data.status = s;

    // 状态切换历史
    const history = JSON.parse(offer.statusHistory || "[]");
    history.push({ from: offer.status, to: s, by: me.id, at: new Date().toISOString() });
    data.statusHistory = JSON.stringify(history);
  }
  if (body.salary !== undefined) {
    const s = Number(body.salary);
    if (isNaN(s) || s < 0) return NextResponse.json({ error: "invalid_salary" }, { status: 400 });
    data.salary = s;
  }
  if (body.startDate !== undefined) data.startDate = body.startDate ? new Date(body.startDate) : null;
  if (body.expireDate !== undefined) data.expireDate = body.expireDate ? new Date(body.expireDate) : null;
  if (body.note !== undefined) data.note = body.note ? String(body.note) : null;
  // 2026-12-22 品聘借鉴: 承诺费用 / 费率 / 薪资结构 (空值可清空)
  if (body.fee !== undefined) {
    if (body.fee === null || body.fee === "") data.fee = null;
    else {
      const f = Number(body.fee);
      if (!Number.isFinite(f) || f < 0) return NextResponse.json({ error: "invalid_fee", message: "承诺费用必须是不小于 0 的数字" }, { status: 400 });
      data.fee = f;
    }
  }
  if (body.feeRate !== undefined) {
    if (body.feeRate === null || body.feeRate === "") data.feeRate = null;
    else {
      const r = Number(body.feeRate);
      if (!Number.isFinite(r) || r < 0) return NextResponse.json({ error: "invalid_fee_rate", message: "费率必须是不小于 0 的数字" }, { status: 400 });
      data.feeRate = r;
    }
  }
  if (body.salaryStructure !== undefined) {
    data.salaryStructure = body.salaryStructure ? String(body.salaryStructure).trim().slice(0, 500) || null : null;
  }
  // 2026-12-27 优化项 3: 离职办理子状态 (仅 accepted 状态可标记; resigning=离职办理中 / done=已离职 / null|"" 清空)
  if (body.resignStatus !== undefined) {
    if (offer.status !== "accepted") {
      return NextResponse.json(
        { ok: false, error: "invalid_resign_status", message: "仅「已接受」状态的 Offer 才能标记离职办理进度" },
        { status: 400 },
      );
    }
    if (body.resignStatus === null || body.resignStatus === "") {
      data.resignStatus = null;
    } else {
      const rs = String(body.resignStatus).trim();
      if (!VALID_RESIGN_STATUS.includes(rs)) {
        return NextResponse.json(
          { ok: false, error: "invalid_resign_status", message: "resignStatus 只能是 resigning / done，或传 null 清空" },
          { status: 400 },
        );
      }
      data.resignStatus = rs;
    }
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "no_fields", message: "至少传一个可修改字段" }, { status: 400 });
  }

  try {
    const updated = await (prisma as any).offer.update({ where: { id: params.id }, data });

    // 2026-12-25 动作即状态: Offer 状态变化联动项目阶段 (任何联动失败不影响 Offer 更新返回)
    //   - issued / accepted → 阶段至少到 offered (只前进不回退, 已 hired/onJob 不动)
    //   - closed 且原状态不是 draft → 视为拒接/录用失败: 处于主线且还没到 hired 的候选人转 rejected + candidate_declined
    //   - invoiced → 不改阶段
    try {
      const newStatus = data.status;
      if (newStatus === "issued" || newStatus === "accepted") {
        await linkAndAdvance({
          candidateId: offer.candidateId,
          projectId: offer.projectId,
          toStage: "offered",
          byUserId: me.id,
          note: "Offer " + newStatus,
        });
      } else if (newStatus === "closed" && offer.status !== "draft") {
        const pc = await (prisma as any).projectCandidate.findUnique({
          where: { projectId_candidateId: { projectId: offer.projectId, candidateId: offer.candidateId } },
        });
        if (pc && isOnMainFlow(pc.stage) && stageRank(pc.stage) < stageRank("hired")) {
          const rawReason = typeof body?.reason === "string" ? body.reason.trim() : "";
          const reason = rawReason || (data.note ? String(data.note).trim() : "") || "Offer 关闭";
          await advanceProjectStage({
            pcId: pc.id,
            toStage: "rejected",
            outcome: "candidate_declined",
            outcomeReason: reason,
            byUserId: me.id,
            note: "Offer 关闭",
          });
        }
      }
    } catch (pipeErr: any) {
      console.warn("[offer PATCH pipeline] 阶段联动失败:", pipeErr?.message || pipeErr);
    }

    // M5 P4 P2 通知触发点 (2026-09-03): Offer 关键状态变化 → 推飞书卡片
    //   - 通知对象: createdBy (出 Offer 顾问) + ownerConsultantId + project.mainConsultantId + project.ownerId, 去重 + 排除操作人自己
    //   - 通知状态: accepted (关键节点) / invoiced (财务) / closed (入职确认)
    //   - 非阻塞: 通知失败仅 console.warn, 不影响主流程
    //   - draft/issued 暂不通知 (频次太高, 噪声大)
    try {
      const TRIGGER_STATUSES = ["accepted", "invoiced", "closed"];
      if (TRIGGER_STATUSES.includes(data.status)) {
        const { sendFeishuCard, buildOfferStatusCard } = await import("@/lib/feishu");
        const { prisma } = await import("@/lib/prisma");

        // 拉 candidate + project 拿关联人
        const candidate = await prisma.candidate.findUnique({
          where: { id: offer.candidateId },
          select: { id: true, name: true, ownerId: true },
        });
        const project = await prisma.project.findUnique({
          where: { id: offer.projectId },
          select: { id: true, title: true, mainConsultantId: true, ownerId: true },
        });

        // 收集收件人: createdBy + ownerConsultantId + project.mainConsultantId + project.ownerId
        const rawIds: (string | null | undefined)[] = [
          offer.createdById,
          offer.ownerConsultantId,
          project?.mainConsultantId,
          project?.ownerId,
        ];
        const recipientIds = Array.from(new Set(rawIds.filter((id): id is string => !!id && id !== me.id)));

        if (recipientIds.length > 0 && candidate && project) {
          const recipients = await prisma.user.findMany({
            where: { id: { in: recipientIds } },
            select: { id: true, name: true, openId: true, feishuUserId: true },
          });

          const card = buildOfferStatusCard({
            offerId: offer.id,
            candidateName: candidate.name,
            candidateId: candidate.id,
            projectId: project.id,
            projectTitle: project.title,
            position: offer.position,
            salary: offer.salary,
            status: data.status,
            fromStatus: offer.status,
            byUserName: me.name,
            note: data.note || null,
            url: `${appUrl()}/advisor/offers/${offer.id}`,
          });

          await Promise.all(recipients.map(async (r) => {
            const receiveId = r.openId || r.feishuUserId;
            if (!receiveId) {
              await prisma.feishuNotification.create({
                data: {
                  workspaceId: await resolveDefaultWorkspaceId(),
                  userId: r.id,
                  type: `offer_${data.status}`,
                  payload: JSON.stringify({ offerId: offer.id, status: data.status, reason: "no_feishu_openId" }),
                  status: "skipped",
                  errorMsg: "收件人无飞书 openId, 跳过推送",
                },
              }).catch(() => {});
              return;
            }
            const result = await sendFeishuCard(card, receiveId);
            await prisma.feishuNotification.create({
              data: {
                workspaceId: await resolveDefaultWorkspaceId(),
                userId: r.id,
                type: `offer_${data.status}`,
                payload: JSON.stringify({
                  offerId: offer.id,
                  candidateId: candidate.id,
                  projectId: project.id,
                  status: data.status,
                  fromStatus: offer.status,
                }),
                status: result.ok ? "sent" : "failed",
                feishuMsgId: result.messageId,
                errorMsg: result.error,
                sentAt: result.ok ? new Date() : null,
              },
            }).catch(() => {});
          }));
        }
      }
    } catch (notifyErr: any) {
      // 通知失败不影响 Offer 变更主流程
      console.warn("[offer PATCH notify] 失败:", notifyErr?.message);
    }

    return NextResponse.json({ ok: true, offer: updated, message: "Offer 已更新" });
  } catch (e: any) {
    return NextResponse.json({ error: "update_failed", message: e?.message || String(e) }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const me = getSession(req);
  if (!me) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });
  const offer = await (prisma as any).offer.findUnique({ where: { id: params.id } });
  if (!offer) return NextResponse.json({ error: "not_found", message: "Offer 不存在" }, { status: 404 });

  // 软删: 关闭 offer
  const perm = await canEditOffer(me.id, me.role, offer);
  if (!perm.allowed) {
    return NextResponse.json({ error: "forbidden", message: perm.reason }, { status: 403 });
  }

  try {
    const updated = await (prisma as any).offer.update({
      where: { id: params.id },
      data: {
        status: "closed",
        statusHistory: JSON.stringify([
          ...JSON.parse(offer.statusHistory || "[]"),
          { from: offer.status, to: "closed", by: me.id, at: new Date().toISOString() },
        ]),
      },
    });
    return NextResponse.json({ ok: true, offer: updated, message: "Offer 已关闭" });
  } catch (e: any) {
    return NextResponse.json({ error: "delete_failed", message: e?.message || String(e) }, { status: 500 });
  }
}
