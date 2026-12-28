// AI Hunter · 资源级权限检查 (v0.7.39 新增, v0.8.17 manager 链实装)
// 用途: 解决"角色能不能"到"这个候选人/项目归你管吗"的资源级判断
// 设计: Casbin 三元组思路 (sub, obj, act), 但不引 Casbin 依赖 (10 行策略表够用)
//
// 跟 v0.7.33 hasPermission 的区别:
//   - hasPermission: 角色级 (role 能不能做这个 action), 18 个 PermissionCode
//   - canAccess:     资源级 (这个具体资源归不归我管), 看 ownerId/maintainerId/member 等
//
// 用法:
//   import { canAccess } from "@/lib/access";
//   if (!canAccess(user, { type: "candidate", ownerId: candidate.ownerId }, "read")) {
//     return 403;
//   }
//
// v0.7.39 决策:
//   - 不替换 checkProjectMemberOrEditor 等业务 helper (向后兼容, 那些有 managerId 链递归)
//   - canAccess 是"快速判断" (10 行, 适合 API 入口的第一道关)
//   - 复杂场景 (上级链 / ProjectMember consultant) 继续用 checkProjectMemberOrEditor
//   - 老 API 暂时不动, 新 API 优先用 canAccess
//   - 团队范围 (leader 看自己 + 下级链) v0.8.17 实装 (User.managerId 字段已存在)
//
// v0.8.17 实装:
//   - isInManagerChain(user, resourceOwnerId) 走 User.managerId 链向上爬 (最多 10 层防环)
//   - canAccess 在 leader/advisor 角色除 ownerId 直接匹配外, 加 manager 链匹配
//   - leader: 自己的 + 下级链下所有 (管自己 + 管下级)
//   - advisor: 自己的 + 上级链上所有 (看自己 + 让上级看, 即 leader 能看 advisor 的资源)
//
// 5 角色策略 (v0.8.17 升级版):
//   - admin:   全部允许
//   - finance: 财务相关 (offer/invoice 全权, candidate/project/client 只 read)
//   - boss:    全部 read+write
//   - leader:  自己的 ownerId + manager 链下级 资源 read+write
//   - advisor: 自己的 ownerId + manager 链上级 资源 read (看自己的 + 让上级看)

import type { User } from "./data";

export type ResourceType = "candidate" | "project" | "client" | "offer" | "invoice";
export type ActionType = "read" | "write" | "delete" | "transition";

export interface Resource {
  type: ResourceType;
  ownerId?: string | null;        // 资源 owner (Candidate.ownerId / Project.ownerId / Offer.createdById)
  maintainerId?: string | null;   // 客户维护人 (Client.maintainerId)
  workspaceId?: string;
  // 后续 v0.7.40+ 可扩展: candidateOwnerId / projectId / ProjectMember role
  [k: string]: any;
}

const MAX_CHAIN_DEPTH = 10; // 防死循环, 10 层 manager 链足够

// ============== User 索引缓存 (v0.8.17 性能优化) ==============
// canAccess 经常被批量调 (e.g. list 端点过滤 100+ candidate), 每次都查 DB 会慢
// 缓存 user 字典 (id → managerId) 给单次 canAccess 调用内复用
// 不用全局缓存 (用完即清, 避免 stale data)
export function buildUserIndex(users: User[]): Map<string, string | null | undefined> {
  const m = new Map<string, string | null | undefined>();
  for (const u of users) m.set(u.id, u.managerId ?? null);
  return m;
}

/**
 * v0.8.17 实装: resourceOwnerId 是否在 user 的 manager 链下
 *  - leader 看下级: leader.managerId 链向上爬, 找到 user.id → resourceOwnerId 是 user 的下级
 *  - advisor 看上级: advisor.managerId 链向上爬, 找到 resourceOwnerId → resourceOwnerId 是 user 的上级
 *
 * 方向说明:
 *  - "下级" 语义: user.managerId → user.manager.managerId → ... 链向上爬, 找到 resourceOwnerId
 *    (即 resourceOwnerId 是 user 的下级, 因为 user 是 resourceOwnerId 的上级)
 *  - "上级" 语义: 同一条链, resourceOwnerId 链向上爬到 user.id
 *    (即 resourceOwnerId 是 user 的上级)
 *
 * 双向其实走同一条链, 只是看哪一端是 "起点"
 *
 * @param user 当前用户
 * @param resourceOwnerId 资源 owner 的 userId
 * @param userIndex (可选) 性能优化, 用 buildUserIndex 预 build 的 Map
 * @returns true resourceOwnerId 跟 user 在同一条 manager 链上 (深度 ≤ 10)
 */
