// AI Hunter · 状态流转集中校验 (v0.7.33 新增)
// 路线 C 来源: 维护者 2026-07-23 spec (workflow_engine.transition 适配版)
//
// 用途:
//   替代散在 50+ route handler 里的 stage PATCH + 手动校验
//   集中定义每种 entity 的 from→to 允许的角色 + 条件
//
// 用法:
//   import { transitionStage, ENTITY_TYPES, CandidateStatus } from "@/lib/workflow";
//   const r = await transitionStage({
//     entity: ENTITY_TYPES.PROJECT_CANDIDATE,
//     from: "sourced",
//     to: "screened",
//     userRole: user.role,
//   });
//   if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 });
//
//   // 校验通过后, 真正的 PATCH 由 caller 写
//   await prisma.projectCandidate.update({ where: { id }, data: { stage: "screened" } });
//
// v0.7.33 决策:
//   - 不强制改造现有 API (向后兼容, 老的 PATCH route 继续用)
//   - 新 API 优先用 transitionStage 集中校验
//   - 状态定义跟现状 PATCH 行为保持一致
//   - 返 { ok, error?, fromRole? } 让 caller 决定怎么写 db
//   - 不带副作用 (发邮件/推飞书), 那是 caller 责任
//
// 涵盖状态机 (维护者 15 条业务规则相关):
//   - CandidateStatus: v0.7.28 6 状态 (active/passive/interviewing/offered/placed/archived)
//   - ProjectCandidateStage: v0.7.7.12 5 主状态 (sourced/screened/interview/offered/hired)
//     + 旁路 (rejected/paused/closed/onJob/left)
//   - OfferStatus: v0.7.9.3 5 状态 (draft/issued/accepted/invoiced/closed)
//   - InvoiceStatus: v0.7.9.3 4 状态 (requested/issued/paid/cancelled)
//   - InterviewStatus: v0.7.34 4 状态 (scheduled/done/cancelled/no_show)

import { PermissionCode, hasPermission, hasAnyPermission } from "./permission-codes";

// ============== 实体类型 ==============

export const ENTITY_TYPES = {
  CANDIDATE: "candidate",
  PROJECT_CANDIDATE: "project_candidate",
  OFFER: "offer",
  INVOICE: "invoice",
  INTERVIEW: "interview",
} as const;
export type EntityType = (typeof ENTITY_TYPES)[keyof typeof ENTITY_TYPES];

// ============== 状态枚举 (string union, 跟 prisma 一致) ==============

export const CandidateStatus = {
  active: "active",
  passive: "passive",
  interviewing: "interviewing",
  offered: "offered",
  placed: "placed",
  archived: "archived",
} as const;
export type CandidateStatus = (typeof CandidateStatus)[keyof typeof CandidateStatus];

export const ProjectCandidateStage = {
  sourced: "sourced",
  screened: "screened",
  interview: "interview",
  offered: "offered",
  hired: "hired",
  rejected: "rejected",
  paused: "paused",
  closed: "closed",
  onJob: "onJob",
  left: "left",
} as const;
export type ProjectCandidateStage = (typeof ProjectCandidateStage)[keyof typeof ProjectCandidateStage];

export const OfferStatus = {
  draft: "draft",
  issued: "issued",
  accepted: "accepted",
  invoiced: "invoiced",
  closed: "closed",
} as const;
export type OfferStatus = (typeof OfferStatus)[keyof typeof OfferStatus];

export const InvoiceStatus = {
  requested: "requested",
  issued: "issued",
  paid: "paid",
  cancelled: "cancelled",
} as const;
export type InvoiceStatus = (typeof InvoiceStatus)[keyof typeof InvoiceStatus];

export const InterviewStatus = {
  scheduled: "scheduled",
  done: "done",
  cancelled: "cancelled",
  no_show: "no_show",
} as const;
export type InterviewStatus = (typeof InterviewStatus)[keyof typeof InterviewStatus];

// ============== 流转定义 ==============

