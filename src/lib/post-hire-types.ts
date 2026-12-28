// AI Hunter · 工具 #8: 入职后智能跟进 (D1 P1, 2026-07-14)
// 规格: 7-ai-tools-spec/8-post-hire-followup.md (v1.0)
//
// D-12 refactor 阶段 3 拆分 (2026-08-18):
//   - 原 post-hire.ts 2170 行 拆 5 文件
//   - 本文件: types + 3 validate 函数 (~350 行, 0 业务逻辑, 0 外部依赖 except type-only import)
//   - 跟原文件 import 路径兼容: re-export 全部 type 给主入口 post-hire.ts 用
//
// 设计要点 (维护者敲定 2026-07-14):
//   1) 保证期默认 3 个月 (可改 6/12),每月 1 次回访提醒
//   2) 智能回访建议 (LLM 分析候选人 + 项目 + 沟通历史 → 个性化建议 + 风险信号)
//   3) 风险升级: high/critical → 飞书立即通知顾问 + 项目负责人
//      critical → 还要推 HRBP / 部门负责人(维护者)
//   4) 飞书消息推送 (走 sendNotifyCard, **不上日历**, 不依赖 calendar scope)

import type { FeishuNotifyResult } from "./feishu-notify.ts";
import { resolveDefaultWorkspaceIdSync } from "@/lib/workspace-default";

// ============== 类型定义 ==============

/** 调用方身份 (D1 #8 v0.8.28 增量, 跟 D1 #4/#5/#6/#7 同款 — route 层从 cookie 拿, 业务层做 workspace 隔离) */
export interface SessionUser {
  id: string;
  role: string;
  name?: string;
}

export type RiskLevel = "low" | "medium" | "high" | "critical";

export const VALID_RISK_LEVELS: RiskLevel[] = ["low", "medium", "high", "critical"];

export const VALID_DAY_MILESTONES = [30, 60, 90, 180] as const;
export type DayMilestone = typeof VALID_DAY_MILESTONES[number];

/** 月度回访项 (LLM 生成的) */
export interface FollowupPlanItem {
  /** 第几个月 (1, 2, 3, ...) */
  month: number;
  /** 本月关键关注点 (1-3 条简短中文) */
  topics: string[];
  /** 本月风险等级 (low/medium/high) */
  riskLevel: RiskLevel;
  /** 顾问与候选人/客户沟通的话术建议 (2-4 条) */
  talkingPoints: string[];
  /** 升级触发条件 (LLM 推断, 1-2 条; 风险变为 high/critical 时调什么) */
  escalationTriggers: string[];
}

/** 月度回访计划总输出 */
export interface FollowupPlanOutput {
  /** 回访项,长度 = contractMonths */
  followupPlan: FollowupPlanItem[];
  /** LLM 对该候选人的整体风险评估 (总结一段) */
  overallAssessment: string;
  /** LLM 提取的关键风险信号 (从简历 + 沟通历史) */
  keyRiskSignals: string[];
  /** 顾问应当关注的核心关注点 (贯穿 3 个月) */
  coreWatchpoints: string[];
  /** LLM 置信度 0-1 */
  confidence: number;
  /** LLM 用量元数据 */
  model: string;
  promptTokens: number;
  completionTokens: number;
}

/** 反馈风险检测输出 */
export interface RiskDetectionOutput {
  riskLevel: RiskLevel;
  /** LLM 解释为什么这个等级 (1-2 句) */
  reasoning: string;
  /** 建议下一步动作 (1-3 条) */
  recommendedActions: string[];
  /** 是否应该升级到项目负责人 (true = 是) */
  shouldEscalateToOwner: boolean;
  /** 是否应该升级到 HRBP / 部门负责人 (critical 才推) */
  shouldEscalateToHrbp: boolean;
  /** 反馈里被识别的关键风险点 (1-3 条短语) */
  detectedIssues: string[];
  /** 0-1 置信度 */
  confidence: number;
  model: string;
  promptTokens: number;
  completionTokens: number;
}

/** 入职检查节点输出 (30/60/90/180 天) */
export interface OnboardingCheckinOutput {
  dayMilestone: DayMilestone;
  /** 该阶段的关注点 (2-4 条) */
  focusAreas: string[];
  /** 顾问应询问的具体问题 (3-5 条) */
  advisorQuestions: string[];
  /** 客户侧应关注的问题 (2-3 条) */
  clientQuestions: string[];
  /** 该阶段风险等级 */
  riskLevel: RiskLevel;
  /** 阶段总结 (1 句话) */
  stageSummary: string;
  /** 0-1 置信度 */
  confidence: number;
  model: string;
  promptTokens: number;
  completionTokens: number;
}

// ============== 入参类型 ==============

/** generateFollowupPlan 入参 */
export interface GenerateFollowupPlanInput {
  candidateId: string;
  /** 入职日期 ISO, 默认今天 */
  hireDate?: string;
  projectId: string;
  /** 保证期月数, 默认 3, 可改 6/12 */
  contractMonths?: number;
  workspaceId?: string;
}

/** persistFollowupPlan 入参 */
export interface PersistFollowupPlanInput {
  candidateId: string;
  projectId: string;
  hireDate: string;
  contractMonths: number;
  output: FollowupPlanOutput;
  workspaceId: string;
}

export interface PersistFollowupPlanResult {
  id: string;        // Communication.id
  candidateId: string;
  projectId: string;
  hireDate: string;
  contractMonths: number;
  createdAt: string;
}

