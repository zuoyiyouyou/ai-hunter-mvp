/**
 * v0.8.19+ M1.3: pi-agent-core StreamFn adapter (共享 llm-pool)
 *
 * 把 LLMKey + OpenAI streaming 包装成 pi-agent-core 期望的
 * AssistantMessageEventStream 格式。
 *
 * 关键:
 *  - v0.8.19 M1.3: clientPool / init / recordUsage / markKeyDead 全从 @/lib/llm-pool 共享
 *    (跟 src/lib/llm.ts 同一份 clientPool, admin 改 key 后 refreshLLMClients 一次两边都更新)
 *  - 流式文本 + tool_call args JSON 累积
 *  - 错误 → yield error event (不 throw,让 agent loop 处理)
 *  - tool_call 完整解析 (delta args 累积 → 完整 JSON)
 *
 * 事件类型 (从 pi-ai 严格):
 *   { type: "start", partial }
 *   { type: "text_start"|"thinking_start"|"toolcall_start", contentIndex, partial }
 *   { type: "text_delta"|"thinking_delta"|"toolcall_delta", contentIndex, delta, partial }
 *   { type: "text_end"|"thinking_end", contentIndex, content, partial }
 *   { type: "toolcall_end", contentIndex, toolCall, partial }
 *   { type: "done", reason, message }
 *   { type: "error", reason, error: AssistantMessage }  ← 注意 error 是 AssistantMessage 不是 Error
 */

import { EventStream } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import type {
	Api,
	AssistantMessage,
	AssistantMessageEvent,
	Context,
	Model,
	SimpleStreamOptions,
	TextContent,
	ToolCall,
	Usage,
} from "@earendil-works/pi-ai";

// 2026-12-10: 有效模型名按 tier 决定 (主力层用 llm-model.ts 唯一来源, 灾备层用它自己的)
import { effectiveModelName } from "../llm-tier.ts";
// 2026-12-10: 与 llmChat 共用同一个错误分类器 (决定该不该换下一把 key)
import { defaultClassifyError as classifyError } from "./smart-failover.ts";

import {
	clientPool,
	ensureInit,
	isFailoverError,
	recordUsageDb,
	markKeyDeadAsync,
	markEntryDead,
	MODEL as DEFAULT_MODEL,
} from "../llm-pool.ts";

// ============== 用量统计 (fire-and-forget, 委托给 llm-pool) ==============
// v0.8.19 M1.3: recordUsageDb 已经在 llm-pool 实现, 这里只包一层 caller 标识
function recordUsageAsync(
	entry: typeof clientPool[number],
	usage: Usage,
	status: "ok" | "error",
	errorMsg?: string,
	startTime?: number
) {
	recordUsageDb(
		entry,
		{
			prompt_tokens: usage.input,
			completion_tokens: usage.output,
			total_tokens: usage.totalTokens,
		},
		status,
		errorMsg,
		startTime,
		"llmAgentStream" // caller 标识, 区分 llmChat / llmStream / llmAgentStream
	);
}

const EMPTY_USAGE: Usage = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

interface ToolCallBuilder {
	id: string;
	name: string;
	argsJson: string;
}

