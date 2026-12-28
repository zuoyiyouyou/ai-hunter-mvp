// AI Hunter · 小有 (Xiaoyou) Copilot Agent Core (业务逻辑)
// D-12 阶段 3 续: agent.ts 865 行 拆 3 文件 - 2/3 (kickoffSkillLoad + buildContextBlock + history + chat + stream)

import { MINIMAX_MODEL } from "@/lib/llm-model";
import { prisma } from "../prisma";
import { getToolDisplayName } from "./tools";
import { type SafeToolResult } from "./tool-wrapper.ts";
import { llmAgentStream } from "./stream-fn.ts";
import { ALL_AGENT_TOOLS, setToolContext } from "./agent-tools.ts";
import { bindToolContext } from "./tool-context-store.ts";
import { xiaoyouMessagesToAgent, chatTurnsToAgentMessages, type XiaoyouMessageLike } from "./convert-to-llm.ts";
import { loadAllSkills, getActiveSkillTools, buildSkillsSystemPrompt, isSkillsLoaded } from "./skill-init.ts";
import {
  applyThinkingMode,
  DEFAULT_THINKING_MODE,
  isValidThinkingMode,
  type ThinkingMode,
} from "./thinking-mode.ts";
import { getThinkingModeForSession } from "./thinking-session.ts";
import { getUserThinkingMode } from "./thinking-pref.ts";
import { ContextManager, extractPinnedEvents, type ChatTurn } from "./context-manager.ts";
import { Agent } from "@earendil-works/pi-agent-core";
import type { Api, Model } from "@earendil-works/pi-ai";
import {
  type XiaoyouMessage,
  type XiaoyouContext,
  type XiaoyouChatInput,
  type XiaoyouStreamEvent,
  SYSTEM_PROMPT_BASE,
} from "./agent-types";

// ============== Skill 启动加载 (M2-1) ==============
//
// 启动时 fire-and-forget 加载 8 个 skill, 缓存到 skill-init 内部
// 失败不阻塞 (xiaoyouStream 还能用 4 个原生 HR tool)
//
// 时机:
//   - server 启动 → loadAllSkills() (fire-and-forget)
//   - xiaoyouStream 调 → getActiveSkillTools() (取缓存, 没 init 就返空)
//
// 注意:
//   - 第一次 xiaoyouStream 可能在 loadAllSkills 完成前, 此时 skill tools 为空
//   - 后续 xiaoyouStream 会带上新 tools (但同一个 Agent 实例不会, 是 create 时决定)
//   - 实战: server 启动 1-2s 后才接 chat, loadAllSkills 早就完了
let _skillLoadPromise: Promise<unknown> | null = null;
function kickoffSkillLoad() {
  if (_skillLoadPromise) return _skillLoadPromise;
  _skillLoadPromise = loadAllSkills().catch((e) => {
    console.error("[xiaoyou] loadAllSkills failed:", e);
    return { tools: [], promptBlock: "", count: 0, names: [], loadMs: 0, error: String(e) };
  });
  return _skillLoadPromise;
}
// server 启动时立刻触发加载
kickoffSkillLoad();

// ============== 上下文注入 ==============

/**
 * 注入候选人 + 关联项目 + 最近 5 条沟通 到 system prompt
 * 让 LLM 直接基于业务数据回答, 不需要 tool call
 */
