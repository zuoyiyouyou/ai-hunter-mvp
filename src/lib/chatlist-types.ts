// AI Hunter · M4-3 自动跟进 Agent (2026-08-05 维护者拍板)
//
// 范围 (老板 8/4 拍板: 复用 chatlist + llm 话术 + boss send):
//   - LLM 4 维输出: 跟进策略 + 跟进话术 + 跟进时机 + boss-cli send 命令
//   - 人工编辑: 前端 form 改文案, 改完保存
//   - 飞书 P1 卡片: 含 LLM 原文 + 人工编辑版本
//   - Communication 审计: type="ai_followup"
//
// 数据流 (维护者 8/5 16:01 拍板):
//   mac 端 (老板跑):
//     boss list --unread              → 未读/待回复候选人列表
//     boss chat <姓名>                → 候选人简历摘要 + 完整聊天记录
//     POST lh /api/agent/followup     → 4 维 LLM 输出
//   老板在 lh 端 /candidates/[id]/followup 页面:
//     LLM 生成 → 人工编辑 → 保存 → 生成 boss send 命令
//   mac 端 wrapper (Phase 2):
//     boss-followup.sh --candidate <id> --confirm
//     → 调 boss send --text "..." 真发
//
// 复用 (不修改):
//   - llm.ts: llmChat + safeJsonParse
//   - feishu-notify.ts: notifyProgress (P1 卡片)
//   - candidate-importer.ts: importCandidate (M4-1/M4-2 dedup 复用)
//   - prisma User + Candidate + ProjectCandidate + Communication
//   - interview-ai.ts: 4 维 LLM 调用模式
//
// 实战铁律 (沿用 M4-2):
//   - LLM 慢 (60-120s), maxDuration = 180s
//   - 失败不抛, 返 ok: false + error
//   - 0 emoji 风格 (维护者反感 AI 模板风)
//   - select 字段必须跟 prisma client 兼容 (D-58 v1.5)
//   - boss-cli send 命令 escape 双引号
//   - 跟进时机分类: 即时/3天/7天/14天/停止 (基于候选人最后回复 + 项目热度)

import type { ResumeParseResult } from "./resume-parser";

// ============== 类型 ==============

/** 候选人分级 (跟 M4-2 打通) */
export type CandidateTier = "P0" | "P1" | "P2";

/** 跟进时机分类 */
export type FollowupTiming = "immediate" | "3days" | "7days" | "14days" | "stop";

/** 跟进策略分类 */
export type FollowupStrategy =
  | "answer_question"   // 直接回答候选人问题
  | "push_resume"       // 推简历请求
  | "schedule_interview"// 约面试
  | "share_jd"          // 发 JD 详情
  | "soft_followup"     // 软跟进 (节日祝福/近况问候)
  | "address_concern"   // 处理疑虑 (薪资/地点/职级)
  | "stop_followup";    // 停止跟进 (不匹配/已读不回/转介)

// ============== 聊天消息结构 ==============

/** 单条聊天消息 (从 boss chat 输出解析) */
export interface ChatMessage {
  /** 发送方: system / you / candidate */
  role: "system" | "you" | "candidate";
  /** 时间戳 (ISO 8601, 从 "07-28 18:22" 解析) */
  timestamp: string;
  /** 消息内容 */
  content: string;
}

/** 候选人聊天上下文 (从 boss chat 解析) */
export interface ChatContext {
  /** 候选人姓名 */
  name: string;
  /** 简历摘要 (来自 boss chat 输出) */
  summary: string;
  /** 完整聊天消息 */
  messages: ChatMessage[];
  /** 候选人最后回复时间 (用于判断跟进时机) */
  lastReplyAt: string | null;
  /** 候选人最后消息内容 (用于 LLM 上下文) */
  lastMessage: string | null;
  /** 未读消息数 (从 boss list --unread 拿) */
  unreadCount: number;
}

// ============== AI 输出 ==============

