// AI Hunter · M4-4 飞书 IM 触发 Agent (2026-08-05 维护者拍板, M4 最后一步)
//
// 范围: 老板飞书私聊发消息 → LLM 解析意图 + 候选人/项目 → 路由到 M4-1/M4-2/M4-3 → 推 P1 卡片
//
// 数据流 (维护者 8/5 16:19 拍板):
//   mac 端 wrapper (轮询模式, 不需要 webhook 公网):
//     lark-cli im +chat-messages-list --chat-id <老板私聊>  → 拉最新 1 条老板消息
//     POST lh 端 /api/agent/im-trigger { message, senderOpenId }
//   lh 端:
//     LLM 解析意图 (intent + candidate/job) → 路由到对应 Agent
//     调 /api/agent/source|greet|followup 走 4 维 AI 输出
//     推飞书 P1 卡片给老板私聊 (用 notify-feishu 通道)
//
// 复用 (不修改):
//   - M4-1 sourcing-agent.ts (寻源)
//   - M4-2 greet-agent.ts (打招呼)
//   - M4-3 chatlist-agent.ts (跟进)
//   - llm.ts (llmChat + safeJsonParse)
//   - feishu-notify.ts (notifyProgress P1 卡片, 但实际推卡用 lark-cli)
//
// 实战铁律:
//   - 失败不抛, 返 ok: false + error
//   - LLM 解析失败 graceful, 返 ok: false + error
//   - 0 emoji 风格
//   - select 字段必须跟 prisma client 兼容 (D-58 v1.5)

import type { FollowupStrategy, FollowupTiming, CandidateTier } from "./chatlist-types";

// ============== 意图枚举 ==============

/** 老板发的消息意图 */
export type ImIntent = "source" | "greet" | "followup" | "unknown";

// ============== 解析结果 ==============

/** LLM 解析老板飞书消息的结果 */
export interface ImParsedIntent {
  ok: boolean;
  /** 老板发的原始消息 */
  rawMessage: string;
  /** 解析出的意图 (source/greet/followup/unknown) */
  intent: ImIntent;
  /** 候选人姓名 (greet/followup 需要) */
  candidateName: string | null;
  /** 候选人 ID (LLM 查 db 找的) */
  candidateId: string | null;
  /** 项目名/关键字 (source 需要, 跟 boss recommend 一样) */
  projectKeyword: string | null;
  /** 项目 ID (LLM 查 db 找的) */
  projectId: string | null;
  /** 候选人分级 (P0/P1/P2) */
  tier: CandidateTier;
  /** 解析理由 (1-2 句话说明怎么解析的) */
  reason: string;
  /** v0.8.50 M4 阶段三 子项 2: LLM 解析意图的置信度 0-100 (低置信度 < 60 建议人工确认, 避免误路由) */
  intentConfidence?: number | null;
  /** LLM 元数据 */
  model: string;
  durationMs: number;
  error?: string;
  message?: string;
}

// ============== 路由结果 ==============

/** Agent 路由结果 (调 source/greet/followup 后汇总) */
export interface ImRouteResult {
  ok: boolean;
  intent: ImIntent;
  /** 路由到的 Agent 名字 */
  routedTo: "source-agent" | "greet-agent" | "followup-agent" | "none";
  /** 候选人 ID (路由用) */
  candidateId: string | null;
  /** 项目 ID (路由用) */
  projectId: string | null;
  /** Agent 原始返回 (source/greet/followup 的 result) */
  agentResult: any | null;
  /** 飞书 P1 卡片内容 (markdown) */
  p1CardMarkdown: string | null;
  /** Communication 审计 ID (各 Agent 自己写) */
  persistId: string | null;
  /** 错误码 */
  error?: string;
  message?: string;
  /** v0.8.50 M4 阶段二: 5 维画像匹配度 (来自 Assessment 5 维评分均值, 0-100, 跟 matchScore 区分) */
  profileMatch?: number | null;
  /** v0.8.50 M4 阶段二: Offer 概率 (0-1, LLM 1 次额外调用预测) */
  offerProbability?: number | null;
  /** v0.8.50 M4 阶段三 子项 2: 意图置信度 0-100 (从 ImParsedIntent.intentConfidence 透传, 低置信度 < 60 建议人工确认) */
  intentConfidence?: number | null;
}

// ============== 输入 ==============

/** im-trigger 完整输入 */
export interface ImTriggerInput {
  /** 老板飞书发的原始消息 */
  message: string;
  /** 老板 openId (飞书 sender) */
  senderOpenId: string;
  /** 飞书 chatId (私聊 oc_xxx 或群聊) */
  chatId: string;
  /** 老板 userId (User.id 映射, 可选) */
  userId?: string;
  /** 触发场景 */
  source?: string;  // "feishu_im" / "manual"
}

// ============== 常量 ==============

/** 飞书老板 openId (M4-1/M4-2/M4-3 沿用) */
export const BOSS_OPEN_ID =
  process.env.FEISHU_BOSS_OPEN_ID || process.env.FEISHU_AI_HUNTER_USER_OPEN_ID || "";

/** 飞书老板私聊 chatId (飞书私聊) */
export const BOSS_CHAT_ID = process.env.FEISHU_BOSS_CHAT_ID || "";