async function buildContextBlock(ctx: XiaoyouContext): Promise<string> {
  const blocks: string[] = [];

  if (ctx.candidateId) {
    try {
      const c = await prisma.candidate.findUnique({
        where: { id: ctx.candidateId },
        include: {
          // v0.7.57 修: prisma schema 上 Candidate 的关联字段叫 projects, 不是 projectCandidates
          projects: {
            include: {
              project: { select: { id: true, title: true, status: true, stage: true } },
              stageEvents: { orderBy: { at: "desc" }, take: 5 },
            },
            take: 5,
          },
          communications: { orderBy: { occurredAt: "desc" }, take: 5 },
        },
      });
      if (c) {
        blocks.push(`【当前候选人】
- 姓名: ${c.name}
- 职位: ${c.currentPosition || "—"} @ ${c.currentCompany || "—"}
- 工作年限: ${c.totalWorkYears ?? "—"} 年
- 所在地: ${c.location || "—"}
- 期望薪资: ${c.expectedSalary ?? "—"}W
- 技能标签: ${c.skills?.split(/[,，、]/).slice(0, 5).join("、") || "—"}`);
        if (c.projects.length > 0) {
          const projects = c.projects.map((pc) => {
            const events = pc.stageEvents.map((e) =>
              `  ${e.fromStage || "初始"} → ${e.toStage} @ ${e.at.toISOString().slice(0, 10)} ${e.note ? "「" + e.note + "」" : ""}`
            ).join("\n");
            return `- 项目「${pc.project.title}」(项目 ${pc.projectId}) 当前 stage: ${pc.stage}
  stage 历史:
${events || "  (无)"}`;
          }).join("\n");
          blocks.push(`【关联项目 (${c.projects.length} 个)】
${projects}`);
        }
        if (c.communications.length > 0) {
          const comms = c.communications.map((cm) => {
            const date = cm.occurredAt.toISOString().slice(0, 10);
            const subject = cm.subject || "(无主题)";
            const content = cm.content ? ` — ${cm.content.slice(0, 60)}${cm.content.length > 60 ? "..." : ""}` : "";
            const dir = cm.direction === "inbound" ? "[候选人→我]" : cm.direction === "outbound" ? "[我→候选人]" : "";
            return `- ${date} ${dir} [${cm.type}] ${subject}${content}`;
          }).join("\n");
          blocks.push(`【最近 ${c.communications.length} 条沟通】
${comms}`);
        }
      }
    } catch (e) {
      // 候选人查询失败, 忽略
    }
  }

  if (ctx.projectId && !ctx.candidateId) {
    try {
      const p = await prisma.project.findUnique({
        where: { id: ctx.projectId },
        include: {
          // v0.7.57 修: prisma schema 上 Project 的关联字段叫 candidates, 不是 projectCandidates
          candidates: {
            include: { candidate: { select: { id: true, name: true, currentPosition: true } } },
            take: 10,
          },
        },
      });
      if (p) {
        const pcs = p.candidates.map((pc) =>
          `- ${pc.candidate.name} (${pc.candidate.currentPosition || "—"}) → ${pc.stage}`
        ).join("\n");
        blocks.push(`【当前项目】
- 标题: ${p.title}
- 状态: ${p.status}
- 阶段: ${p.stage}
- 预算: ${p.budget}万

【项目内候选人 (${p.candidates.length} 个)】
${pcs}`);
      }
    } catch (e) {
      // 项目查询失败, 忽略
    }
  }

  if (blocks.length === 0) {
    return "【上下文】无业务数据注入, 当前是通用 chat 模式。";
  }
  return blocks.join("\n\n");
}

// ============== 历史消息管理 (v0.8.3 改为 DB 持久化) ==============
//
// v0.7.55 局限: 进程内 Map<sessionKey, Message[]>, 重启清空, web 端和飞书端不共享
// v0.8.3 修法: 用 XiaoyouChatMessage 表持久化, 跨进程 / 跨重启 / web+飞书共享
//   - 飞书反向通道 v2 直接读这表, 跟 web 端看到一样的 history
//   - sessionKey 跨平台: ${userId}:${candidateId} (web 端和飞书端走同一 key)
//   - 90 天定期清理 (跟 StageAdviceLog 类似)

const HISTORY_MAX = 20;  // 单 session 保留最大条数 (避免 LLM context 超长)

