// AI Hunter · 项目可见性 / 访问权限 helper (2026-12-24)
//
// 业务口径 (维护者):
//   - 项目只对「项目成员」可见: ownerId / mainConsultantId / ProjectMember 在册
//   - 不在项目里的人看不到项目列表、详情、看板、成员、候选人等
//   - admin 例外 (系统管理需要能看全部)
//   - 项目成员角色可编辑 (consultant / contributor / bd / owner)
//   - 2026-12-25 品聘借鉴: isShared=true 的项目「共享给全员」, 所有登录用户可见
//
// 注意: 本文件只做「读可见性」判定; 写权限 (改项目/管成员) 仍由 checkProjectEditor 控制。

import { prisma } from "./prisma";
import { getUserRoles } from "./user-roles";

export interface ProjectAccess {
  exists: boolean;
  canView: boolean;
  isAdmin: boolean;
  isOwnerOrMain: boolean;
  isMember: boolean;
  isShared: boolean;
  roles: string[];
}

export async function getProjectAccess(
  userId: string,
  projectId: string,
): Promise<ProjectAccess> {
  const user = await prisma.user
    .findUnique({ where: { id: userId }, select: { id: true, role: true } })
    .catch(() => null);
  const roles = await getUserRoles(userId).catch(() => [] as string[]);
  if (user?.role && !roles.includes(user.role)) roles.push(user.role);

  const project = await prisma.project
    .findUnique({
      where: { id: projectId },
      select: { id: true, ownerId: true, mainConsultantId: true, isShared: true },
    })
    .catch(() => null);
  if (!project) {
    return { exists: false, canView: false, isAdmin: false, isOwnerOrMain: false, isMember: false, isShared: false, roles };
  }

  const isAdmin = roles.includes("admin");
  const isOwnerOrMain =
    project.ownerId === userId || project.mainConsultantId === userId;
  const membership = await prisma.projectMember
    .findUnique({ where: { projectId_userId: { projectId, userId } }, select: { id: true } })
    .catch(() => null);
  const isMember = isOwnerOrMain || !!membership;
  // 2026-12-25 品聘借鉴: 共享给全员 —— isShared=true 时所有登录用户可查看
  const isShared = !!project.isShared;

  return {
    exists: true,
    canView: isAdmin || isMember || isShared,
    isAdmin,
    isOwnerOrMain,
    isMember,
    isShared,
    roles,
  };
}

/** 生成「项目列表」里当前用户可见的 Prisma where 条件 (admin 不限制) */
export async function visibleProjectWhere(userId: string): Promise<Record<string, unknown>> {
  const user = await prisma.user
    .findUnique({ where: { id: userId }, select: { role: true } })
    .catch(() => null);
  const roles = await getUserRoles(userId).catch(() => [] as string[]);
  if (user?.role && !roles.includes(user.role)) roles.push(user.role);
  if (roles.includes("admin")) return {};
  return {
    OR: [
      { ownerId: userId },
      { mainConsultantId: userId },
      { members: { some: { userId } } },
      // 2026-12-25 品聘借鉴: 共享给全员的项目对所有登录用户可见
      { isShared: true },
    ],
  };
}
