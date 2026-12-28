/**
 * v0.8.19+ M1.2: XiaoyouMessage[] → AgentMessage[] 转换.
 *
 * 把 xiaoyou/agent.ts 的内部消息格式转成 pi-agent-core 期望的 AgentMessage[]。
 *
 * 关键映射:
 *   XiaoyouMessage.role="user" + imageUrl → UserMessage (multi-modal)
 *   XiaoyouMessage.role="user"             → UserMessage (text)
 *   XiaoyouMessage.role="assistant" + toolCalls → AssistantMessage (with tool calls)
 *   XiaoyouMessage.role="assistant"             → AssistantMessage (text only)
 *   XiaoyouMessage.role="tool"               → ToolResultMessage
 *   XiaoyouMessage.role="system"             → 跳过(注入到 systemPrompt)
 */

import { MINIMAX_MODEL } from "@/lib/llm-model";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type {
	AssistantMessage,
	ImageContent,
	Message,
	TextContent,
	ToolCall,
	ToolResultMessage,
	Usage,
} from "@earendil-works/pi-ai";

// 复用 xiaoyou/agent.ts 的 XiaoyouMessage 类型
// (避免循环 import,这里用 inline interface)
export interface XiaoyouMessageLike {
	id: string;
	role: "user" | "assistant" | "system" | "tool";
	content: string | any[] | null;
	createdAt: number;
	imageUrl?: string;
	toolCalls?: Array<{ id?: string; name: string; args: any; result?: any }>;
	toolName?: string;
	toolCallId?: string;
}

const EMPTY_USAGE: Usage = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/**
 * 转换单条 XiaoyouMessage → AgentMessage。
 * role="system" 时返 null(应注入到 systemPrompt,不进 messages 列表)。
 */
export function xiaoyouToAgentMessage(msg: XiaoyouMessageLike): AgentMessage | null {
	if (msg.role === "system") {
		return null;
	}

	if (msg.role === "user") {
		// 多模态: content 是数组(含 text + image),或者单独 imageUrl 字段
		if (Array.isArray(msg.content)) {
			const content: Array<TextContent | ImageContent> = msg.content.map((c: any) => {
				if (c.type === "text") return { type: "text", text: c.text };
				if (c.type === "image_url") {
					return { type: "image", data: c.image_url?.url || "", mimeType: "image/jpeg" };
				}
				return { type: "text", text: String(c) };
			});
			return {
				role: "user",
				content,
				timestamp: msg.createdAt,
			} as Message;
		}

		// 单图:content 是文本 + imageUrl
		if (msg.imageUrl) {
			const content: Array<TextContent | ImageContent> = [
				{ type: "text", text: typeof msg.content === "string" ? msg.content : "请描述这张图片" },
				{ type: "image", data: msg.imageUrl, mimeType: "image/jpeg" },
			];
			return {
				role: "user",
				content,
				timestamp: msg.createdAt,
			} as Message;
		}

		// 纯文本
		return {
			role: "user",
			content: typeof msg.content === "string" ? msg.content : "",
			timestamp: msg.createdAt,
		} as Message;
	}

	if (msg.role === "assistant") {
		const content: Array<TextContent | ToolCall> = [];

		// 文本
		if (typeof msg.content === "string" && msg.content) {
			content.push({ type: "text", text: msg.content });
		}

		// tool calls
		if (msg.toolCalls && msg.toolCalls.length > 0) {
			for (const tc of msg.toolCalls) {
				content.push({
					type: "toolCall",
					id: tc.id || `tc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
					name: tc.name,
					arguments: tc.args || {},
				} as ToolCall);
			}
		}

		return {
			role: "assistant",
			content,
			api: "openai-completions",
			provider: "minimax",
			model: MINIMAX_MODEL,
			usage: EMPTY_USAGE,
			stopReason: "toolUse",
			timestamp: msg.createdAt,
		} as AssistantMessage;
	}

	if (msg.role === "tool") {
		const content: Array<TextContent | ImageContent> = [];
		if (typeof msg.content === "string") {
			content.push({ type: "text", text: msg.content });
		} else if (Array.isArray(msg.content)) {
			for (const c of msg.content) {
				if (c.type === "text") content.push({ type: "text", text: c.text });
			}
		} else if (msg.content) {
			content.push({ type: "text", text: JSON.stringify(msg.content) });
		}

		return {
			role: "toolResult",
			toolCallId: msg.toolCallId || "",
			toolName: msg.toolName || "",
			content,
			details: {},
			timestamp: msg.createdAt,
			isError: false,
		} as ToolResultMessage;
	}

	return null;
}

/**
 * ChatTurn[] → AgentMessage[] (M2-3 多轮上下文管理用)
 * ChatTurn 比 XiaoyouMessageLike 多了 toolCalls + keyEvents 字段
 */
export function chatTurnsToAgentMessages(
	turns: Array<{
		role: "user" | "assistant" | "tool" | "system";
		content: string;
		toolCalls?: Array<{ name: string; args: unknown; result?: unknown }>;
	}>,
): AgentMessage[] {
	const out: AgentMessage[] = [];
	for (const t of turns) {
		if (t.role === "system") continue;
		if (t.role === "tool") {
			out.push({
				role: "tool",
				content: t.content,
				toolCallId: (t.toolCalls?.[0] as any)?.toolCallId ?? "tool",
			} as unknown as AgentMessage);
			continue;
		}
		out.push({
			role: t.role,
			content: t.content,
		} as unknown as AgentMessage);
	}
	return out;
}

/**
 * 批量转换,自动过滤 system 消息。
 */
export function xiaoyouMessagesToAgent(messages: XiaoyouMessageLike[]): AgentMessage[] {
	const out: AgentMessage[] = [];
	for (const m of messages) {
		const converted = xiaoyouToAgentMessage(m);
		if (converted !== null) {
			out.push(converted);
		}
	}
	return out;
}