/** detectRiskAndEscalate 入参 */
export interface DetectRiskInput {
  candidateId: string;
  /** 顾问或客户反馈的文本 */
  feedback: string;
  /** 反馈来源, 默认 "advisor" (顾问录入) */
  feedbackSource?: "advisor" | "client" | "candidate";
  /** 关联项目 (用于查项目负责人通知) */
  projectId?: string;
  workspaceId?: string;
}

export interface DetectRiskResult {
  candidateId: string;
  feedbackId: string;       // Communication.id (post_hire_feedback)
  riskLevel: RiskLevel;
  reasoning: string;
  recommendedActions: string[];
  shouldEscalateToOwner: boolean;
  shouldEscalateToHrbp: boolean;
  detectedIssues: string[];
  confidence: number;
  notifications: {
    advisor: FeishuNotifyResult;
    projectOwner: FeishuNotifyResult;
    hrbp: FeishuNotifyResult;
  };
  model: string;
  promptTokens: number;
  completionTokens: number;
}

/** markOnboardingComplete 入参 */
export interface MarkOnboardingCheckinInput {
  candidateId: string;
  dayMilestone: DayMilestone;
  projectId?: string;
  workspaceId?: string;
}

export interface MarkOnboardingCheckinResult {
  checkinId: string;        // Communication.id
  candidateId: string;
  dayMilestone: DayMilestone;
  riskLevel: RiskLevel;
  stageSummary: string;
  notifications: {
    advisor: FeishuNotifyResult;
    projectOwner: FeishuNotifyResult;
  };
}

// ============== 错误类 ==============

export class PostHireError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status: number = 400) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = "PostHireError";
  }
}

// ============== 入参校验 ==============

export function validateGenerateFollowupPlanInput(input: any): Required<GenerateFollowupPlanInput> {
  if (!input || typeof input !== "object") {
    throw new PostHireError("invalid_input", "请求体必须为 JSON 对象");
  }
  const candidateId = String(input.candidateId || "").trim();
  if (!candidateId) {
    throw new PostHireError("missing_candidate_id", "candidateId 必填");
  }
  const projectId = String(input.projectId || "").trim();
  if (!projectId) {
    throw new PostHireError("missing_project_id", "projectId 必填");
  }
  let hireDate = String(input.hireDate || "").trim();
  if (!hireDate) {
    hireDate = new Date().toISOString();
  } else if (Number.isNaN(Date.parse(hireDate))) {
    throw new PostHireError("invalid_hire_date", `hireDate 无法解析: ${hireDate}`);
  } else {
    hireDate = new Date(hireDate).toISOString();
  }
  const contractMonths = Math.max(1, Math.min(12, Number(input.contractMonths) || 3));
  const workspaceId = String(input.workspaceId || "").trim() || resolveDefaultWorkspaceIdSync();
  return { candidateId, hireDate, projectId, contractMonths, workspaceId };
}

export function validateDetectRiskInput(input: any): {
  candidateId: string;
  feedback: string;
  feedbackSource: "advisor" | "client" | "candidate";
  projectId: string | null;
  workspaceId: string;
} {
  if (!input || typeof input !== "object") {
    throw new PostHireError("invalid_input", "请求体必须为 JSON 对象");
  }
  const candidateId = String(input.candidateId || "").trim();
  if (!candidateId) {
    throw new PostHireError("missing_candidate_id", "candidateId 必填");
  }
  const feedback = String(input.feedback || "").trim();
  if (!feedback) {
    throw new PostHireError("missing_feedback", "feedback 必填 (顾问/客户反馈文本)");
  }
  if (feedback.length > 4000) {
    throw new PostHireError("feedback_too_long", `feedback 不能超过 4000 字, 实际 ${feedback.length}`);
  }
  const feedbackSourceRaw = String(input.feedbackSource || "advisor").trim();
  const feedbackSource: "advisor" | "client" | "candidate" =
    feedbackSourceRaw === "client" || feedbackSourceRaw === "candidate"
      ? feedbackSourceRaw
      : "advisor";
  const projectId = input.projectId ? String(input.projectId).trim() : null;
  const workspaceId = String(input.workspaceId || "").trim() || resolveDefaultWorkspaceIdSync();
  return { candidateId, feedback, feedbackSource, projectId, workspaceId };
}

export function validateOnboardingCheckinInput(input: any): {
  candidateId: string;
  dayMilestone: DayMilestone;
  projectId: string | null;
  workspaceId: string;
} {
  if (!input || typeof input !== "object") {
    throw new PostHireError("invalid_input", "请求体必须为 JSON 对象");
  }
  const candidateId = String(input.candidateId || "").trim();
  if (!candidateId) {
    throw new PostHireError("missing_candidate_id", "candidateId 必填");
  }
  const dayMilestoneNum = Number(input.dayMilestone);
  if (!VALID_DAY_MILESTONES.includes(dayMilestoneNum as DayMilestone)) {
    throw new PostHireError(
      "invalid_day_milestone",
      `dayMilestone 必须是 ${VALID_DAY_MILESTONES.join("/")}, 实际 ${input.dayMilestone}`,
    );
  }
  const dayMilestone = dayMilestoneNum as DayMilestone;
  const projectId = input.projectId ? String(input.projectId).trim() : null;
  const workspaceId = String(input.workspaceId || "").trim() || resolveDefaultWorkspaceIdSync();
  return { candidateId, dayMilestone, projectId, workspaceId };
}
