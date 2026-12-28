/**
 * AI Hunter · 小有 (Xiaoyou) Thinking Mode (M2-2, v0.8.42+)
 *
 * 三档 thinking 强度,适配 MiniMax-M3 reasoning 模型 (`<think>...</think>`):
 *   - strategic: 长 thinking, 适合复杂决策 (简历匹配, offer 决策, 风险评估)
 *   - adaptive : 中 thinking, 适合中等任务 (沟通模板, JD 解析, 阶段建议)  ← DEFAULT
 *   - disabled : 无 thinking, 适合简单任务 (查日历, 发通知, 解析固定格式)
 *
 * 设计要点:
 *   1. ThinkingMode 是 string union,持久化到 UserPreference.thinkingMode
 *   2. THINKING_CONFIGS 给每档提供 {maxTokens, systemPromptHint, injectThinking}
 *      - maxTokens         : 传给 llmAgentStream (最终落到 openai max_tokens)
 *      - systemPromptHint  : 注入到 system prompt 末尾,告诉模型 thinking 强度
 *      - injectThinking    : 是否解析/剥离 <think>...</think> 块 (disabled 时 = false,模型不输出)
 *   3. pickThinkingMode(task, complexity)  启发式: 复杂度 > 0.7 → strategic; 0.3-0.7 → adaptive; < 0.3 → disabled
 *      - 边界: 0.7 归 strategic, 0.3 归 adaptive (闭区间)
 *   4. applyThinkingMode(agentOptions, mode)  把 mode 转成 Agent options
 *      - 改 maxTokens (maxTokens 字段)
 *      - 追加 systemPrompt (末尾注入 hint)
 *      - 设置 injectThinking 标志
 *
 * 默认值: User 表的 UserPreference.thinkingMode 默认 "adaptive"
 *        (没 DB 记录时 fallback 到 "adaptive")
 *
 * Session 级别覆盖: 用户在 chat 中调 xiaoyou_set_thinking_mode tool 切换,
 *                  sessionContext.setMode() 写入内存 map,本次 session 后续消息生效。
 *                  (session 隔离: 内存 map key = sessionKey,DB 只持久化用户级别默认值)
 *
 * 不依赖 prisma / openai client,纯逻辑层,可独立单测。
 */

import type { SimpleStreamOptions } from "@earendil-works/pi-ai";

// ============== 类型定义 ==============

/** 三档 thinking mode */
export type ThinkingMode = "strategic" | "adaptive" | "disabled";

/** 单档完整配置 (maxTokens + system prompt hint + 是否解析 think 块) */
export interface ThinkingConfig {
  /** max_tokens 传给 openai,折中 M3 thinking+output 不被截断 */
  maxTokens: number;
  /** system prompt 末尾追加的 hint,告诉模型该档 thinking 强度 */
  systemPromptHint: string;
  /** 是否解析 <think>...</think> 块; disabled 档不解析 (模型根本不输出) */
  injectThinking: boolean;
}

/** applyThinkingMode 输入: 已有 agent options */
export interface AgentOptionsLike {
  maxTokens?: number;
  systemPrompt?: string;
  temperature?: number;
  // 允许其他字段透传
  [k: string]: any;
}

/** applyThinkingMode 输出: 改了 maxTokens + systemPrompt 后返新对象 */
export interface ApplyThinkingResult extends AgentOptionsLike {
  /** mode 标记,调用方可读 */
  thinkingMode: ThinkingMode;
  /** 解析 think 块开关 */
  injectThinking: boolean;
}

/** pickThinkingMode 输入: 任务描述 + 复杂度 (0-1) */
export interface PickThinkingInput {
  task?: string;
  complexity: number;
}

// ============== 常量 ==============

/** 三档默认配置 (M2-2 拍板,2026-08-01) */
export const THINKING_CONFIGS: Record<ThinkingMode, ThinkingConfig> = {
  strategic: {
    maxTokens: 4000,
    systemPromptHint:
      "【Thinking Mode: strategic】请充分思考后再回答,适合复杂决策 (简历匹配 / offer 决策 / 风险评估)。允许较长 reasoning chain,务必权衡多维度后给结论。",
    injectThinking: true,
  },
  adaptive: {
    maxTokens: 2500,
    systemPromptHint:
      "【Thinking Mode: adaptive】适度思考,简洁回答。够用即可,不要过度推理。",
    injectThinking: true,
  },
  disabled: {
    maxTokens: 1500,
    systemPromptHint:
      "【Thinking Mode: disabled】直接回答,不要思考过程。简单任务,快速返回。",
    injectThinking: false,
  },
};

/** 默认档位: User 表没 UserPreference 记录时 */
export const DEFAULT_THINKING_MODE: ThinkingMode = "adaptive";

/** 边界值: complexity 阈值 (闭区间,严格按区间判断) */
export const STRATEGIC_THRESHOLD = 0.7; // > 0.7 → strategic (0.7 归 adaptive)
export const ADAPTIVE_THRESHOLD = 0.3;  // 0.3-0.7 → adaptive; < 0.3 → disabled (0.3 归 adaptive)

// ============== 模式挑选 (启发式) ==============

/**
 * 按任务复杂度挑 mode (启发式,M2-2 拍板)
 *
 * 规则 (闭区间):
 *   complexity >  0.7  → strategic   (0.7 归 adaptive,因为等于 0.7 视作"中等偏上",不进 strategic)
 *   complexity in [0.3, 0.7]  → adaptive
 *   complexity <  0.3  → disabled   (0.3 归 adaptive)
 *
 * task 参数暂时未使用 (预留扩展: 可加关键词加权,例如含"决策""评估""匹配"提档)
 */