/** 从 DB 加载历史 (异步, 替代原 Map.get) */
async function loadHistoryFromDB(sessionKey: string): Promise<XiaoyouMessage[]> {
  try {
    const rows = await prisma.xiaoyouChatMessage.findMany({
      where: { sessionKey },
      orderBy: { createdAt: "asc" },  // 按时间正序, 老 → 新
      take: HISTORY_MAX * 2,  // 多取一些, 后面截断
    });
    return rows.map((r) => ({
      id: r.id,
      role: r.role as "user" | "assistant" | "tool",
      content: r.content,
      createdAt: r.createdAt.getTime(),
      toolCalls: r.toolCalls ? JSON.parse(r.toolCalls) : undefined,
      toolName: r.toolName ?? undefined,
      toolCallId: r.toolCallId ?? undefined,
      imageUrl: r.imageUrl ?? undefined,  // v0.8.4 多模态
    }));
  } catch (e) {
    console.error("[xiaoyou] loadHistoryFromDB failed:", (e as Error).message);
    return [];
  }
}

/** 追加消息到 DB (异步, 替代原 Map.set) */
async function appendToDB(
  sessionKey: string,
  userId: string,
  msg: XiaoyouMessage,
  source: "web" | "feishu" = "web",
  feishuMeta?: { chatId?: string; msgId?: string },
) {
  try {
    await prisma.xiaoyouChatMessage.create({
      data: {
        id: msg.id,
        sessionKey,
        userId,
        role: msg.role,
        content: msg.content,
        imageUrl: msg.imageUrl,
        toolCalls: msg.toolCalls ? JSON.stringify(msg.toolCalls) : null,
        toolName: msg.toolName,
        toolCallId: msg.toolCallId,
        source,
        feishuChatId: feishuMeta?.chatId,
        feishuMsgId: feishuMeta?.msgId,
        createdAt: new Date(msg.createdAt),
      },
    });

    // 定期清理: 超过 HISTORY_MAX*2 的旧消息删除 (避免 DB 无限增长)
    const oldCount = await prisma.xiaoyouChatMessage.count({ where: { sessionKey } });
    if (oldCount > HISTORY_MAX * 2) {
      const keep = await prisma.xiaoyouChatMessage.findMany({
        where: { sessionKey },
        orderBy: { createdAt: "desc" },
        take: HISTORY_MAX,
        select: { id: true },
      });
      const keepIds = new Set(keep.map((k) => k.id));
      await prisma.xiaoyouChatMessage.deleteMany({
        where: { sessionKey, id: { notIn: Array.from(keepIds) } },
      });
    }
  } catch (e) {
    console.error("[xiaoyou] appendToDB failed:", (e as Error).message);
  }
}

/** 清空某 session 的历史 (v0.8.3 DB 化) */
async function clearHistory(sessionKey: string) {
  try {
    await prisma.xiaoyouChatMessage.deleteMany({ where: { sessionKey } });
  } catch (e) {
    console.error("[xiaoyou] clearHistory failed:", (e as Error).message);
  }
}

/** 同步包装器 (兼容老调用方, 内部 fire-and-forget 异步写) */
function clearHistorySync(sessionKey: string) {
  void clearHistory(sessionKey);
}

/**
 * 找 user 完整对象 (从 ctx.userId + TEAM_MEMBERS)
 * 保留: xiaoyouStream 也要用 (ToolContext.user 注入)
 */
function getUserById(userId: string | undefined) {
  // 找不到就 fallback 到 u-1
  // 实战中 userId 是 cookie session 给的, 跟 getSession(req) 一致
  // 这里 fallback 兜底, 跟 admin-auth 行为一致
  const { TEAM_MEMBERS } = require("../data");
  return TEAM_MEMBERS.find((m: any) => m.id === userId) || TEAM_MEMBERS[0];
}

/**
 * v0.8.22 M1.6 D-1 重构: 非流式 chat (PUT 端点 / e2e 测试用)
 * 内部调 xiaoyouStream 收集事件, 返 {reply, toolCalls, roundCount}
 *
 * 走 xiaoyouStream 而非自己开 OpenAI client:
 *   - 共享 pi-agent-core Agent class (tool_call_id 配对 100% 正确, 修老 PUT 路径 M3 偶发 bug)
 *   - 共享 clientPool (多 key failover + DB 优先 + .env 兜底)
 *   - 共享 max_tool_rounds=5 上限 (跟 SSE 行为一致)
 *   - 共享 context 注入 (候选人/项目/沟通)
 *
 * 返回字段:
 *   - reply: 最终文本回复 (所有 chunk 累加)
 *   - toolCalls: 调过的 tool 列表 (含 SafeToolResult)
 *   - roundCount: 调 tool 的次数 (近似 LLM 调用轮数)
 */
