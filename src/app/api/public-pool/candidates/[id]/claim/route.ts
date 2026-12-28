// AI Hunter · 公共人才库 · 候选人认领 API (v0.7.32 新增, v0.8.43 升级推飞书)
//
// POST /api/public-pool/candidates/[id]/claim
//   行为:
//     1. 候选人存在 + 当前 owner 不是自己 → 转移 ownerId = self.id
//     2. originalOwnerId 第一次认领时记录(原 owner), 后续二次认领保留(不覆盖)
//     3. 自己就是 owner → 409 already_mine
//     4. admin/finance 可看不能认领(只是统计权限)
//
// 权限: requireUser + 必须 role ∈ {advisor, leader, boss}
//
// v0.8.43 升级 (P2 #9 维护者 8/3 拍板):
//   - 认领成功后 fire-and-forget 推飞书给原 owner (sendNotifyCard)
//   - 缺凭证 (FEISHU_AI_HUNTER_APP_SECRET) graceful 返 { ok: false, error: "not_configured" }, 不阻塞主流程
//   - 二次认领 (已经是 claimed) 时也推飞书给"现 owner" (告诉他被二次认领)
//
// 风格: 跟 owner 改派 API 类似, 但权限放宽 (公共池谁都能认领), originalOwnerId 记录追溯

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { sendNotifyCard } from "@/lib/feishu-notify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteParams { params: Promise<{ id: string }>; }

export async function POST(_req: NextRequest, props: RouteParams) {
  const params = await props.params;
  let user;
  try { user = requireUser(_req); } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // admin/finance 不能认领 (只是统计权限)
  if (user.role === "admin" || user.role === "finance") {
    return NextResponse.json(
      { ok: false, error: "role_forbidden", message: `${user.role} 角色不能认领候选人` },
      { status: 403 }
    );
  }

  try {
    const candidate = await (prisma as any).candidate.findUnique({
      where: { id: params.id },
      select: { id: true, name: true, ownerId: true, originalOwnerId: true },
    });
    if (!candidate) {
      return NextResponse.json(
        { ok: false, error: "not_found", message: `候选人 ${params.id} 不存在` },
        { status: 404 }
      );
    }

    if (candidate.ownerId === user.id) {
      return NextResponse.json(
        { ok: false, error: "already_mine", message: `候选人 ${candidate.name} 已经是您的了` },
        { status: 409 }
      );
    }

    // 第一次认领: originalOwnerId = 老 owner, 后续不覆盖
    // 已经是 originalOwnerId 不为空, 说明之前被认领过, 保留原始 owner
    const newOriginalOwnerId = candidate.originalOwnerId || candidate.ownerId;

    const updated = await (prisma as any).candidate.update({
      where: { id: params.id },
      data: {
        ownerId: user.id,
        originalOwnerId: newOriginalOwnerId,
      },
      select: {
        id: true, name: true, ownerId: true, originalOwnerId: true, updatedAt: true,
        owner: { select: { id: true, name: true, openId: true } },
        originalOwner: { select: { id: true, name: true, openId: true } },
      },
    });

    // v0.8.43: fire-and-forget 推飞书给原 owner (跨用户提醒)
    // 不阻塞主流程, 失败不抛 (走 sendNotifyCard 内部 try/catch)
    const wasClaimed = !!candidate.originalOwnerId; // 二次认领
    const previousOwner = wasClaimed
      ? await (prisma as any).user.findUnique({ where: { id: candidate.ownerId }, select: { id: true, name: true, openId: true } }).catch(() => null)
      : (updated.originalOwnerId
          ? await (prisma as any).user.findUnique({ where: { id: candidate.originalOwnerId }, select: { id: true, name: true, openId: true } }).catch(() => null)
          : null);

    if (previousOwner?.openId) {
      const card = {
        config: { wide_screen_mode: true },
        header: {
          title: { tag: "plain_text", content: wasClaimed ? "候选人被二次认领" : "候选人被认领" },
          template: wasClaimed ? "orange" : "blue",
        },
        elements: [
          {
            tag: "div",
            text: {
              tag: "lark_md",
              content:
                `**候选人**: ${candidate.name}\n` +
                `**新认领人**: ${user.name || user.id} (${user.role})\n` +
                (wasClaimed
                  ? `**说明**: 此候选人之前已被认领, 现在被二次认领到 ${user.name} 名下`
                  : `**说明**: 候选人从您的"我的人选"移到公共池后被 ${user.name} 认领`),
            },
          },
          {
            tag: "note",
            elements: [
              { tag: "plain_text", content: `公共人才库 · 飞书通知由 ai-hunter P2 #9 自动发` },
            ],
          },
        ],
      };
      sendNotifyCard(card, previousOwner.openId).catch((e) =>
        console.warn("[claim] 飞书通知失败:", e?.message || String(e))
      );
    }

    return NextResponse.json({
      ok: true,
      message: `已认领候选人 ${candidate.name}`,
      candidate: {
        ...updated,
        claimed: !!updated.originalOwnerId && updated.originalOwnerId !== updated.ownerId,
      },
      notified: previousOwner?.openId ? true : false,
    });
  } catch (e: any) {
    if (e?.code === "P2025") {
      return NextResponse.json(
        { ok: false, error: "not_found", message: `候选人 ${params.id} 不存在` },
        { status: 404 }
      );
    }
    console.error("[claim] error:", e?.message);
    return NextResponse.json(
      { ok: false, error: "claim_failed", message: e?.message || "认领失败" },
      { status: 500 }
    );
  }
}
