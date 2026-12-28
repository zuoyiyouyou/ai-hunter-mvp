// AI Hunter · 候选人项目阶段副作用 (v0.7.39 新增)
// 用途: 候选人 stage 推进后, 联动其他系统 (Offer / Invoice / 飞书通知 等)
// 触发: PATCH /api/admin/project-candidate/[id]/stage 末尾 fire-and-forget 调用
//
// 设计原则:
//   - fire-and-forget, 失败不抛 (不影响主 stage 推进)
//   - 每个 side effect 独立 try/catch
//   - 不阻塞响应, 调 .catch() 异步执行
//   - 后续可扩展 (left → 关闭在职状态 / onJob → 触发薪资系统 等)
//
// 当前实现:
//   - hired → 找该 candidate 在该 project 的所有 Offer, PATCH status=closed
//   - 其他阶段: noop

import type { PrismaClient } from "@prisma/client";

export interface SideEffectInput {
  pcId: string;              // ProjectCandidate.id
  fromStage: string;
  toStage: string;
  byUserId: string;
  prisma: PrismaClient;
}

/**
 * 候选人项目阶段推进的副作用
 *  - hired → 找该 candidate 在该 project 的所有 Offer, PATCH status=closed
 *  - 其他阶段: 暂时 noop
 *  - 失败不抛 (fire-and-forget, 不阻塞 stage 推进)
 */
export async function applyStageSideEffects(input: SideEffectInput): Promise<void> {
  const { pcId, toStage, prisma } = input;

  // 1. hired → 关闭所有相关 Offer
  if (toStage === "hired") {
    await onHiredCloseOffers(pcId, prisma);
    return;
  }

  // 2. 其他阶段: 暂时 noop
  // 后续可扩展:
  //   - rejected → 关闭该 candidate 在该 project 的所有 draft/issued Offer
  //   - onJob → 触发薪资系统
  //   - left → 关闭在职状态
}

/**
 * hired 副作用: 找该 candidate 在该 project 的所有 Offer, PATCH status=closed
 * 业务逻辑: 候选人入职了, 之前发过的 Offer 都算完成, 关闭
 */
async function onHiredCloseOffers(pcId: string, prisma: PrismaClient): Promise<void> {
  try {
    // 1. 拿 pc 知道 candidateId + projectId
    const pc = await (prisma as any).projectCandidate.findUnique({
      where: { id: pcId },
      select: { candidateId: true, projectId: true },
    });
    if (!pc) {
      console.warn(`[stage-side-effects] pc ${pcId} 不存在, 跳过`);
      return;
    }

    // 2. 找该 candidate 在该 project 的所有 Offer (非 closed/cancelled 的)
    const offers = await (prisma as any).offer.findMany({
      where: {
        candidateId: pc.candidateId,
        projectId: pc.projectId,
        // 任何状态都关 (draft/issued/accepted/invoiced 都算完成)
      },
      select: { id: true, status: true, position: true },
    });

    if (offers.length === 0) {
      return;
    }

    // 3. PATCH status=closed
    // 不调 /api 走 prisma 直接 update, 避免循环依赖
    const result = await (prisma as any).offer.updateMany({
      where: {
        id: { in: offers.map((o: any) => o.id) },
      },
      data: { status: "closed" },
    });

    console.log(
      `[stage-side-effects] pc ${pcId} → hired, 关闭 ${result.count} 个 Offer (candidateId=${pc.candidateId}, projectId=${pc.projectId})`
    );
  } catch (e: any) {
    console.error(`[stage-side-effects] onHiredCloseOffers 失败 (pcId=${pcId}):`, e?.message || e);
  }
}