export async function xiaoyouChat(input: XiaoyouChatInput): Promise<{
  reply: string;
  toolCalls: Array<{ name: string; args: any; result: SafeToolResult }>;
  roundCount: number;
}> {
  let reply = "";
  const toolCalls: Array<{ name: string; args: any; result: SafeToolResult }> = [];
  let toolCallCount = 0;

  // 内部调 xiaoyouStream 收集事件
  for await (const evt of xiaoyouStream(input)) {
    if (evt.type === "chunk") {
      // 累加文本 chunk
      reply += evt.content;
    } else if (evt.type === "toolCall") {
      if (evt.status === "calling") continue;  // 调用中不算
      toolCallCount++;
      // done/error 都记入 toolCalls, 调用方按 ok 判断
      const ok = evt.status === "done";
      toolCalls.push({
        name: evt.name,
        args: evt.args,
        result: {
          ok,
          toolName: evt.name,
          data: ok ? evt.result : undefined,
          latencyMs: evt.latencyMs || 0,
          // 错误时填 error/message/code
          ...((!ok) ? {
            error: (evt.error || "unknown") as any,
            message: evt.message || "tool execution error",
            code: 500,
          } : {}),
        } as SafeToolResult,
      });
    } else if (evt.type === "done") {
      // SSE 结束, 跳出循环
      break;
    }
  }

  return {
    reply,
    toolCalls,
    roundCount: toolCallCount,
  };
}

// ============== 流式 (v0.8.19+ M1.2: pi-agent-core Agent class 驱动) ==============

/**
 * 默认 model (pi-agent-core 要求)
 * 实际 model 来自 llm.ts clientPool 的 entry.modelName,这里占位
 * v0.8.22 M1.6 D-4 修: maxTokens 4000 → 3500 (折中, M3 thinking + tool_call 不被截断)
 *   老 xiaoyouChat (PUT) 硬编 1500, xiaoyouStream (SSE) 用 model.maxTokens (4000), 都不够
 *   修后统一 3500, 跟 M3 reasoning 模型 thinking 模式实测匹配
 *
 * v0.8.42+ M2-2: model.maxTokens 不再硬编,改走 buildModelForMode(thinkingMode)
 *   - 兼容: 没传 mode 时返 3500 (跟老默认值一致)
 *   - 3 档分别: strategic 4000 / adaptive 2500 / disabled 1500
 */
const XIAOYOU_DEFAULT_MODEL_BASE: Model<Api> = {
	id: MINIMAX_MODEL,
	name: MINIMAX_MODEL,
	api: "openai-completions" as Api,
	provider: "minimax",
	baseUrl: "https://api.minimax.chat/v1",
	reasoning: true,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 128000,
	maxTokens: 3500,
};

/**
 * 按 thinking mode 构造 model (cloned, maxTokens 来自 THINKING_CONFIGS)
 * 不传 / 非法 mode → fallback 到 DEFAULT_THINKING_MODE (3500, 跟老默认一致)
 */
function buildModelForMode(mode: ThinkingMode | string | undefined): Model<Api> {
	const validMode = isValidThinkingMode(mode) ? mode : DEFAULT_THINKING_MODE;
	const cfg = THINKING_CONFIGS_REF[validMode];
	return { ...XIAOYOU_DEFAULT_MODEL_BASE, maxTokens: cfg.maxTokens };
}

// lazy import 避免循环依赖 (thinking-mode.ts 不引 agent.ts, 安全)
// 性能: 一次性 require, 后续用 ref
const THINKING_CONFIGS_REF = require("./thinking-mode.ts").THINKING_CONFIGS;

