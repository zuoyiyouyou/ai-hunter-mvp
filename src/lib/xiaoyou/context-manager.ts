/**
 * AI Hunter · 小有 (Xiaoyou) 多轮上下文管理器 (M2-3 / v0.8.43+)
 *
 * 职责:
 *   1. 多轮对话管理 (turns 数组, 估算 token)
 *   2. token 预算 (按 maxTokens 截断, 优先保留 system + pinned events + 最近 N 轮)
 *   3. 关键事件归档 (candidate_match / offer_decision / communication / calendar_event / tool_call)
 *   4. 旧 turn 压缩 (3 种策略: summarize 调 LLM / truncate 截断 / extract_events 只留事件)
 *   5. 会话持久化 (archive + restore, 走 prisma)
 *
 * 设计要点 (M2-3 决策):
 *   - 纯 TS, 不依赖 LLM (便于单测)
 *   - LLM 总结通过注入 `summarizeFn` 实现, 默认可空, 失败降级 extract_events
 *   - token 估算: text.length / 4 (中文 1 字 ≈ 1 token, 英文 4 字 ≈ 1 token)
 *   - 默认压缩策略: extract_events (快, 不调 LLM)
 *   - 触发条件: turns > 20 OR tokenCount > maxTokens * 0.7
 *
 * 数据流:
 *   xiaoyouStream (agent.ts)
 *     → new ContextManager() (内存实例, 跟 sessionId 绑)
 *     → restoreSession(sessionId) → 加载历史 turns
 *     → addTurn(turn) → 追加 + 自动估算 token + 触发压缩
 *     → getContext(maxTokens, mode) → 返回给 LLM 的 turns (system + pinned + 最近 N 轮)
 *     → archiveSession(sessionId) → 持久化到 DB
 *
 * 注意:
 *   - 这是 1 个 session 1 个 ContextManager 实例, 跨调用方复用
 *   - DB 字段 turns 是 JSON 字符串 (SQLite 4.16.2 不支持 Json 类型)
 *   - 跟 XiaoyouChatMessage 表独立, 是新表 (M2-3 引入的"会话"概念, 老表保留兼容)
 */

import { prisma } from "../prisma";

// ============== 类型定义 ==============

/** ThinkingMode (跟 user-preference 的 3 档对应) */
export type ThinkingMode = "strategic" | "adaptive" | "disabled";

/** 压缩策略 */
export type CompressionStrategy = "summarize" | "truncate" | "extract_events";

/** 关键事件类型 */
export type KeyEventType =
  | "candidate_match"
  | "offer_decision"
  | "communication"
  | "calendar_event"
  | "tool_call";

/** 单条关键事件 (pinned 事件不被压缩, 永远进 context) */
export interface KeyEvent {
  type: KeyEventType;
  summary: string;
  data: Record<string, unknown>;
  pinned: boolean;
}

/** 单轮对话 */
export interface ChatTurn {
  role: "user" | "assistant" | "tool" | "system";
  content: string;
  toolCalls?: Array<{ name: string; args: any; result: any }>;
  timestamp: number;
  keyEvents?: KeyEvent[];
}

/** LLM 总结函数签名 (注入, 默认 null, 失败降级 extract_events) */
export type SummarizeFn = (turns: ChatTurn[]) => Promise<string>;

/** ContextManager 构造选项 */
export interface ContextManagerOptions {
  /** LLM 总结函数 (注入, 默认 null) */
  summarizeFn?: SummarizeFn;
  /** 默认压缩策略 */
  defaultStrategy?: CompressionStrategy;
  /** token 上限 (默认 32000, M3 reasoning 模型 contextWindow=128000 留 4 倍 buffer) */
  maxTokens?: number;
  /** turns 上限 (超过触发压缩, 默认 20) */
  maxTurns?: number;
  /** 触发压缩阈值 (tokenCount > maxTokens * triggerRatio, 默认 0.7) */
  triggerRatio?: number;
}

// ============== 工具函数 ==============

/**
 * 估算 token 数: text.length / 4
 * - 中文: 1 字 ≈ 1 token → 字 / 4 ≈ 字 / 4 (粗估偏大但安全)
 * - 英文: 4 字 ≈ 1 token → 字 / 4 = 字 / 4 (准确)
 * - 折中: 1 字 / 4 token (略保守, 避免超限)
 *
 * JSON 也按字估: 多模态 / 工具结果也能算
 */