export interface Transition {
  /** 起始状态 */
  from: string;
  /** 目标状态 */
  to: string;
  /** 允许的角色 (空数组 = 任何已登录) */
  allowedRoles: string[];
  /** 需要的权限码 (空数组 = 不要权限) */
  requiredPermissions: PermissionCode[];
  /** 条件函数 (entity 上下文, 返 true 允许), undefined 永远允许 */
  condition?: (ctx: TransitionContext) => boolean | Promise<boolean>;
  /** 流转名 (前端展示用) */
  label?: string;
}

export interface TransitionContext {
  entity: EntityType;
  entityId: string;
  fromStatus: string;
  toStatus: string;
  userId: string;
  userRole: string;
  /** 附加上下文 (e.g. candidate.ownerId, project.id), caller 传 */
  extra?: Record<string, any>;
}

export interface TransitionResult {
  ok: boolean;
  error?: string;
  code?: "invalid_from" | "invalid_to" | "no_transition" | "role_forbidden" | "permission_required" | "condition_failed";
}

// ============== Candidate 状态机 (v0.7.28) ==============

const CANDIDATE_TRANSITIONS: Transition[] = [
  // active ↔ passive
  { from: "active", to: "passive", allowedRoles: ["advisor", "leader", "boss", "admin"], requiredPermissions: [], label: "转为被动" },
  { from: "passive", to: "active", allowedRoles: ["advisor", "leader", "boss", "admin"], requiredPermissions: [], label: "重新激活" },
  // active → interviewing (有面试)
  { from: "active", to: "interviewing", allowedRoles: ["advisor", "leader", "boss"], requiredPermissions: [], label: "进入面试" },
  { from: "interviewing", to: "active", allowedRoles: ["advisor", "leader", "boss"], requiredPermissions: [], label: "面试结束 (回到活跃)" },
  // interviewing → offered
  { from: "interviewing", to: "offered", allowedRoles: ["leader", "boss"], requiredPermissions: [], label: "发 Offer" },
  { from: "offered", to: "interviewing", allowedRoles: ["leader", "boss"], requiredPermissions: [], label: "撤回 Offer" },
  // offered → placed
  { from: "offered", to: "placed", allowedRoles: ["leader", "boss", "finance"], requiredPermissions: [], label: "入职" },
  // 任何 → archived
  { from: "active", to: "archived", allowedRoles: ["leader", "boss", "admin"], requiredPermissions: [], label: "归档" },
  { from: "passive", to: "archived", allowedRoles: ["leader", "boss", "admin"], requiredPermissions: [], label: "归档" },
  { from: "rejected", to: "archived", allowedRoles: ["leader", "boss", "admin"], requiredPermissions: [], label: "归档" },
];

// ============== ProjectCandidate 状态机 (v0.7.7.12) ==============

const PROJECT_CANDIDATE_TRANSITIONS: Transition[] = [
  // 主流程
  { from: "sourced", to: "screened", allowedRoles: ["advisor", "leader", "boss"], requiredPermissions: [], label: "已沟通" },
  { from: "screened", to: "interview", allowedRoles: ["advisor", "leader", "boss"], requiredPermissions: [], label: "进入面试" },
  { from: "interview", to: "offered", allowedRoles: ["leader", "boss"], requiredPermissions: [PermissionCode.PLACEMENT_APPROVE], label: "发 Offer" },
  { from: "offered", to: "hired", allowedRoles: ["leader", "boss", "finance"], requiredPermissions: [PermissionCode.COMMISSION_CONFIRM], label: "确认入职" },
  // 旁路
  { from: "sourced", to: "rejected", allowedRoles: ["advisor", "leader", "boss"], requiredPermissions: [], label: "不合适" },
  { from: "screened", to: "rejected", allowedRoles: ["advisor", "leader", "boss"], requiredPermissions: [], label: "不合适" },
  { from: "interview", to: "rejected", allowedRoles: ["leader", "boss"], requiredPermissions: [], label: "面试未通过" },
  { from: "offered", to: "rejected", allowedRoles: ["leader", "boss"], requiredPermissions: [], label: "Offer 拒接" },
  { from: "hired", to: "onJob", allowedRoles: ["leader", "boss", "finance"], requiredPermissions: [], label: "在职" },
  { from: "onJob", to: "left", allowedRoles: ["leader", "boss", "finance"], requiredPermissions: [], label: "离职" },
  // 暂停
  { from: "sourced", to: "paused", allowedRoles: ["advisor", "leader", "boss"], requiredPermissions: [], label: "暂停" },
  { from: "screened", to: "paused", allowedRoles: ["advisor", "leader", "boss"], requiredPermissions: [], label: "暂停" },
  { from: "paused", to: "sourced", allowedRoles: ["advisor", "leader", "boss"], requiredPermissions: [], label: "恢复" },
  // 关闭
  { from: "rejected", to: "closed", allowedRoles: ["leader", "boss", "admin"], requiredPermissions: [], label: "关闭" },
];