/**
 * v2 流式 chat: 用 pi-agent-core Agent class 替代原 for 循环。
 * 保留 SSE 输出格式 (XiaoyouStreamEvent),不破坏前端协议。
 * 内部用 llmAgentStream 包装的 LLMKey 多 key failover + 流式 tool_call。
 *
 * v0.8.40+ M2-1: 启动时 fire-and-forget 加载 8 个 skill (走 skill-init),
 *   - system prompt 注入 "可用 skills" 描述块
 *   - Agent.tools 合并 ALL_AGENT_TOOLS (4 个 HR tool) + skill tools (8 个)
 *   - skill 内部用 ToolContext 走 isAuthorized + checkRateLimit
 *
 * v0.8.42+ M2-2: thinking mode 集成
 *   - input.thinkingMode 优先 (显式传入, e2e / API override)
 *   - 否则 session override (xiaoyou_set_thinking_mode tool 写过)
 *   - 否则 UserPreference.thinkingMode (DB 默认)
 *   - 否则 DEFAULT_THINKING_MODE ("adaptive")
 *   - model.maxTokens + systemPromptHint 由 mode 决定
 *   - text_delta 流式剥离 <think>...</think> 块 (injectThinking=true 时)
 */

// 2026-09-11 交接优化: 原文件 362 行 JSDoc 缺少闭合 */, 导致 xiaoyouStream 函数被吞进注释
//   (webpack 报 "Export 'xiaoyouStream' is not defined", 外部 import 拿到 undefined, 运行时即崩)
//   修法: 补闭合 + 实现改为私有 _xiaoyouStreamImpl, 用普通 function wrapper 导出
async function* _xiaoyouStreamImpl(
	input: XiaoyouChatInput
): AsyncGenerator<XiaoyouStreamEvent> {
	const { sessionKey, message, context } = input;

	// M2-2: 解析 thinking mode (4 级 fallback)
	// 1) input.thinkingMode 显式传入 (e2e 测试 / 前端 override)
	// 2) session 内存 override (xiaoyou_set_thinking_mode tool 写过)
	// 3) UserPreference.thinkingMode (DB 默认)
	// 4) DEFAULT_THINKING_MODE ("adaptive")
	let resolvedMode: ThinkingMode | string | undefined = input.thinkingMode;
	if (!resolvedMode) {
		resolvedMode = getThinkingModeForSession(sessionKey);
	}
	if (!isValidThinkingMode(resolvedMode)) {
		// 从 DB 拿 (异步, 失败 → fallback default)
		try {
			resolvedMode = await getUserThinkingMode(context.userId);
		} catch {
			resolvedMode = DEFAULT_THINKING_MODE;
		}
	}
	const finalMode: ThinkingMode = isValidThinkingMode(resolvedMode)
		? (resolvedMode as ThinkingMode)
		: DEFAULT_THINKING_MODE;
	const userId = context.userId || sessionKey.split(":")[0] || "u-1";

	// 0.5 (M2-1) 确保 skill 已加载 (第一次调时, 等待 kickoffSkillLoad 完成)
	if (!isSkillsLoaded()) {
		await _skillLoadPromise?.catch(() => {});
	}

	// 0.6 (M2-1) 拼 system prompt: base + 上下文 + skills 描述块
	const skillsBlock = buildSkillsSystemPrompt();
	const contextBlock = await buildContextBlock(context);
	let baseSystemPrompt = `${SYSTEM_PROMPT_BASE}\n\n${contextBlock}${
		skillsBlock ? `\n\n${skillsBlock}` : ""
	}\n\n**用户身份**: ${context.userId || "未登录"}\n**当前路径**: ${context.currentPath || "—"}`;

	// M2-3: 多轮上下文管理 — 当 sessionId 提供时, 启动 ContextManager
	// 1) 提前拿到 user.workspaceId (data.ts mock 缺 workspaceId, 从 prisma 拿)
	// 2) restoreSession: 从 XiaoyouSession 表加载历史
	// 3) pinned events → 注入 system prompt (永远保留, 跟压缩无关)
	// 4) getContext → 转 historyAgents (system 跳过)
	// 5) 不传 sessionId → 走老的 XiaoyouChatMessage 单轮模式
	let sessionMgr: ContextManager | null = null;
	let sessionTurnsForPersist: ChatTurn[] = [];
	let pinnedBlock = "";
	if (input.sessionId) {
		try {
			const dbUser = userId
				? await prisma.user.findUnique({
						where: { id: userId },
						select: { workspaceId: true },
				  }).catch(() => null)
				: null;
			const workspaceId = dbUser?.workspaceId;
			if (workspaceId) {
				sessionMgr = new ContextManager({
					sessionId: input.sessionId,
					defaultStrategy: "extract_events",
				});
				sessionMgr.setMeta({
					workspaceId,
					userId,
					candidateId: input.context.candidateId,
					projectId: input.context.projectId,
				});
				await sessionMgr.restoreSession();
				// pinned events 注入 system prompt
				const pinned = extractPinnedEvents(sessionMgr.turns);
				if (pinned.length > 0) {
					pinnedBlock = pinned
						.map((p) =>
							p.source === "system"
								? p.content
								: `[${p.meta?.type || "event"}] ${p.content}`,
						)
						.join("\n");
				}
			} else {
				console.warn(`[xiaoyou] sessionId=${input.sessionId} 但 user=${userId} 无 workspaceId, 退化成单轮模式`);
				sessionMgr = null;
			}
		} catch (e) {
			console.error(`[xiaoyou] ContextManager.restoreSession 失败, 退化成单轮模式:`, e);
			sessionMgr = null;
		}
	}

	if (pinnedBlock) {
		baseSystemPrompt += `\n\n【关键事件归档 (M2-3 pinned, 永远保留)】\n${pinnedBlock}`;
	}

	// M2-2: 注入 thinking mode hint (末尾追加 systemPromptHint)
	const _tmo = applyThinkingMode({ systemPrompt: baseSystemPrompt }, finalMode);
	const systemPrompt = _tmo.systemPrompt || baseSystemPrompt;
	// _thinkingMaxTokens 备查 (实际 maxTokens 来自 buildModelForMode)
	const _thinkingMaxTokens = _tmo.maxTokens;
	void _thinkingMaxTokens;

	// 2. 加载历史
	//    M2-3: 优先从 ContextManager.getContext 拿 (压缩后 + token 预算 + pinned 永久)
	//    退化: sessionMgr 为 null 时, 走老的 XiaoyouChatMessage 单轮模式
	let historyAgents: any[];
	if (sessionMgr) {
		// 2026-09-11 交接优化: 原 CtxThinkingMode 是笔误 (context-manager.ts 导出名就叫 ThinkingMode), 且该行此前被未闭合 JSDoc 吞掉
		const sessionTurns = sessionMgr.getContext(128000, finalMode as ThinkingMode);
		// getContext 返回的 system 消息里已经包含 pinned events 块 (合成 system)
		// 我们手工抽 pinnedBlock 注入 prompt 后, 这里再过滤掉 system 消息避免重复
		historyAgents = chatTurnsToAgentMessages(
			sessionTurns.filter((t) => t.role !== "system"),
		);
	} else {
		const history = (await loadHistoryFromDB(sessionKey)).slice(-10);
		historyAgents = xiaoyouMessagesToAgent(history as XiaoyouMessageLike[]);
	}

	// 3. 构造 user AgentMessage (支持多模态)
	let userAgentMessage: any;
	if (input.imageUrl) {
		userAgentMessage = {
			role: "user",
			content: [
				{ type: "text", text: message || "请描述这张图片" },
				{ type: "image", data: input.imageUrl, mimeType: "image/jpeg" },
			],
			timestamp: Date.now(),
		};
	} else {
		userAgentMessage = {
			role: "user",
			content: message || "",
			timestamp: Date.now(),
		};
	}

	// 4. 保存 user message
	await appendToDB(sessionKey, userId, {
		id: `u-${Date.now()}`,
		role: "user",
		content: message,
		imageUrl: input.imageUrl,
		createdAt: Date.now(),
	});

	// 5. 注入 ToolContext
	// 2026-11-26 越权竞态修复: ToolContext 原来只存在进程级 globalThis, 并发请求互相覆盖
	//   ⇒ 角色校验跑在别的用户身上 (实测 finance 能执行 advisor-only 的工具)。
	//   现在把 ctx 绑进每个 tool (execute 时在 als.run(ctx) 内跑), 与并发无关。
	const user = getUserById(context.userId);
	const toolCtx = { user, candidateId: context.candidateId, projectId: context.projectId };
	setToolContext(toolCtx);

	// 6. 构造 Agent (M2-1: 合并 4 HR tool + 8 skill tool + M2-2 thinking mode)
	const allTools = bindToolContext([...ALL_AGENT_TOOLS, ...getActiveSkillTools()], toolCtx);
	const agentModel = buildModelForMode(finalMode);
	const agent = new Agent({
		initialState: {
			systemPrompt,
			model: agentModel,
			thinkingLevel: "off",
			tools: allTools,
			messages: [...historyAgents, userAgentMessage],
		},
		streamFn: llmAgentStream as any,
	});

	// 7. 事件队列 + agent_done 信号
	const eventQueue: XiaoyouStreamEvent[] = [];
	const agentDoneRef: { value: boolean } = { value: false };
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	let agentDoneResolver: any = null;

	// 缓存 tool_execution_start 的 args(供 tool_execution_end 用)
	const toolCallArgsCache = new Map<string, any>();

	// M2-2: think 块流式剥离 (injectThinking=true 时)
	// 用状态机跟踪是否在 <think>...</think> 内,只 emit 块外的文本
	// 简化处理: 累积 buffer, 找到 <think> → inThink=true 不 emit, 找到 </think> → out
	let _thinkBuffer = "";
	let _inThink = false;
	function _emitChunkStripped(delta: string): void {
		if (!delta) return;
		// disabled 模式不剥离 (model 应不输出 think 块)
		if (!_tmo.injectThinking) {
			eventQueue.push({ type: "chunk", content: delta });
			return;
		}
		_thinkBuffer += delta;
		while (_thinkBuffer.length > 0) {
			if (_inThink) {
				const endIdx = _thinkBuffer.indexOf("</think>");
				if (endIdx === -1) break; // 等更多 chunk
				_thinkBuffer = _thinkBuffer.slice(endIdx + "</think>".length);
				_inThink = false;
				continue;
			}
			const startIdx = _thinkBuffer.indexOf("<think>");
			if (startIdx === -1) {
				if (_thinkBuffer.length > 0) {
					eventQueue.push({ type: "chunk", content: _thinkBuffer });
					_thinkBuffer = "";
				}
				break;
			}
			if (startIdx > 0) {
				eventQueue.push({ type: "chunk", content: _thinkBuffer.slice(0, startIdx) });
			}
			_thinkBuffer = _thinkBuffer.slice(startIdx + "<think>".length);
			_inThink = true;
		}
	}

	// 订阅事件 → 转 XiaoyouStreamEvent
	const unsubscribe = agent.subscribe(async (event) => {
		if (event.type === "message_update") {
			const amEvent = event.assistantMessageEvent;
			if (amEvent.type === "text_delta") {
				_emitChunkStripped(amEvent.delta);
			}
		} else if (event.type === "tool_execution_start") {
			toolCallArgsCache.set(event.toolCallId, event.args);
			eventQueue.push({
				type: "toolCall",
				name: event.toolName,
				displayName: getToolDisplayName(event.toolName),
				args: event.args,
				status: "calling",
			});
		} else if (event.type === "tool_execution_end") {
			const cachedArgs = toolCallArgsCache.get(event.toolCallId) || {};
			if (event.isError) {
				eventQueue.push({
					type: "toolCall",
					name: event.toolName,
					displayName: getToolDisplayName(event.toolName),
					args: cachedArgs,
					status: "error",
					error: "tool_error",
					message: JSON.stringify(event.result),
				});
			} else {
				eventQueue.push({
					type: "toolCall",
					name: event.toolName,
					displayName: getToolDisplayName(event.toolName),
					args: cachedArgs,
					status: "done",
					result: event.result,
				});
			}
			toolCallArgsCache.delete(event.toolCallId);
		} else if (event.type === "agent_end") {
			agentDoneRef.value = true;
			if (agentDoneResolver) agentDoneResolver();
		}
	});

	// 8. 启动 agent (fire-and-forget)
	const streamErrorRef: { value: string | null } = { value: null };
	agent.prompt(userAgentMessage).catch((e) => {
		streamErrorRef.value = e?.message || String(e);
		agentDoneRef.value = true;
		if (agentDoneResolver) agentDoneResolver();
	});

	// 9. yield events (polling 模式)
	let toolCallCount = 0;
	let loopCount = 0;
	let assistantText = "";  // M2-3: 收集 assistant 最终文本, 走 ContextManager.addTurn
	const maxLoop = 600; // 60s 上限 (10ms × 600)
	while (loopCount < maxLoop) {
		loopCount++;
		while (eventQueue.length > 0) {
			const evt = eventQueue.shift()!;
			if (evt.type === "toolCall") toolCallCount++;
			if (evt.type === "chunk") assistantText += evt.content;  // M2-3: 累积文本
			yield evt;
		}
		if (agentDoneRef.value) {
			yield { type: "done", sessionKey, toolCallCount };
			break;
		}
		await new Promise((r) => setTimeout(r, 10));
	}

	unsubscribe();

	// 10. 错误处理
	if (streamErrorRef.value) {
		console.error(`[小有] Agent 异常: ${streamErrorRef.value}`);
		yield {
			type: "chunk",
			content: `抱歉, 我现在有点小问题 (\`${streamErrorRef.value.slice(0, 80)}\`), 稍后再试。`,
		};
	}

	// 11. M2-3: 多轮上下文管理 — 写回 ContextManager
	//   - addTurn user (本轮用户消息)
	//   - addTurn assistant (LLM 累计回复, 含 tool_use 过程 LLM 也会出 text)
	//   - 自动 compress 触发: turns > maxTurns OR tokenCount > maxTokens * triggerRatio (ContextManager 内部)
	//   - archiveSession: 持久化到 DB
	//   - 失败不抛错 (ContextManager.archiveSession 内部有 try/catch, 但保险起见再包一层)
	if (sessionMgr) {
		try {
			const userTs = Date.now();
			await sessionMgr.addTurn({ role: "user", content: message, timestamp: userTs });
			if (assistantText) {
				await sessionMgr.addTurn({ role: "assistant", content: assistantText, timestamp: userTs + 1 });
			}
			await sessionMgr.archiveSession();
		} catch (e) {
			console.error(`[小有] M2-3 ContextManager 写回失败 (sessionId=${input.sessionId}):`, e);
		}
	}
}


/** 清空历史 (前端点"新对话"时调, v0.8.3 改 async DB) */
export async function xiaoyouClearHistory(sessionKey: string) {
  await clearHistory(sessionKey);
}

/** 取历史 (前端初次加载历史消息时调, v0.8.3 改 async DB) */
export async function xiaoyouGetHistory(sessionKey: string): Promise<XiaoyouMessage[]> {
  return await loadHistoryFromDB(sessionKey);
}

// 2026-09-11 交接优化: 普通 function wrapper 导出 (SWC 对 async generator 顶层导出绑定丢失, 见 _xiaoyouStreamImpl 处注释)
export function xiaoyouStream(
  input: XiaoyouChatInput
): AsyncGenerator<XiaoyouStreamEvent> {
  return _xiaoyouStreamImpl(input);
}