export function estimateTokens(text: string | null | undefined): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

/** 估算 turn 的 token (content + tool calls) */
export function estimateTurnTokens(turn: ChatTurn): number {
  let total = estimateTokens(turn.content);
  if (turn.toolCalls) {
    for (const tc of turn.toolCalls) {
      total += estimateTokens(tc.name);
      total += estimateTokens(JSON.stringify(tc.args));
      total += estimateTokens(JSON.stringify(tc.result));
    }
  }
  if (turn.keyEvents) {
    for (const e of turn.keyEvents) {
      total += estimateTokens(e.summary);
      total += estimateTokens(JSON.stringify(e.data));
    }
  }
  return total;
}

/** 从 turns 数组提取所有 pinned events (system 消息 + keyEvents.pinned) */
export function extractPinnedEvents(turns: ChatTurn[]): Array<{
  source: "system" | "event";
  content: string;
  meta?: KeyEvent;
}> {
  const result: Array<{ source: "system" | "event"; content: string; meta?: KeyEvent }> = [];
  for (const t of turns) {
    if (t.role === "system" && t.content) {
      result.push({ source: "system", content: t.content });
    }
    if (t.keyEvents) {
      for (const e of t.keyEvents) {
        if (e.pinned) {
          result.push({ source: "event", content: e.summary, meta: e });
        }
      }
    }
  }
  return result;
}

// ============== ContextManager 类 ==============

/**
 * 多轮上下文管理器 (核心类, 纯 TS, 不依赖 LLM)
 *
 * 用法:
 *   const mgr = new ContextManager({ sessionId: "xxx", defaultStrategy: "extract_events" });
 *   await mgr.restoreSession();
 *   mgr.addTurn({ role: "user", content: "...", timestamp: Date.now() });
 *   const ctx = mgr.getContext(32000, "adaptive");
 *   // ... 调 LLM
 *   await mgr.archiveSession();
 */
export class ContextManager {
  /** 关联 session id (DB 主键) */
  public readonly sessionId: string;
  /** 当前 turns 数组 (内存) */
  public turns: ChatTurn[] = [];
  /** 估算总 token 数 */
  public tokenCount: number = 0;
  /** 标题 (auto: 第一条 user 消息前 30 字) */
  public title: string | null = null;
  /** 总结 (summarize 策略压缩后写入) */
  public summary: string | null = null;
  /** 关联 workspace / user / candidate / project (持久化用) */
  public workspaceId: string = "";
  public userId: string = "";
  public candidateId: string | null = null;
  public projectId: string | null = null;

  /** LLM 总结函数 (注入) */
  private summarizeFn: SummarizeFn | null;
  /** 默认压缩策略 */
  private defaultStrategy: CompressionStrategy;
  /** token 上限 */
  private maxTokens: number;
  /** turns 上限 */
  private maxTurns: number;
  /** 触发压缩阈值 */
  private triggerRatio: number;
  /** 已压缩过 (避免无限循环) */
  private _compressedCount: number = 0;
  /** 已加载 */
  private _loaded: boolean = false;
  /** 已 archive 过 (脏标记) */
  private _dirty: boolean = false;

  constructor(options: ContextManagerOptions & { sessionId: string }) {
    this.sessionId = options.sessionId;
    this.summarizeFn = options.summarizeFn ?? null;
    this.defaultStrategy = options.defaultStrategy ?? "extract_events";
    this.maxTokens = options.maxTokens ?? 32000;
    this.maxTurns = options.maxTurns ?? 20;
    this.triggerRatio = options.triggerRatio ?? 0.7;
  }

  // ---------- 状态管理 ----------

  /** 设置元数据 (持久化前必填) */
  setMeta(meta: { workspaceId: string; userId: string; candidateId?: string; projectId?: string }): void {
    this.workspaceId = meta.workspaceId;
    this.userId = meta.userId;
    if (meta.candidateId !== undefined) this.candidateId = meta.candidateId;
    if (meta.projectId !== undefined) this.projectId = meta.projectId;
    this._dirty = true;
  }

