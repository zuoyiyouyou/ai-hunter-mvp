// AI Hunter · M4-2 打招呼 + 邀约话术 Agent (2026-08-04 维护者拍板)
//
// 范围 (方案 C Phase 1): 只做话术生成, 不真发
//   - LLM 生成 4 维 AI 输出 (邀约话术 + 打招呼话术 + 候选人分级 + boss-cli 命令)
//   - 人工编辑能力 (前端 form, 老板可改文案, 改完保存)
//   - 飞书 P1 卡片 (含 LLM 原文 + 人工编辑版本 + 1 键确认)
//   - Communication 审计 (type="ai_greet", content 含 LLM 原文 + 人工编辑 + 操作人)
//
// 数据流 (维护者 8/4 18:12 拍板):
//   老板在 lh 端 (前端页) → 选候选人 → 点"AI 打招呼"
//   lh 端 LLM 4 维输出 → 推飞书 P1 卡片 (含 LLM 原文)
//   老板在 P1 卡片点"编辑" → 跳前端页 → 改文案 → 保存
//   老板在 P1 卡片点"生成命令" → lh 端生成 mac 端 boss-cli 命令 → 老板复制去 mac 跑
//   Phase 2 (后续) 才做 wrapper 自动化发送
//
// 复用 (不修改):
//   - llm.ts: llmChat + safeJsonParse
//   - feishu-notify.ts: notifyProgress (P1 卡片)
//   - prisma User + Candidate + ProjectCandidate
//   - interview-ai.ts: SYSTEM_PROMPT 模式 (3 个独立 LLM 调用)
//
// 实战铁律 (沿用 M4-1 + P1-7 v1.2):
//   - LLM 慢 (60-120s), maxDuration = 180s
//   - 失败不抛, 返 ok: false + error (caller 处理)
//   - 缺凭证/scope_missing 走 graceful (空数组 + 默认值)
//   - 0 emoji 风格 (维护者反复要求)
//   - 人工编辑字段 null 表示未编辑, LLM 原文优先
//   - boss-cli greet-templates 命令必须含 --text + 候选人画像 (age/degree/city/...)

import type { ResumeParseResult } from "./resume-parser";

// ============== 类型 ==============

/** 候选人分级 (P0/P1/P2) */
export type CandidateTier = "P0" | "P1" | "P2";

/** 打招呼模板的 job 关键字 (boss-cli greet-templates 用) */
export interface GreetTemplateJob {
  /** job 关键字 (匹配 boss-cli positions) */
  jobKeyword: string;
  /** 老板实际编辑后的招呼话术 (boss 端 ≤ 100 字) */
  bossText: string;
  /** 老板实际编辑后的邀约话术 (微信端 ≤ 200 字) */
  inviteText: string;
  /** 候选人画像 (boss-cli greet-templates criteria 用) */
  criteria: {
    age?: string;        // "30-40"
    degree?: string;     // "大专" / "本科" / "硕士"
    city?: string;       // "深圳,珠海" (多个用逗号)
    salary?: string;     // "30-50K"
    keywords?: string;   // "HDI,高多层" (多个用逗号)
  };
  /** 老板编辑人 (User.id) */
  editedBy: string;
  /** 老板编辑时间 (ISO 8601) */
  editedAt: string;
}