// 工具:创建一个空 message
function createMessage(
	model: Model<Api>,
	stopReason: AssistantMessage["stopReason"] = "stop",
	errorMessage?: string
): AssistantMessage {
	return {
		role: "assistant",
		content: errorMessage ? [{ type: "text", text: errorMessage }] : [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: EMPTY_USAGE,
		stopReason,
		errorMessage,
		timestamp: Date.now(),
	};
}

// ============== 单个 client 的 streaming 收集 ==============

async function* collectEvents(
	client: any, // OpenAI 类型, 避免循环 import
	modelName: string,
	model: Model<Api>,
	context: Context,
	options?: SimpleStreamOptions
): AsyncGenerator<AssistantMessageEvent> {
	const partial = createMessage(model, "stop");

	// 构造 OpenAI request
	const openaiMessages: any[] = context.messages
		.filter((m) => m.role === "user" || m.role === "assistant" || m.role === "toolResult")
		.map((m: any) => {
			if (m.role === "user") return { role: "user" as const, content: m.content };
			if (m.role === "assistant") {
				if (Array.isArray(m.content)) {
					const toolCalls = m.content.filter((c: any) => c.type === "toolCall");
					const text = m.content.find((c: any) => c.type === "text")?.text;
					return {
						role: "assistant" as const,
						content: text || null,
						...(toolCalls.length > 0
							? {
									tool_calls: toolCalls.map((tc: any) => ({
										id: tc.id,
										type: "function" as const,
										function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
									})),
								}
							: {}),
					};
				}
				return { role: "assistant" as const, content: m.content };
			}
			if (m.role === "toolResult") {
				return {
					role: "tool" as const,
					tool_call_id: m.toolCallId,
					name: m.toolName,
					content: typeof m.content === "string" ? m.content : JSON.stringify(m.content),
				};
			}
			return null;
		})
		.filter((m) => m !== null);

	const openaiTools = (context.tools || []).map((t: any) => ({
		type: "function" as const,
		function: {
			name: t.name,
			description: t.label || t.name,
			parameters: t.parameters,
		},
	}));

	yield { type: "start", partial: { ...partial } };

	const streamParams: any = {
		model: modelName,
		messages: [
			...(context.systemPrompt
				? [{ role: "system" as const, content: context.systemPrompt }]
				: []),
			...openaiMessages,
		],
		stream: true,
		stream_options: { include_usage: true },
	};
	if (openaiTools.length > 0) {
		streamParams.tools = openaiTools;
		streamParams.tool_choice = "auto";
	}
	if (options?.temperature !== undefined) streamParams.temperature = options.temperature;
	if (options?.maxTokens !== undefined) streamParams.max_tokens = options.maxTokens;

	const stream = (await client.chat.completions.create(
		streamParams,
	)) as unknown as AsyncIterable<any>;

	let textStarted = false;
	let thinkingStarted = false;
	const toolCallBuilders = new Map<number, ToolCallBuilder>();
	const toolCallStarted = new Set<number>();
	let finishReason: string | null = null;
	let usage: Usage = EMPTY_USAGE;

	for await (const chunk of stream) {
		if (chunk.usage) {
			usage = {
				input: chunk.usage.prompt_tokens || 0,
				output: chunk.usage.completion_tokens || 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: chunk.usage.total_tokens || 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			};
			partial.usage = usage;
		}
		const choice = chunk.choices?.[0];
		if (!choice) continue;

		if (choice.delta?.content) {
			const text = choice.delta.content;
			const lastText = partial.content.find((c) => c.type === "text") as TextContent | undefined;
			if (lastText) {
				lastText.text += text;
			} else {
				partial.content.push({ type: "text", text });
			}
			if (!textStarted) {
				textStarted = true;
				yield { type: "text_start", contentIndex: 0, partial: { ...partial } };
			}
			yield { type: "text_delta", contentIndex: 0, delta: text, partial: { ...partial } };
		}

		if (choice.delta?.reasoning_content) {
			if (!thinkingStarted) {
				thinkingStarted = true;
				yield { type: "thinking_start", contentIndex: 0, partial: { ...partial } };
			}
			yield {
				type: "thinking_delta",
				contentIndex: 0,
				delta: choice.delta.reasoning_content,
				partial: { ...partial },
			};
		}

		if (choice.delta?.tool_calls) {
			for (const tcDelta of choice.delta.tool_calls) {
				const idx = tcDelta.index;
				let builder = toolCallBuilders.get(idx);
				if (!builder) {
					builder = { id: tcDelta.id || `tc-${idx}`, name: tcDelta.function?.name || "", argsJson: "" };
					toolCallBuilders.set(idx, builder);
				}
				if (tcDelta.id) builder.id = tcDelta.id;
				if (tcDelta.function?.name) builder.name = tcDelta.function.name;
				if (tcDelta.function?.arguments) {
					builder.argsJson += tcDelta.function.arguments;
					if (!toolCallStarted.has(idx)) {
						toolCallStarted.add(idx);
						yield { type: "toolcall_start", contentIndex: idx, partial: { ...partial } };
					}
					yield {
						type: "toolcall_delta",
						contentIndex: idx,
						delta: tcDelta.function.arguments,
						partial: { ...partial },
					};
				}
			}
		}

		if (choice.finish_reason) {
			finishReason = choice.finish_reason;
		}
	}

	if (textStarted) {
		const textContent = partial.content.find((c) => c.type === "text") as TextContent | undefined;
		yield { type: "text_end", contentIndex: 0, content: textContent?.text || "", partial: { ...partial } };
	}
	if (thinkingStarted) {
		yield { type: "thinking_end", contentIndex: 0, content: "", partial: { ...partial } };
	}

	const sortedIndices = Array.from(toolCallBuilders.keys()).sort((a, b) => a - b);
	for (const idx of sortedIndices) {
		const b = toolCallBuilders.get(idx)!;
		let argsObj: any = {};
		try {
			argsObj = JSON.parse(b.argsJson || "{}");
		} catch {
			argsObj = {};
		}
		const toolCall: ToolCall = {
			type: "toolCall",
			id: b.id,
			name: b.name,
			arguments: argsObj,
		};
		partial.content.push(toolCall);
		yield { type: "toolcall_end", contentIndex: idx, toolCall, partial: { ...partial } };
	}

	let stopReason: AssistantMessage["stopReason"] = "stop";
	if (toolCallBuilders.size > 0) {
		stopReason = "toolUse";
	} else if (finishReason === "length") {
		stopReason = "length";
	} else if (finishReason === "stop" || finishReason === "content_filter") {
		stopReason = "stop";
	}
	partial.stopReason = stopReason;

	yield { type: "done", reason: stopReason, message: partial };
}

// ============== 主入口: streamFn ==============

export const llmAgentStream: StreamFn = async (model, context, options) => {
	// v0.8.19 M1.3: 共享 ensureInit (DB 优先 + .env fallback), 跟 llm.ts 同一份 clientPool
	await ensureInit();

	let lastError = "";

	// 2026-12-10 (灾备演练实测发现, P1): 原来这个循环体末尾是**无条件 return stream**,
	//   ⇒ 只会试**第一把** alive key, 后面几把形同摆设 (注释里写的 "fail 后切下一个"
	//   实际从未发生)。所以小友 chat 在主力层(MiniMax)断供时不会降级到灾备层(magpie)。
	//   现在把「按 key 轮换」搬进异步推送体里: 失败且错误可切 ⇒ 记用量 → 试下一把;
	//   池按 tier 排序 (tier 0 主力在前, tier 1 灾备在后) ⇒ 天然先主力后灾备。
	const entries = clientPool.filter((e) => e.alive);

	// 所有 key 都失败
	if (entries.length === 0) {
		const errMsg = `All LLM keys failed (failover exhausted). Last error: ${(lastError || "no alive key").slice(0, 200)}`;
		console.error(`[stream-fn] ${errMsg}`);
		const errorMessage = createMessage(model, "error", errMsg);
		const emptyStream = new EventStream<AssistantMessageEvent, AssistantMessage>(
			(e) => e.type === "done" || e.type === "error",
			(e) => (e.type === "done" ? e.message : errorMessage)
		);
		emptyStream.push({ type: "start", partial: { ...errorMessage } });
		emptyStream.push({ type: "error", reason: "error", error: errorMessage });
		emptyStream.end(errorMessage);
		return emptyStream;
	}

	const finalMessageRef: { value: AssistantMessage | null } = { value: null };

	// EventStream<AssistantMessageEvent, AssistantMessage> — TFinal 必须是 AssistantMessage
	const stream = new EventStream<AssistantMessageEvent, AssistantMessage>(
		(e) => e.type === "done" || e.type === "error",
		(e) => (e.type === "done" ? e.message : createMessage(model, "error", "stream error"))
	);

	// 异步 push events (内部按 key 轮换)
	(async () => {
		let pushedStart = false;
		for (let i = 0; i < entries.length; i++) {
			const entry = entries[i];
			const isLast = i === entries.length - 1;

			// 2026-12-10: 有效模型名按 tier 决定 (见 src/lib/llm-tier.ts effectiveModelName)
			//   主力层 (tier 0) ⇒ llm-model.ts 的唯一来源; 灾备层 ⇒ 用它自己的模型名。
			//   之前直接用 entry.modelName, DB 里一个陈旧模型行就能把主力层拖去请求旧模型。
			const modelName = effectiveModelName(entry, model.id || DEFAULT_MODEL);
			const startTime = Date.now();

			try {
				for await (const event of collectEvents(entry.client, modelName, model, context, options)) {
					// 2026-12-10: 换 key 重试时**不能**再发一次 "start" ——
					//   pi-agent-core 收到 start 会往 context.messages 压一条新的 assistant 消息,
					//   发两次就会在对话历史里留一条空的 assistant 回合。
					//   (text/toolcall 等 delta 事件仍照发, partial 会被逐条覆盖, 内容不受影响)
					if (event.type === "start") {
						if (pushedStart) continue;
						pushedStart = true;
					}
					if (event.type === "done") {
						finalMessageRef.value = event.message;
					}
					stream.push(event);
				}
				if (finalMessageRef.value) {
					stream.end(finalMessageRef.value);
				} else {
					stream.end(createMessage(model, "stop"));
				}
				if (finalMessageRef.value) {
					recordUsageAsync(entry, finalMessageRef.value.usage, "ok", undefined, startTime);
				}
				return;
			} catch (e: any) {
				const errMsg = String(e?.message ?? e ?? "unknown");
				lastError = errMsg;
				recordUsageAsync(entry, EMPTY_USAGE, "error", errMsg, startTime);

				// v0.8.19 M1.3: DB key 标 dead 委托给 llm-pool
				// 2026-11-26: 改用 markEntryDead (记 deadAt, 冷却期满可自动复活)
				if (isFailoverError(e)) {
					console.warn(`[stream-fn] key ${entry.name} failover: ${errMsg.slice(0, 100)}`);
					markEntryDead(entry, e);
				}

				// 2026-12-10: 判定该不该换下一把 key (与 llmChat 用同一个分类器)
				//   网络错 (Connection error. / ECONN* / timeout) / 401 / 403 / 5xx ⇒ 换
				//   429 限流 ⇒ 不换 (重试同 key), 与 llmChat 口径一致
				const classified = classifyError(e);
				if (classified.switchKey && !isLast) {
					console.warn(
						`[stream-fn] key ${entry.name} 失败 (${classified.reason}), 切下一把 key ` +
							`(${i + 1}/${entries.length})`,
					);
					continue;
				}

				const errorMessage = createMessage(model, "error", errMsg);
				stream.push({ type: "error", reason: "error", error: errorMessage });
				stream.end(errorMessage);
				return;
			}
		}
	})();

	// 延迟一下,让 async 推送开始
	await new Promise((r) => setTimeout(r, 0));

	return stream;
};