  /** 注入 LLM 总结函数 (运行时, e.g. M2-3 集成到 agent 时) */
  setSummarizeFn(fn: SummarizeFn): void {
    this.summarizeFn = fn;
  }

  // ---------- 核心 API: addTurn ----------

  /**
   * 追加一条 turn, 自动估算 token
   * 触发条件: turns.length > maxTurns OR tokenCount > maxTokens * triggerRatio
   * 自动走默认策略压缩
   */
  async addTurn(turn: ChatTurn): Promise<void> {
    // 防御: turn 没 timestamp → 用 Date.now() (跟默认 ChatTurn 约定对齐)
    if (!turn.timestamp) {
      turn.timestamp = Date.now();
    }
    this.turns.push(turn);
    this.tokenCount += estimateTurnTokens(turn);

    // auto-title: 第一条 user 消息前 30 字
    if (!this.title && turn.role === "user" && turn.content) {
      this.title = turn.content.slice(0, 30) + (turn.content.length > 30 ? "..." : "");
    }

    this._dirty = true;

    // 触发压缩
    if (this.shouldCompress()) {
      await this.compressOldTurns(this.defaultStrategy);
    }
  }

  /** 是否应该触发压缩 */
  shouldCompress(): boolean {
    if (this.turns.length > this.maxTurns) return true;
    if (this.tokenCount > this.maxTokens * this.triggerRatio) return true;
    return false;
  }

  // ---------- 核心 API: getContext ----------

  /**
   * 取 context (按 maxTokens 截断 + 优先级)
   * 优先级: system 消息 + pinned events → 最近 N 轮 (从尾往头)
   */
  getContext(maxTokens?: number, mode: ThinkingMode = "adaptive"): ChatTurn[] {
    const limit = maxTokens ?? this.maxTokens;

    // thinking mode 影响 token 上限 (strategic 多留空间给 thinking)
    // strategic: limit * 0.6 给 turns, 0.4 给 thinking
    // adaptive : limit * 0.75 给 turns, 0.25 给 thinking
    // disabled : limit * 0.9 给 turns, 0.1 给 thinking
    const turnBudget = mode === "strategic" ? limit * 0.6
                     : mode === "disabled" ? limit * 0.9
                     : limit * 0.75;

    const result: ChatTurn[] = [];

    // 1. system 消息 (始终在最前, 不压缩)
    for (const t of this.turns) {
      if (t.role === "system") result.push(t);
    }

    // 2. pinned events (从 turns 里抽出来, 不被压缩)
    const pinned = extractPinnedEvents(this.turns);
    if (pinned.length > 0) {
      const pinnedContent = pinned.map((p) =>
        p.source === "system"
          ? p.content
          : `[关键事件] ${p.meta?.type}: ${p.content}`
      ).join("\n");
      // 作为一个伪 system turn 加进 context (pi-agent-core 接受)
      result.push({
        role: "system",
        content: `【关键事件归档 (pinned, 永远保留)】\n${pinnedContent}`,
        timestamp: 0,
      });
    }

    // 3. 最近 N 轮 (从尾往头, 按 token 累计不超过 turnBudget)
    let budget = turnBudget;
    const tail: ChatTurn[] = [];
    for (let i = this.turns.length - 1; i >= 0; i--) {
      const t = this.turns[i];
      if (t.role === "system") continue; // 已加过
      const tok = estimateTurnTokens(t);
      if (tail.length > 0 && budget - tok < 0) break; // 至少留 1 轮
      tail.unshift(t);
      budget -= tok;
      if (budget <= 0) break;
    }
    result.push(...tail);

    return result;
  }

  /** 取估算 token (调试用) */
  getTokenCount(): number {
    return this.tokenCount;
  }

  // ---------- 核心 API: compressOldTurns ----------

