// AI Hunter · 保证期未通过 → 财务退款/业绩回冲联动 (2026-12-27)
//
// 用途: 候选人保证期未通过时, 自动创建一张待办 Task 提醒顾问/财务核对退款与业绩回冲.
//   - 幂等: 同候选人已有未完成 (NEEDS-ACTION / IN-PROCESS) 且标题以「保证期未通过」开头的 Task → 直接复用
//   - 关联发票: Offer (candidateId + projectId) → InvoiceOffer / Offer.invoiceId → Invoice 清单
//   - 全程 try/catch, 失败只返回 { created: false, error }, 不抛出 (不阻断 stage 流转)

import { prisma } from "./prisma";

export type ProbationRefundTaskResult = {
  created: boolean;
  taskId?: string;
  error?: string;
};

const TITLE_PREFIX = "保证期未通过";

export async function createProbationFailedRefundTask(opts: {
  candidateId: string;
  projectId: string;
  byUserId?: string | null;
  candidateName?: string;
}): Promise<ProbationRefundTaskResult> {
  try {
    const candidateId = String(opts?.candidateId || "").trim();
    const projectId = String(opts?.projectId || "").trim();
    if (!candidateId || !projectId) {
      return { created: false, error: "missing_candidate_or_project" };
    }
    const db = prisma as any;

    const project = await db.project.findUnique({
      where: { id: projectId },
      select: { id: true, workspaceId: true, title: true, ownerId: true, mainConsultantId: true },
    });
    if (!project) return { created: false, error: "project_not_found" };

    const pc = await db.projectCandidate.findUnique({
      where: { projectId_candidateId: { projectId, candidateId } },
      select: { id: true, candidate: { select: { id: true, name: true } } },
    });
    if (!pc) return { created: false, error: "project_candidate_not_found" };

    // 幂等: 已有未完成的「保证期未通过」待办 → 直接复用
    const existing = await db.task.findFirst({
      where: {
        candidateId,
        status: { in: ["NEEDS-ACTION", "IN-PROCESS"] },
        title: { startsWith: TITLE_PREFIX },
      },
      select: { id: true },
    });
    if (existing) return { created: false, taskId: existing.id };

    const candidateName = String(opts?.candidateName || pc.candidate?.name || candidateId).trim();

    // 该候选人在该项目下的 Offer → 关联发票 (InvoiceOffer 多对多 + Offer.invoiceId 主关联)
    const offers = await db.offer.findMany({
      where: { candidateId, projectId },
      select: { id: true, position: true, invoiceId: true },
    });
    const offerIds = offers.map((o: any) => o.id);
    const invoiceLinks = offerIds.length
      ? await db.invoiceOffer.findMany({
          where: { offerId: { in: offerIds } },
          select: { invoiceId: true },
        })
      : [];
    const invoiceIds = Array.from(
      new Set(
        [
          ...invoiceLinks.map((l: any) => l.invoiceId),
          ...offers.map((o: any) => o.invoiceId),
        ].filter(Boolean)
      )
    ) as string[];
    const invoices = invoiceIds.length
      ? await db.invoice.findMany({
          where: { id: { in: invoiceIds } },
          select: { id: true, invoiceNumber: true, amount: true, status: true, refundAmount: true, kind: true },
          orderBy: { createdAt: "asc" },
        })
      : [];

    const projectTitle = String(project.title || projectId).trim();
    const invoiceLines = invoices.length
      ? invoices
          .map((iv: any) => {
            const amt = Number(iv.amount) || 0;
            const refunded = Number(iv.refundAmount) > 0;
            const refundText = refunded
              ? `已登记退款 ¥${Number(iv.refundAmount).toLocaleString()}`
              : "未登记退款";
            return `- 发票 ${iv.invoiceNumber || iv.id}：金额 ¥${amt.toLocaleString()}（状态 ${iv.status}${iv.kind ? " / " + iv.kind : ""}，${refundText}）`;
          })
          .join("\n")
      : "未找到关联已开发票，请人工核对";

    const description = [
      `候选人：${candidateName}（${candidateId}）`,
      `项目：${projectTitle}（${projectId}）`,
      "关联发票清单：",
      invoiceLines,
      "请财务核对退款金额，并确认顾问业绩是否需要回冲。",
    ].join("\n");

    const dueDate = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
    const task = await db.task.create({
      data: {
        workspaceId: project.workspaceId,
        title: TITLE_PREFIX + "：请确认退款/业绩回冲 · " + projectTitle,
        description,
        assigneeId: project.mainConsultantId || project.ownerId,
        ownerId: opts?.byUserId || project.ownerId,
        candidateId,
        priority: 3,
        dueDate,
        status: "NEEDS-ACTION",
      },
    });
    return { created: true, taskId: task.id };
  } catch (e: any) {
    return { created: false, error: e?.message || "unknown_error" };
  }
}