/** 完整 AI 输出 */
export interface GreetAiResult {
  ok: boolean;
  /** 候选人 ID (回传) */
  candidateId: string;
  /** 项目 ID (回传, 可选) */
  projectId: string | null;
  /** 候选人分级 (P0/P1/P2) */
  tier: CandidateTier;
  /** LLM 邀约话术 (微信端, ≤ 200 字, 0 emoji) */
  inviteText: string | null;
  /** LLM 打招呼话术 (Boss 端, ≤ 100 字, 0 emoji) */
  bossText: string | null;
  /** LLM 老板使用 boss-cli greet-templates 的命令 (含 --text + criteria) */
  bossCliCommand: string | null;
  /** 老板实际编辑后版本 (editedBy != null 表示已编辑) */
  edited: GreetTemplateJob | null;
  /** LLM 元数据 */
  model: string;
  promptTokens: number;
  completionTokens: number;
  durationMs: number;
  /** Communication.id (持久化审计 ID, type="ai_greet") */
  persistId?: string | null;
  /** 错误码 (none / candidate_not_found / project_not_found / llm_failed / invalid_input) */
  error?: string;
  message?: string;
  /** v0.8.50 M4 阶段二: 5 维画像匹配度 (来自 Assessment 5 维评分均值, 0-100, 跟 matchScore 区分) */
  profileMatch?: number | null;
  /** v0.8.50 M4 阶段二: Offer 概率 (0-1, LLM 1 次额外调用预测, > 60% 推) */
  offerProbability?: number | null;
  /** v0.8.50 M4 阶段三 子项 2: 离职风险 0-1 (算法版 v1, v0.4 升级 LLM 版)
   *  extreme ≥ 0.7 / high 0.55-0.7 / medium 0.4-0.55 / low < 0.4 */
  resignationRisk?: number | null;
  /** v0.8.50 M4 阶段三 子项 2: 离职风险档位 (low/medium/high/extreme) */
  resignationRiskLevel?: "low" | "medium" | "high" | "extreme" | null;
}

/** AI 输入 */
export interface GreetAiInput {
  candidateId: string;
  projectId?: string;
  /** 老板编辑人 User.id (保存人工编辑时用) */
  editorId?: string;
  /** 老板编辑后的 bossText (保存时用) */
  editedBossText?: string;
  /** 老板编辑后的 inviteText (保存时用) */
  editedInviteText?: string;
  /** 老板编辑后的 jobKeyword (默认取 project.title 关键词) */
  editedJobKeyword?: string;
  /** 老板编辑后的候选人画像 (criteria) */
  editedCriteria?: GreetTemplateJob["criteria"];
  /** 触发场景 (UI 入口标识) */
  source?: string;  // "kanban" / "candidate_detail" / "feishu_im" / "manual"
}

/** 老板手动生成的 boss-cli 命令 (保存后返给前端复制) */
export interface BossCliCommand {
  /** greet-templates set 命令 (设置话术) */
  setCommand: string;
  /** greet-templates criteria 命令 (设置画像) */
  criteriaCommand: string;
  /** greet dry-run 命令 (预览) */
  dryRunCommand: string;
  /** greet 真发命令 (老板 1 键) */
  sendCommand: string;
}

/** Communication 审计记录 (复用 ai_greet type) */
export interface GreetAuditLog {
  candidateId: string;
  projectId: string | null;
  llmInviteText: string;
  llmBossText: string;
  llmTier: CandidateTier;
  llmBossCliCommand: string | null;
  editedInviteText: string | null;
  editedBossText: string | null;
  editedJobKeyword: string | null;
  editedCriteria: GreetTemplateJob["criteria"] | null;
  editedBy: string | null;
  source: string;
  promptTokens: number;
  completionTokens: number;
  durationMs: number;
  /** v0.8.50 M4 阶段二: 5 维画像匹配度 (来自 Assessment 5 维评分均值, 0-100) */
  profileMatch?: number | null;
  /** v0.8.50 M4 阶段二: Offer 概率 (0-1) */
  offerProbability?: number | null;
  /** v0.8.50 M4 阶段三 子项 2: 离职风险 0-1 (算法版) */
  resignationRisk?: number | null;
  /** v0.8.50 M4 阶段三 子项 2: 离职风险档位 */
  resignationRiskLevel?: "low" | "medium" | "high" | "extreme" | null;
}

// ============== 常量 ==============

export const MAX_BOSS_TEXT_CHARS = 100;
export const MAX_INVITE_TEXT_CHARS = 200;