  /**
   * 压缩老 turns (3 种策略)
   * - summarize: 老的 5 轮合 1 段简述 (调 summarizeFn, 失败降级 extract_events)
   * - truncate: 老轮次只保留前 200 字
   * - extract_events: 老轮次只保留 key events, 正文清空
   *
   * 压缩范围: 保留最近 N/2 轮不压缩 (maxTurns / 2), 剩下的压缩
   * 压缩后 token 数必须 < maxTokens * triggerRatio 才算成功, 否则继续
   */
  async compressOldTurns(strategy: CompressionStrategy): Promise<{
    strategy: CompressionStrategy;
    beforeTokens: number;
    afterTokens: number;
    turnsCompressed: number;
    fallback?: "extract_events";
  }> {
    const beforeTokens = this.tokenCount;

    // 早 return: turns 太少且 token 未超阈值
    // - turns <= maxTurns/2: 老的"半 maxTurns"启发式
    // - tokenCount <= maxTokens*triggerRatio: token 预算还宽裕
    // 两者同时满足才 skip (任一不满足都触发压缩)
    if (
      this.turns.length <= this.maxTurns / 2 &&
      this.tokenCount <= this.maxTokens * this.triggerRatio
    ) {
      return {
        strategy,
        beforeTokens,
        afterTokens: this.tokenCount,
        turnsCompressed: 0,
      };
    }

    // 计算 keepTailCount (要保留的最近 N 轮):
    //   - turnKeepCount: 留出 1 轮给压缩后的 head, 不超过 maxTurns
    //   - tokenKeepCount: 从尾往头累加 token, 触发阈值后停, 至少留 1 轮
    //   - 取 min(turnKeepCount, tokenKeepCount, turns.length - 1)
    const targetTokens = Math.max(1, this.maxTokens * this.triggerRatio);
    let tokenKeepCount = 0;
    let cumulativeTokens = 0;
    for (let i = this.turns.length - 1; i >= 0; i--) {
      const tok = estimateTurnTokens(this.turns[i]);
      if (cumulativeTokens + tok > targetTokens && tokenKeepCount >= 1) break;
      cumulativeTokens += tok;
      tokenKeepCount++;
    }
    const turnKeepCount = Math.max(1, this.maxTurns - 1);
    const keepTailCount = Math.max(
      1,
      Math.min(turnKeepCount, tokenKeepCount, Math.max(0, this.turns.length - 1)),
    );

    if (keepTailCount >= this.turns.length) {
      // 没有 head 可压缩 (极端情况, 例如 turns.length <= 1)
      return {
        strategy,
        beforeTokens,
        afterTokens: this.tokenCount,
        turnsCompressed: 0,
      };
    }

    const head = this.turns.slice(0, this.turns.length - keepTailCount);
    const tail = this.turns.slice(this.turns.length - keepTailCount);

    // head 也要限流, 保证压缩后总轮数 <= maxTurns (避免再触发 turn-based 压缩)
    //   - extract_events / truncate: head 每个老 turn 仍占 1 行, 所以要 cap
    //   - summarize: head 合成 1 条 summary turn, 实际只占 1 轮, 无需 cap
    const headCap = Math.max(1, this.maxTurns - keepTailCount);

    let actualStrategy: CompressionStrategy = strategy;
    let fallback: "extract_events" | undefined;

    if (strategy === "summarize") {
      if (!this.summarizeFn) {
        // 降级到 extract_events
        actualStrategy = "extract_events";
        fallback = "extract_events";
      } else {
        try {
          const summary = await this.summarizeFn(head);
          // 把 head 替换成 1 条 summary turn
          this.turns = [
            {
              role: "system",
              content: `【早期对话摘要 (M2-3 自动压缩)】\n${summary}`,
              timestamp: head[0]?.timestamp ?? 0,
            },
            ...tail,
          ];
        } catch (e) {
          // LLM 失败降级
          actualStrategy = "extract_events";
          fallback = "extract_events";
        }
      }
    }

    if (actualStrategy === "truncate") {
      // 老轮次只保留前 200 字 (替换 head 内容, cap 到 headCap 轮)
      this.turns = head
        .map((t) => {
          if (t.role === "system") return t; // 不压 system
          if (t.content.length <= 200) return t;
          return {
            ...t,
            content: t.content.slice(0, 200) + "...",
            toolCalls: undefined, // 工具调用也丢
          };
        })
        .slice(-headCap)  // cap, 老的 head 丢弃
        .concat(tail);
    }

    if (actualStrategy === "extract_events") {
      // 老轮次只保留 key events, 正文清空 (替换 head 内容, cap 到 headCap 轮)
      this.turns = head
        .map((t) => {
          if (t.role === "system") return t;
          const evts = t.keyEvents || [];
          if (evts.length === 0) {
            // 无 event, 保留 [已压缩] 标记 + role
            return {
              ...t,
              content: `[已压缩] 1 轮对话 (无关键事件)`,
              toolCalls: undefined,
            };
          }
          return {
            ...t,
            content: `[已压缩] ${evts.length} 个关键事件 (${evts.map((e) => e.type).join("/")})`,
            toolCalls: undefined,
          };
        })
        .slice(-headCap)  // cap, 老的 head 丢弃
        .concat(tail);
    }

    // 重新估算 token
    this.tokenCount = this.turns.reduce((sum, t) => sum + estimateTurnTokens(t), 0);
    this._compressedCount++;
    this._dirty = true;

    return {
      strategy: actualStrategy,
      beforeTokens,
      afterTokens: this.tokenCount,
      turnsCompressed: head.length,
      fallback,
    };
  }