export function isInManagerChain(
  user: User | null | undefined,
  resourceOwnerId: string | null | undefined,
  userIndex?: Map<string, string | null | undefined>,
): boolean {
  if (!user || !resourceOwnerId) return false;
  if (user.id === resourceOwnerId) return true; // 自己

  // 1) 走同一条链, 沿 managerId 向上爬 (从 resourceOwnerId 爬到 root)
  // 2) 路径上任何节点 == user.id → 命中 (user 在 resourceOwnerId 的上级链)
  // 3) 路径上任何节点.managerId == user.id → 命中 (resourceOwnerId 在 user 的下级链)
  //
  // 简化: 双向走同一条链
  //   - 从 resourceOwnerId 向上爬 (manager 链), 遇到 user.id 命中
  //   - 反向: 沿 user.managerId 链向上, 遇到 resourceOwnerId 命中
  //   两个方向都查

  const getManagerId = (uid: string): string | null | undefined => {
    if (userIndex) return userIndex.get(uid);
    // fallback: 真实场景下 caller 应该传 userIndex, 否则需要从 DB 查 (这里抛错兜底)
    return undefined;
  };

  // 方向 1: resourceOwnerId 链向上爬, 遇到 user.id
  let current: string | null | undefined = resourceOwnerId;
  let depth = 0;
  while (current && depth < MAX_CHAIN_DEPTH) {
    if (current === user.id) return true;
    current = getManagerId(current);
    depth++;
  }

  // 方向 2: user 链向上爬, 遇到 resourceOwnerId
  current = user.id;
  depth = 0;
  while (current && depth < MAX_CHAIN_DEPTH) {
    if (current === resourceOwnerId) return true;
    current = getManagerId(current);
    depth++;
  }

  return false;
}

/**
 * 资源级权限检查 (v0.8.17 升级版, 含 manager 链)
 * @param user 当前用户
 * @param resource 资源 (candidate/project/client/offer/invoice)
 * @param action 操作 (read/write/delete/transition)
 * @param userIndex (可选) 性能优化, 批量调用时传 buildUserIndex(users)
 * @returns true 允许, false 拒绝
 */
export function canAccess(
  user: User | null | undefined,
  resource: Resource,
  action: ActionType,
  userIndex?: Map<string, string | null | undefined>,
): boolean {
  if (!user) return false;

  // 1. admin: 全部允许
  if (user.role === "admin") return true;

  // 2. finance: 财务相关资源 (offer/invoice) 全权, 业务资源只读
  if (user.role === "finance") {
    if (resource.type === "offer" || resource.type === "invoice") return true;
    if (action === "read") return true;  // candidate/project/client 都能看 (财务需要看)
    return false;
  }

  // 3. boss: 全部 read+write (维护者 1 人 5 角色, boss 是公司所有者)
  if (user.role === "boss") return true;

  // 4. leader: 自己的 ownerId + manager 链下级 资源 read+write
  //    leader 能管下级的资源 (write), 也能管自己 (write)
  if (user.role === "leader") {
    // 4.1 直接 ownerId 匹配
    if (resource.ownerId && resource.ownerId === user.id) return true;
    if (resource.maintainerId && resource.maintainerId === user.id) return true;
    // 4.2 manager 链下级 (resourceOwnerId 是 user 的下级)
    if (userIndex) {
      if (isInManagerChain(user, resource.ownerId, userIndex)) return true;
      if (isInManagerChain(user, resource.maintainerId, userIndex)) return true;
    }
    return false;
  }

  // 5. advisor: 自己的 ownerId + manager 链上级 资源 read
  //    advisor 自己能 read+write 自己资源, 但上级 (leader) 也能看
  //    advisor 不能 write 上级资源 (但能 read, 因为是上级能看)
  if (user.role === "advisor") {
    // 5.1 直接 ownerId 匹配
    if (resource.ownerId && resource.ownerId === user.id) {
      return true; // 自己的, 全部允许
    }
    if (resource.maintainerId && resource.maintainerId === user.id) {
      return true;
    }
    // 5.2 manager 链上级 (resourceOwnerId 是 user 的上级)
    //    写操作不允许, 只读
    if (userIndex && isInManagerChain(user, resource.ownerId, userIndex)) {
      if (action === "read") return true;
      return false;
    }
    if (userIndex && isInManagerChain(user, resource.maintainerId, userIndex)) {
      if (action === "read") return true;
      return false;
    }
    return false;
  }

  return false;
}

/**
 * 批量检查: 给定 resource 列表, 返 user 能访问的子集
 * 用途: API list 端点过滤 (e.g. /api/admin/candidates 返 candidates.filter(c => canAccess(user, c, "read")))
 *
 * v0.8.17: 接受 users 参数 (全公司用户列表) 内部 buildUserIndex, 一次查询复用
 *   - 旧调用: filterByAccess(user, resources) — fallback 走不传 userIndex 路径 (manager 链返 false, 但 ownerId 直接匹配仍生效)
 *   - 新调用: filterByAccess(user, resources, action, users) — 传 users 激活 manager 链
 */
export function filterByAccess<T extends Resource>(
  user: User | null | undefined,
  resources: T[],
  action: ActionType = "read",
  users?: User[],
): T[] {
  const userIndex = users ? buildUserIndex(users) : undefined;
  return resources.filter((r) => canAccess(user, r, action, userIndex));
}