// ============== Offer 状态机 (v0.7.9.3) ==============

const OFFER_TRANSITIONS: Transition[] = [
  { from: "draft", to: "issued", allowedRoles: ["advisor", "leader", "boss"], requiredPermissions: [PermissionCode.PLACEMENT_APPROVE], label: "发出 Offer" },
  { from: "issued", to: "accepted", allowedRoles: ["leader", "boss"], requiredPermissions: [PermissionCode.COMMISSION_CONFIRM], label: "候选人接受" },
  { from: "issued", to: "closed", allowedRoles: ["leader", "boss"], requiredPermissions: [], label: "候选人拒接" },
  { from: "accepted", to: "invoiced", allowedRoles: ["finance"], requiredPermissions: [PermissionCode.INVOICE_CREATE], label: "开票" },
  { from: "invoiced", to: "closed", allowedRoles: ["finance"], requiredPermissions: [PermissionCode.COMMISSION_PAY], label: "佣金入账" },
];

// ============== Invoice 状态机 (v0.7.9.3) ==============

const INVOICE_TRANSITIONS: Transition[] = [
  { from: "requested", to: "issued", allowedRoles: ["finance"], requiredPermissions: [PermissionCode.INVOICE_CREATE], label: "开票" },
  { from: "issued", to: "paid", allowedRoles: ["finance", "boss"], requiredPermissions: [PermissionCode.PAYMENT_RECORD], label: "回款到账" },
  { from: "issued", to: "cancelled", allowedRoles: ["finance", "boss"], requiredPermissions: [], label: "取消发票" },
  { from: "requested", to: "cancelled", allowedRoles: ["finance", "boss"], requiredPermissions: [], label: "取消" },
];

// ============== Interview 状态机 (v0.7.34) ==============

const INTERVIEW_TRANSITIONS: Transition[] = [
  { from: "scheduled", to: "done", allowedRoles: ["advisor", "leader", "boss"], requiredPermissions: [], label: "面试完成" },
  { from: "scheduled", to: "cancelled", allowedRoles: ["advisor", "leader", "boss"], requiredPermissions: [], label: "取消面试" },
  { from: "scheduled", to: "no_show", allowedRoles: ["advisor", "leader", "boss"], requiredPermissions: [], label: "候选人未到场" },
];

// ============== 流转表 ==============

const STATE_MACHINES: Record<EntityType, Transition[]> = {
  [ENTITY_TYPES.CANDIDATE]: CANDIDATE_TRANSITIONS,
  [ENTITY_TYPES.PROJECT_CANDIDATE]: PROJECT_CANDIDATE_TRANSITIONS,
  [ENTITY_TYPES.OFFER]: OFFER_TRANSITIONS,
  [ENTITY_TYPES.INVOICE]: INVOICE_TRANSITIONS,
  [ENTITY_TYPES.INTERVIEW]: INTERVIEW_TRANSITIONS,
};

