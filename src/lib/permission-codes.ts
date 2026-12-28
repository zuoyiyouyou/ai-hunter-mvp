// AI Hunter · 权限码常量 + 角色矩阵 (v0.7.33 新增)
//
// 来源: 路线 C 企业版 spec (维护者 2026-07-23), 6 角色 18 权限码
// 适配: AI Hunter 现状 5 角色 (advisor/leader/boss/admin/finance), 18 权限码按需映射
//
// 用法:
//   import { PermissionCode, ROLE_PERMISSION_MAP, hasPermission } from "@/lib/permission-codes";
//   if (hasPermission(user, PermissionCode.CLIENT_EDIT)) { ... }
//
// v0.7.33 决策:
//   - 5 角色覆盖维护者 1 人 5 角色场景 (u-1 advisor / u-7 leader / u-8 boss / u-9 admin / u-10 finance)
//   - 单 workspace, 不引入 tenant_id
//   - 权限矩阵以"角色 → 权限列表"形式, 跟现状 requireBusinessUser 保持一致 (advisor/leader/boss 有业务权限)
//   - 暂不引入 sys_admin / legal 角色 (4 角色 + finance 够用)

export enum PermissionCode {
  // 用户管理
  USER_CREATE = "user:create",
  USER_DELETE = "user:delete",
  USER_UPDATE_ROLE = "user:update_role",

  // 客户管理
  CLIENT_VIEW_ALL = "client:view_all",
  CLIENT_EDIT = "client:edit",
  CLIENT_MERGE = "client:merge",

  // 委托单 / 项目
  ASSIGNMENT_VIEW_ALL = "assignment:view_all",
  ASSIGNMENT_ASSIGN = "assignment:assign",  // 派发给顾问
  ASSIGNMENT_FEE_OVERRIDE = "assignment:fee_override",  // 改费率

  // 人才库
  CANDIDATE_EXPORT = "candidate:export",
  CANDIDATE_BLACKLIST = "candidate:blacklist",

  // 推荐与佣金
  PLACEMENT_APPROVE = "placement:approve",  // 审核推荐报告
  COMMISSION_CONFIRM = "commission:confirm",
  COMMISSION_PAY = "commission:pay",

  // 财务
  INVOICE_CREATE = "invoice:create",
  PAYMENT_RECORD = "payment:record",

  // 合规
  COMPLIANCE_AUDIT = "compliance:audit",
  DATA_PURGE = "data:purge",  // GDPR
}

// 全部 18 个权限码列表 (用于 admin 看 "所有权限")
export const ALL_PERMISSIONS: PermissionCode[] = Object.values(PermissionCode);

// 5 角色 → 权限码 矩阵
// 来源: 维护者路线 C spec ROLE_PERMISSION_MAP 适配版
// - advisor (顾问): 基础业务操作, 没 view_all
// - leader (团队 Leader): 团队管理 + 审批权
// - boss (公司老板): 全公司, 无 user:create/delete
// - admin (系统管理员): 全部权限
// - finance (财务): 财务 + 佣金 + 发票
export const ROLE_PERMISSION_MAP: Record<string, PermissionCode[]> = {
  advisor: [
    // 顾问只做基础业务 (无 view_all 范围)
    // 等同于现状 requireBusinessUser 行为
  ],
  leader: [
    PermissionCode.USER_CREATE,         // 可加团队成员
    PermissionCode.ASSIGNMENT_VIEW_ALL,  // 看团队全部
    PermissionCode.ASSIGNMENT_ASSIGN,    // 派单
    PermissionCode.PLACEMENT_APPROVE,   // 审核推荐报告
  ],
  boss: [
    PermissionCode.CLIENT_VIEW_ALL,
    PermissionCode.ASSIGNMENT_VIEW_ALL,
    PermissionCode.ASSIGNMENT_FEE_OVERRIDE,  // 改费率
    PermissionCode.PLACEMENT_APPROVE,
    PermissionCode.COMMISSION_CONFIRM,
    PermissionCode.COMMISSION_PAY,
    PermissionCode.INVOICE_CREATE,
    PermissionCode.PAYMENT_RECORD,
    // boss 无 user:create/delete, 只能审批
  ],
  admin: ALL_PERMISSIONS,  // 全部
  finance: [
    PermissionCode.COMMISSION_CONFIRM,
    PermissionCode.COMMISSION_PAY,
    PermissionCode.INVOICE_CREATE,
    PermissionCode.PAYMENT_RECORD,
  ],
  // legal: 暂不实现 (路线 C 长期)
  // legal: [
  //   PermissionCode.COMPLIANCE_AUDIT,
  //   PermissionCode.DATA_PURGE,
  //   PermissionCode.CLIENT_VIEW_ALL,
  //   PermissionCode.CANDIDATE_BLACKLIST,
  // ],
};

/**
 * 核心 helper: 查 user 是否有 permission code
 * @param user Role 字符串 (从 cookie 的 User.role 拿)
 * @param code 权限码
 */
export function hasPermission(role: string | null | undefined, code: PermissionCode): boolean {
  if (!role) return false;
  const perms = ROLE_PERMISSION_MAP[role] || [];
  return perms.includes(code);
}

/**
 * 查 user 多个权限码 (任一满足)
 */
export function hasAnyPermission(role: string | null | undefined, codes: PermissionCode[]): boolean {
  if (!role) return false;
  return codes.some((c) => hasPermission(role, c));
}

/**
 * 查 user 多个权限码 (全部满足)
 */
export function hasAllPermissions(role: string | null | undefined, codes: PermissionCode[]): boolean {
  if (!role) return false;
  return codes.every((c) => hasPermission(role, c));
}

/**
 * 返 user 角色的所有权限码 (前端 usePermission hook 用)
 */
export function getRolePermissions(role: string | null | undefined): PermissionCode[] {
  if (!role) return [];
  return ROLE_PERMISSION_MAP[role] || [];
}