  // ---------- 核心 API: archiveSession ----------

  /**
   * 归档到 DB (upsert: 第一次写, 后续覆盖)
   * 字段: turns (JSON 字符串) + tokenCount + title + summary
   */
  async archiveSession(): Promise<{ id: string; created: boolean; turns: number; tokenCount: number }> {
    if (!this.workspaceId || !this.userId) {
      throw new Error("ContextManager.archiveSession: workspaceId + userId 必填 (先调 setMeta)");
    }

    const turnsJson = JSON.stringify(this.turns);

    const existing = await prisma.xiaoyouSession.findUnique({
      where: { id: this.sessionId },
    });

    if (existing) {
      await prisma.xiaoyouSession.update({
        where: { id: this.sessionId },
        data: {
          turns: turnsJson,
          tokenCount: this.tokenCount,
          title: this.title,
          summary: this.summary,
          candidateId: this.candidateId ?? undefined,
          projectId: this.projectId ?? undefined,
          updatedAt: new Date(),
        },
      });
      this._dirty = false;
      return { id: this.sessionId, created: false, turns: this.turns.length, tokenCount: this.tokenCount };
    }

    await prisma.xiaoyouSession.create({
      data: {
        id: this.sessionId,
        workspaceId: this.workspaceId,
        userId: this.userId,
        turns: turnsJson,
        tokenCount: this.tokenCount,
        title: this.title,
        summary: this.summary,
        candidateId: this.candidateId ?? undefined,
        projectId: this.projectId ?? undefined,
      },
    });
    this._dirty = false;
    return { id: this.sessionId, created: true, turns: this.turns.length, tokenCount: this.tokenCount };
  }

  // ---------- 核心 API: restoreSession ----------

  /**
   * 从 DB 恢复 (查找 XiaoyouSession 表)
   * 找到 → 加载 turns/title/summary/tokenCount; 没找到 → 返回空数组 (新会话)
   */
  async restoreSession(): Promise<ChatTurn[]> {
    const row = await prisma.xiaoyouSession.findUnique({
      where: { id: this.sessionId },
    });

    if (!row) {
      this.turns = [];
      this.tokenCount = 0;
      this.title = null;
      this.summary = null;
      this._loaded = true;
      return [];
    }

    this.workspaceId = row.workspaceId;
    this.userId = row.userId;
    this.candidateId = row.candidateId ?? null;
    this.projectId = row.projectId ?? null;
    this.title = row.title;
    this.summary = row.summary;
    this.tokenCount = row.tokenCount;

    try {
      const parsed = JSON.parse(row.turns);
      this.turns = Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      console.error(`[context-manager] restoreSession: turns JSON parse 失败 (${this.sessionId}):`, e);
      this.turns = [];
    }

    this._loaded = true;
    this._dirty = false;
    return this.turns;
  }

  // ---------- 辅助 API: 关键事件归档 ----------