export function pickThinkingMode(
  task: string | undefined,
  complexity: number,
): ThinkingMode {
  // 防御: complexity 必须在 [0,1]
  // - NaN / -Infinity → fallback default
  // - Infinity / +超界 (1+) → strategic (max)
  if (Number.isNaN(complexity) || complexity === -Infinity) {
    return DEFAULT_THINKING_MODE;
  }
  if (complexity > 1) {
    return "strategic";
  }
  if (complexity < 0) {
    return DEFAULT_THINKING_MODE;
  }
  // 闭区间判断
  if (complexity > STRATEGIC_THRESHOLD) return "strategic";
  if (complexity >= ADAPTIVE_THRESHOLD) return "adaptive";
  return "disabled";
}

// ============== 模式应用 (转 AgentOptions) ==============

/**
 * 把 ThinkingMode 应用到 AgentOptionsLike,改 maxTokens + 注入 systemPrompt hint
 *
 * 行为:
 *   1. mode 不在 3 档内 → 用 DEFAULT_THINKING_MODE fallback
 *   2. options.maxTokens 用 config.maxTokens 覆盖
 *   3. options.systemPrompt 末尾追加 \n\n + systemPromptHint
 *   4. 保留原 temperature 等其他字段
 *   5. 返 {thinkingMode, injectThinking} 给上层订阅
 *
 * 不修改入参 options (返新对象,无副作用)
 */
export function applyThinkingMode(
  options: AgentOptionsLike | undefined,
  mode: ThinkingMode | string | undefined,
): ApplyThinkingResult {
  // 1. fallback 到默认
  const validMode = isValidThinkingMode(mode) ? (mode as ThinkingMode) : DEFAULT_THINKING_MODE;
  const config = THINKING_CONFIGS[validMode];

  // 2. 拷一份 options (避免修改入参)
  const out: ApplyThinkingResult = {
    ...(options || {}),
    maxTokens: config.maxTokens,
    thinkingMode: validMode,
    injectThinking: config.injectThinking,
  };

  // 3. systemPrompt 注入 hint (空字符串 / undefined 都处理)
  const basePrompt = options?.systemPrompt || "";
  out.systemPrompt = basePrompt
    ? `${basePrompt}\n\n${config.systemPromptHint}`
    : config.systemPromptHint;

  return out;
}

// ============== think 块解析 ==============

/**
 * 从 LLM 输出里提取/剥离 <think>...</think> 块
 *
 * 用途:
 *   - injectThinking=true 档: 把 thinking 块从最终回复里剥离,不渲染给用户
 *     (返回 {text, thinking} 两段;用户只看到 text)
 *   - injectThinking=false 档: 不解析,直接当普通文本
 *
 * 实现:
 *   匹配 <think>...</think> (含跨行, 非贪婪)
 *   容忍:
 *     - 多余空格: < think > < /think > (不常见, 但兼容)
 *     - 大小写: <THINK>...</THINK> (M3 是 lowercase, 但保险)
 *
 * 不抛错, 解析失败返原文 + thinking=undefined
 */
export interface ParsedThinkResult {
  /** 剥离 think 块后的文本 (用户最终看到) */
  text: string;
  /** 提取出的 thinking 内容 (调试 / 日志用,不渲染给用户) */
  thinking?: string;
}

export function parseThinkBlocks(raw: string | null | undefined): ParsedThinkResult {
  if (!raw) return { text: raw || "", thinking: undefined };

  // 不区分大小写, 但保留原文
  const regex = /<think>([\s\S]*?)<\/think>/gi;
  let thinkingMatch: string | undefined;
  let workingText = raw;

  const match = regex.exec(raw);
  if (match) {
    thinkingMatch = match[1];
    // 剥离第一个 think 块 (一般模型只输出 1 个)
    workingText = (raw.slice(0, match.index) + raw.slice(match.index + match[0].length)).trim();
  }

  return {
    text: workingText,
    thinking: thinkingMatch?.trim() || undefined,
  };
}

/**
 * 按 mode 决定是否解析 think 块
 * - mode="disabled" (injectThinking=false): 直接返原文
 * - mode=其他 (injectThinking=true): 调 parseThinkBlocks
 */
export function maybeStripThinking(
  raw: string | null | undefined,
  mode: ThinkingMode,
): ParsedThinkResult {
  const config = THINKING_CONFIGS[mode] || THINKING_CONFIGS[DEFAULT_THINKING_MODE];
  if (!config.injectThinking) {
    return { text: raw || "", thinking: undefined };
  }
  return parseThinkBlocks(raw);
}

// ============== 校验 ==============

/** 是否合法 ThinkingMode */
export function isValidThinkingMode(s: any): s is ThinkingMode {
  return s === "strategic" || s === "adaptive" || s === "disabled";
}

/** 列三档 (调试 / UI 用) */
export const THINKING_MODES: ThinkingMode[] = ["strategic", "adaptive", "disabled"];

// ============== 简单 stream options 辅助 ==============

/**
 * 把 ApplyThinkingResult 转成 SimpleStreamOptions
 * (stream-fn.ts collectEvents 接受 SimpleStreamOptions)
 *
 * 只透传 maxTokens / temperature, 其他字段忽略
 */
export function toStreamOptions(r: ApplyThinkingResult): SimpleStreamOptions {
  const out: SimpleStreamOptions = {};
  if (r.maxTokens !== undefined) out.maxTokens = r.maxTokens;
  if (r.temperature !== undefined) out.temperature = r.temperature;
  return out;
}