/** 所有 valid 状态列表 (用于校验 from/to 是合法值) */
const VALID_STATES: Record<EntityType, string[]> = {
  [ENTITY_TYPES.CANDIDATE]: Object.values(CandidateStatus),
  [ENTITY_TYPES.PROJECT_CANDIDATE]: Object.values(ProjectCandidateStage),
  [ENTITY_TYPES.OFFER]: Object.values(OfferStatus),
  [ENTITY_TYPES.INVOICE]: Object.values(InvoiceStatus),
  [ENTITY_TYPES.INTERVIEW]: Object.values(InterviewStatus),
};

// ============== 校验函数 ==============

/**
 * 检查 from→to 是否合法 (返回 Transition 详情, undefined = 非法)
 */
export function findTransition(
  entity: EntityType,
  from: string,
  to: string,
): Transition | undefined {
  return STATE_MACHINES[entity]?.find((t) => t.from === from && t.to === to);
}

/**
 * 列所有 from→to 合法流转 (前端做下拉用)
 */
export function listValidTransitions(entity: EntityType, from: string): Transition[] {
  return STATE_MACHINES[entity]?.filter((t) => t.from === from) ?? [];
}

/**
 * 状态值是否合法 (e.g. "active" 是合法 CandidateStatus)
 */
export function isValidState(entity: EntityType, status: string): boolean {
  return VALID_STATES[entity]?.includes(status) ?? false;
}

/**
 * 同步校验 (无副作用)
 * 返 { ok, error?, code? } 让 caller 决定怎么写 db
 */
export function validateTransition(
  ctx: TransitionContext,
): TransitionResult {
  // 1. 校验 from/to 合法
  if (!isValidState(ctx.entity, ctx.fromStatus)) {
    return { ok: false, error: `from 状态 ${ctx.fromStatus} 不在 ${ctx.entity} 状态机中`, code: "invalid_from" };
  }
  if (!isValidState(ctx.entity, ctx.toStatus)) {
    return { ok: false, error: `to 状态 ${ctx.toStatus} 不在 ${ctx.entity} 状态机中`, code: "invalid_to" };
  }

  // 2. 查找流转定义
  const t = findTransition(ctx.entity, ctx.fromStatus, ctx.toStatus);
  if (!t) {
    return {
      ok: false,
      error: `${ctx.entity} 不允许从 ${ctx.fromStatus} → ${ctx.toStatus}`,
      code: "no_transition",
    };
  }

  // 3. 角色校验
  if (t.allowedRoles.length > 0 && !t.allowedRoles.includes(ctx.userRole)) {
    return {
      ok: false,
      error: `角色 ${ctx.userRole} 不能执行 ${ctx.entity} 的 ${ctx.fromStatus} → ${ctx.toStatus} 流转`,
      code: "role_forbidden",
    };
  }

  // 4. 权限码校验
  if (t.requiredPermissions.length > 0 && !hasAnyPermission(ctx.userRole, t.requiredPermissions)) {
    return {
      ok: false,
      error: `需要 ${t.requiredPermissions.join(" / ")} 权限, 当前角色: ${ctx.userRole}`,
      code: "permission_required",
    };
  }

  // 5. 自定义条件校验 (同步, 异步用 transitionStage)
  if (t.condition) {
    const ok = t.condition(ctx);
    if (!ok) {
      return { ok: false, error: "业务条件不满足", code: "condition_failed" };
    }
  }

  return { ok: true };
}

/**
 * 异步校验 (支持 condition 异步)
 */
export async function transitionStage(ctx: TransitionContext): Promise<TransitionResult> {
  const sync = validateTransition(ctx);
  if (!sync.ok) return sync;

  // 异步 condition
  const t = findTransition(ctx.entity, ctx.fromStatus, ctx.toStatus);
  if (t?.condition) {
    const ok = await t.condition(ctx);
    if (!ok) {
      return { ok: false, error: "业务条件不满足", code: "condition_failed" };
    }
  }
  return { ok: true };
}
