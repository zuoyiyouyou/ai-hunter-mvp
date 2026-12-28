// AI Hunter · 用户管理字段校验 (2026-12-15)
//
// 给「用户管理页」新增的两个字段做后端校验：
//   1. 飞书 openId: 绑定后该用户才能收到飞书通知 (待审核 / 审核结果等)
//   2. 直属上级 managerId: 项目职位审核的审核人来源 (User.managerId)
//
// 复用现有 /api/admin/feishu-bind 的格式口径，并把写入两处接口的校验收敛到一处。

import { prisma } from "@/lib/prisma";

/** 飞书 openId 校验结果 */
export type OpenIdParseResult =
  | { ok: true; value: string | null }
  | { ok: false; message: string };

/**
 * 解析 / 校验飞书 openId 输入。
 * 规则与 /api/admin/feishu-bind 一致：非空时需满足 ou_ 开头十六进制 或 长度 ≥ 8。
 * 空字符串 / null → 视为解除绑定 (null)。
 */
export function parseOpenIdInput(raw: unknown): OpenIdParseResult {
  if (raw === undefined) return { ok: true, value: null };
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false, message: "openId 必须是字符串" };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  if (!/^ou_[a-f0-9]+$/i.test(trimmed) && trimmed.length < 8) {
    return { ok: false, message: "openId 格式无效，应为 ou_xxx（至少 8 字符）" };
  }
  return { ok: true, value: trimmed };
}

/**
 * 检查 openId 是否被其他用户占用。传入 selfUserId 时排除自己。
 * 返回占用者或 null。
 */
export async function findOpenIdConflict(
  openId: string,
  selfUserId?: string
): Promise<{ id: string; name: string } | null> {
  const where: any = { openId };
  if (selfUserId) where.NOT = { id: selfUserId };
  const row = await (prisma as any).user.findFirst({
    where,
    select: { id: true, name: true },
  });
  return row || null;
}

/** 直属上级校验失败结果 */
export type ManagerResolveResult =
  | { ok: true; value: string | null }
  | { ok: false; status: number; error: string; message: string };

/**
 * 解析 / 校验直属上级输入。
 *   - 空 / null → 解除 (null)
 *   - 不能是自己
 *   - 目标用户必须存在、在职、且在同一 workspace
 *   - 沿 manager 链不得形成环
 * selfUserId: 编辑场景传被编辑者的 userId；新建场景传 null。
 */
export async function resolveManagerIdInput(args: {
  raw: unknown;
  selfUserId: string | null;
  workspaceId: string;
}): Promise<ManagerResolveResult> {
  const { raw, selfUserId, workspaceId } = args;
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") {
    return { ok: false, status: 400, error: "invalid_manager", message: "managerId 必须是字符串" };
  }
  const managerId = raw.trim();
  if (!managerId) return { ok: true, value: null };
  if (selfUserId && managerId === selfUserId) {
    return { ok: false, status: 400, error: "invalid_manager", message: "不能把用户自己设为直属上级" };
  }

  const manager = await (prisma as any).user.findUnique({
    where: { id: managerId },
    select: { id: true, name: true, status: true, workspaceId: true, managerId: true },
  });
  if (!manager) {
    return { ok: false, status: 400, error: "invalid_manager", message: `直属上级 ${managerId} 不存在` };
  }
  if (manager.status && manager.status !== "active") {
    return { ok: false, status: 400, error: "invalid_manager", message: `直属上级 ${manager.name || managerId} 当前不是在职状态，不能设为直属上级` };
  }
  if (manager.workspaceId && manager.workspaceId !== workspaceId) {
    return { ok: false, status: 400, error: "invalid_manager", message: "直属上级必须与当前用户属于同一工作区" };
  }

  // 环检测: 从 manager 沿着 managerId 向上走, 若遇到 selfUserId 则成环
  if (selfUserId) {
    let cursor: string | null = manager.managerId ?? null;
    let steps = 0;
    while (cursor && steps < 50) {
      if (cursor === selfUserId) {
        return { ok: false, status: 400, error: "invalid_manager", message: "直属上级关系中不能形成循环" };
      }
      const up = await (prisma as any).user.findUnique({
        where: { id: cursor },
        select: { managerId: true },
      }).catch(() => null);
      cursor = up?.managerId ?? null;
      steps++;
    }
  }

  return { ok: true, value: managerId };
}