/** 完整 AI 输出 (4 维) */
export interface FollowupAiResult {
  ok: boolean;
  /** 候选人 ID (回传) */
  candidateId: string;
  /** 项目 ID (回传, 可选) */
  projectId: string | null;
  /** 候选人分级 (P0/P1/P2) */
  tier: CandidateTier;
  /** 跟进策略 (基于聊天上下文 + 候选人画像) */
  strategy: FollowupStrategy;
  /** 跟进时机 (基于候选人最后回复时间) */
  timing: FollowupTiming;
  /** 跟进话术 (微信/Boss 通用, ≤ 200 字, 0 emoji) */
  followupText: string | null;
  /** 跟进理由 (1-2 句话说明为什么这个策略 + 时机) */
  reason: string | null;
  /** boss-cli send 命令 (含候选人姓名 + 文案) */
  bossSendCommand: string | null;
  /** 老板实际编辑后版本 (editedBy != null 表示已编辑) */
  edited: {
    followupText: string;
    editedBy: string;
    editedAt: string;
  } | null;
  /** LLM 元数据 */
  model: string;
  promptTokens: number;
  completionTokens: number;
  durationMs: number;
  /** Communication.id (持久化审计 ID, type="ai_followup") */
  persistId?: string | null;
  /** 错误码 */
  error?: string;
  message?: string;
  /** v0.8.50 M4 阶段二: 面试阶段 (sourced/screened/interview/offered/hired/onJob/rejected/closed/paused, 来自 ProjectCandidate.stage) */
  interviewStage?: string | null;
  /** v0.8.50 M4 阶段二: Offer 概率 (0-1, LLM 1 次额外调用预测, offerProbability 决定催的力度) */
  offerProbability?: number | null;
  /** v0.8.50 M4 阶段三 子项 2: 候选人分级动态调整 (跟 M4-1 子项 2 联动, 跟进反馈后重新算)
   *  - grade: A/B/C/D (来自 candidate-grader.ts calculateCandidateGrade)
   *  - score: 0-100
   *  - reason: 调整理由
   *  - changed: true 表示本次跟进触发了分级变化 */
  candidateGrade?: {
    grade: "A" | "B" | "C" | "D";
    score: number;
    reason: string;
    changed?: boolean;
    previousGrade?: "A" | "B" | "C" | "D" | null;
  } | null;
}

/** AI 输入 */
export interface FollowupAiInput {
  candidateId: string;
  projectId?: string;
  /** 老板编辑人 User.id */
  editorId?: string;
  /** 老板编辑后跟进话术 */
  editedFollowupText?: string;
  /** 老板编辑后跟进策略 (覆盖 LLM 输出) */
  editedStrategy?: FollowupStrategy;
  /** 老板编辑后跟进时机 */
  editedTiming?: FollowupTiming;
  /** 触发场景 */
  source?: string;  // "kanban" / "candidate_detail" / "feishu_im" / "manual"
}

// ============== Communication 审计 ==============

/** Communication 审计记录 (复用 ai_followup type) */
export interface FollowupAuditLog {
  candidateId: string;
  projectId: string | null;
  llmFollowupText: string;
  llmStrategy: FollowupStrategy;
  llmTiming: FollowupTiming;
  llmReason: string | null;
  llmTier: CandidateTier;
  llmBossSendCommand: string | null;
  editedFollowupText: string | null;
  editedStrategy: FollowupStrategy | null;
  editedTiming: FollowupTiming | null;
  editedBy: string | null;
  source: string;
  promptTokens: number;
  completionTokens: number;
  durationMs: number;
  /** v0.8.50 M4 阶段二: 面试阶段 (来自 ProjectCandidate.stage) */
  interviewStage?: string | null;
  /** v0.8.50 M4 阶段二: Offer 概率 (0-1, LLM 预测) */
  offerProbability?: number | null;
  /** v0.8.50 M4 阶段三 子项 2: 候选人分级动态调整 (跟 M4-1 子项 2 联动) */
  candidateGrade?: {
    grade: "A" | "B" | "C" | "D";
    score: number;
    reason: string;
    changed?: boolean;
    previousGrade?: "A" | "B" | "C" | "D" | null;
  } | null;
}

// ============== 常量 ==============

export const MAX_FOLLOWUP_TEXT_CHARS = 200;
export const VALID_STRATEGIES: FollowupStrategy[] = [
  "answer_question",
  "push_resume",
  "schedule_interview",
  "share_jd",
  "soft_followup",
  "address_concern",
  "stop_followup",
];
export const VALID_TIMINGS: FollowupTiming[] = [
  "immediate",
  "3days",
  "7days",
  "14days",
  "stop",
];