  /**
   * 加 pinned event (关键事件, 不被压缩, 永远进 context)
   * 典型用法: 候选人匹配 (score > 0.8) / offer 决策 / 重要沟通
   */
  async addKeyEvent(event: KeyEvent): Promise<void> {
    // 找到最后一个 user turn (or assistant turn), 把 event 加上去
    let target: ChatTurn | null = null;
    for (let i = this.turns.length - 1; i >= 0; i--) {
      if (this.turns[i].role !== "system") {
        target = this.turns[i];
        break;
      }
    }
    if (!target) {
      target = { role: "system", content: "", timestamp: Date.now() };
      this.turns.push(target);
    }
    target.keyEvents = target.keyEvents || [];
    target.keyEvents.push(event);
    this.tokenCount += estimateTokens(event.summary) + estimateTokens(JSON.stringify(event.data));
    this._dirty = true;
  }

  /** 标记 archived (软删) — 跟 DB 列对齐 */
  async markArchived(archived: boolean = true): Promise<void> {
    await prisma.xiaoyouSession.update({
      where: { id: this.sessionId },
      data: { archived },
    });
  }

  // ---------- 静态 API: 不实例化也能用的方法 ----------

  /** 列出某 workspace + user 的所有未归档 session */
  static async listSessions(opts: {
    workspaceId: string;
    userId: string;
    archived?: boolean;
    candidateId?: string;
    projectId?: string;
    limit?: number;
  }): Promise<Array<{
    id: string;
    title: string | null;
    tokenCount: number;
    turnCount: number;
    candidateId: string | null;
    projectId: string | null;
    updatedAt: Date;
  }>> {
    const where: any = {
      workspaceId: opts.workspaceId,
      userId: opts.userId,
    };
    if (opts.archived !== undefined) where.archived = opts.archived;
    if (opts.candidateId) where.candidateId = opts.candidateId;
    if (opts.projectId) where.projectId = opts.projectId;

    const rows = await prisma.xiaoyouSession.findMany({
      where,
      orderBy: { updatedAt: "desc" },
      take: opts.limit ?? 50,
    });

    return rows.map((r) => {
      let turnCount = 0;
      try {
        const arr = JSON.parse(r.turns);
        turnCount = Array.isArray(arr) ? arr.length : 0;
      } catch {
        turnCount = 0;
      }
      return {
        id: r.id,
        title: r.title,
        tokenCount: r.tokenCount,
        turnCount,
        candidateId: r.candidateId ?? null,
        projectId: r.projectId ?? null,
        updatedAt: r.updatedAt,
      };
    });
  }

  /** 生成默认 sessionId (cuid 风格, 跟 prisma 默认对齐) */
  static generateSessionId(): string {
    // 简化版: 时间戳 + 4 位随机 (避免重复)
    return `sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  }
}

// ============== 工厂函数 (便捷封装) ==============

/**
 * 创建或恢复 ContextManager
 * - sessionId 已存在 → restore
 * - sessionId 不存在 → 新建 (turns=空)
 */
export async function createContextManager(opts: ContextManagerOptions & {
  sessionId: string;
  workspaceId: string;
  userId: string;
  candidateId?: string;
  projectId?: string;
}): Promise<ContextManager> {
  const mgr = new ContextManager(opts);
  mgr.setMeta({
    workspaceId: opts.workspaceId,
    userId: opts.userId,
    candidateId: opts.candidateId,
    projectId: opts.projectId,
  });
  await mgr.restoreSession();
  return mgr;
}

/**
 * 取 LLM 总结函数 (注入用, 默认从 llm.ts 走)
 * 不直接 import llm.ts (避免循环依赖), 由调用方注入
 */
export function makeSummarizeFn(llmChat: (system: string, user: string) => Promise<string>): SummarizeFn {
  return async (turns: ChatTurn[]) => {
    const concat = turns
      .filter((t) => t.role !== "system")
      .map((t) => {
        const role = t.role === "user" ? "HR/顾问" : t.role === "assistant" ? "小有" : "工具";
        return `${role}: ${t.content}`;
      })
      .join("\n");
    const summary = await llmChat(
      "你是小有的会话摘要器。简洁总结以下多轮 HR/猎头对话的关键信息 (≤200 字), 包括: 候选人/项目/沟通要点/决策。只返中文摘要, 不要 JSON/格式。",
      concat.slice(0, 8000)  // 截断避免超 token
    );
    return summary.trim().slice(0, 500);
  };
}