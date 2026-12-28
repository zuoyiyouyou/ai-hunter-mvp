// AI Hunter · 小有 (Xiaoyou) pi-agent-core AgentTool 28 个 tool 定义 (TypeBox schema 版本)
// D-12 阶段 3 续: agent-tools.ts 1331 行 拆 2 文件 - 1/2 (28 tool TypeBox defs + ALL_AGENT_TOOLS)
//
// 跟 src/lib/xiaoyou/tools.ts 的 OpenAI function calling 工具定义等价,
// 但用 TypeBox schema 格式,匹配 pi-agent-core AgentTool 接口。
// 复用 xiaoyou/tools.ts 的 executeTool() handler(已含鉴权 + 业务逻辑),
// 这里只改 schema 格式 + 包一层 TypeBox AgentTool。
//
// 28 tool 分布 (比 tools.ts 多 2 个 LLM 监控 tool, admin only):
//   - 4 基础: get_stage_advice / list_calendar_events / generate_followup_plan / add_communication
//   - 7 飞书: xiaoyou_feishu_approval_{list,action} / contact_resolve / task_{create,update,list,complete}
//   - 2 LLM 监控 (M2-4 Smart Failover, admin only): xiaoyou_llm_{status,test}
//   - 5 journal: xiaoyou_journal_{create,list,get,update,delete}
//   - 7 knowledge: xiaoyou_knowledge_{create,update,delete,list,get,search,history}
//   - 3 session: xiaoyou_session_{create,list,archive}
//
// 文件拆分 (D-12 阶段 3 续, 2026-08-19):
//   - agent-tools-defs.ts (本文件, ~1290 行): 28 tool TypeBox schema + ALL_AGENT_TOOLS 数组
//   - agent-tools.ts (主入口, ~120 行): re-export 全部 + toolResultToAgent + setToolContext
//
// 1 个外部 import 路径完全不变 (向后兼容):
//   - src/app/api/xiaoyou/chat/route.ts: import ALL_AGENT_TOOLS from '@/lib/xiaoyou/agent-tools'
//   - src/lib/xiaoyou/agent.ts: import ALL_AGENT_TOOLS + setToolContext from './agent-tools'

import { MINIMAX_MODEL } from "@/lib/llm-model";
import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
// v0.8.21+ M1.4: 走 executeToolSafe (统一鉴权 + 错误处理), 不再直接调 executeTool
// 原 executeTool 仍在 tools.ts, 内部用
import { executeToolSafe, type ToolContext, type SafeToolResult } from "./tool-wrapper.ts";
import { getToolContext } from "./tool-context-store.ts";

/** 把 xiaoyou/tool-wrapper.ts 的 SafeToolResult 转成 pi-agent-core AgentToolResult
 * v0.8.21+ M1.4: 错误信息携带 code + error 标准码, 方便 LLM 看到后决策 */
function toolResultToAgent(result: SafeToolResult): {
	content: Array<{ type: "text"; text: string }>;
	details: any;
	terminate?: boolean;
} {
	if (result.ok) {
		return {
			content: [{ type: "text", text: JSON.stringify(result.data) }],
			details: result,
		};
	}
	// 错误情况: 给 LLM 看简洁中文, details 留结构化信息
	const errPayload = {
		error: result.error,
		code: result.code,
		message: result.message,
		retryable: result.retryable,
	};
	return {
		content: [{ type: "text", text: JSON.stringify(errPayload) }],
		details: result,
		// 不 terminate,让 LLM 看到错误后决定怎么继续
	};
}

const getStageAdviceTool: AgentTool = {
	name: "get_stage_advice",
	label: "stage 推进建议",
	description: [
		"获取小有 对某候选人在某项目下当前 stage 的推进建议。",
		"适用场景: HR/顾问问「这个候选人该不该推 interview?」「下一步 stage 是什么?」",
		"返回: nextStage (interview/offered/null) + reason (≤30 字中文) + confidence (0-1) + alert (风险预警)。",
		"硬规则: 只在 sourced/interview 阶段建议相邻下一步; < 2 条沟通时强制 confidence=0。",
		"注意: 必须先知道 projectCandidateId, 可从候选人详情页的关联项目拿到, 不在系统里盲猜。",
	].join("\n"),
	parameters: Type.Object({
		projectCandidateId: Type.String({ description: "ProjectCandidate 记录的 ID (例: 'pc-c1' 或 cuid), 不是 candidateId 也不是 projectId" }),
	}),
	execute: async (toolCallId, params, signal) => {
		// TypeBox params 在 execute 签名是 typed 的,这里 cast 一下
		const p = params as { projectCandidateId: string };
		const ctx: ToolContext = getToolContext();
		// v0.8.21+ M1.4: 走 executeToolSafe (TypeBox 校验 + 角色 + workspace)
		const result = await executeToolSafe("get_stage_advice", p, ctx);
		return toolResultToAgent(result);
	},
};

/**
 * 2. list_calendar_events - 飞书日历查询
 * 输入: { start, end, query?, pageSize? }
 */
const listCalendarEventsTool: AgentTool = {
	name: "list_calendar_events",
	label: "飞书日历查询",
	description: [
		"查询飞书日历事件 (飞书 App 视角)。",
		"适用场景: HR/顾问问「我今天/这周有什么会议?」「下次面试什么时候?」",
		"返回: events 列表 (含 summary/startTime/endTime/location/attendees) + total 数。",
		"前置: 飞书 App 必须已加 4 个 calendar scope 并完成授权, 否则返友好错误。",
	].join("\n"),
	parameters: Type.Object({
		start: Type.String({ description: "查询起始时间 ISO 8601 (例: '2026-07-28T00:00:00+08:00')" }),
		end: Type.String({ description: "查询结束时间 ISO 8601 (例: '2026-07-28T23:59:59+08:00')" }),
		query: Type.Optional(Type.String({ description: "可选, 搜索关键词 (例: '面试' / '王晓明')" })),
		pageSize: Type.Optional(Type.Number({ description: "可选, 返回事件数上限, 默认 20, 最大 100" })),
	}),
	execute: async (toolCallId, params, signal) => {
		const p = params as { start: string; end: string; query?: string; pageSize?: number };
		const ctx: ToolContext = getToolContext();
		// v0.8.21+ M1.4: 走 executeToolSafe
		const result = await executeToolSafe("list_calendar_events", p, ctx);
		return toolResultToAgent(result);
	},
};

/**
 * 3. generate_followup_plan - 入职回访计划
 * 输入: { candidateId, projectId, contractMonths?, hireDate? }
 */
const generateFollowupPlanTool: AgentTool = {
	name: "generate_followup_plan",
	label: "入职回访计划",
	description: [
		"为已入职 (hired/onJob) 候选人生成保证期回访计划 (默认 3 个月, 可改 6/12)。",
		"适用场景: HR/顾问问「给 hired 候选人做 3 月回访计划」「这个入职的人要怎么跟进?」",
		"返回: followupPlan (每月关注点/话术/风险) + overallAssessment + keyRiskSignals + confidence。",
		"前提: 候选人必须已 hire (在 hired/onJob 状态), 否则 LLM 输入数据不合理, 仍会跑但效果差。",
		"注意: 必须知道 projectId (候选人入职哪个项目), 从候选人详情页关联项目拿。",
	].join("\n"),
	parameters: Type.Object({
		candidateId: Type.String({ description: "候选人 ID (例: 'c-1')" }),
		projectId: Type.String({ description: "项目 ID (例: 'proj-demo-001')" }),
		contractMonths: Type.Optional(Type.Number({ description: "可选, 保证期月数, 默认 3, 可选 1-12" })),
		hireDate: Type.Optional(Type.String({ description: "可选, 入职日期 ISO 8601, 默认今天" })),
	}),
	execute: async (toolCallId, params, signal) => {
		const p = params as { candidateId: string; projectId: string; contractMonths?: number; hireDate?: string };
		const ctx: ToolContext = getToolContext();
		// v0.8.21+ M1.4: 走 executeToolSafe
		const result = await executeToolSafe("generate_followup_plan", p, ctx);
		return toolResultToAgent(result);
	},
};

/**
 * 4. add_communication - 加沟通记录
 * 输入: { candidateId, content, subject?, type?, direction? }
 */
const addCommunicationTool: AgentTool = {
	name: "add_communication",
	label: "加沟通记录",
	description: [
		"给候选人加一条沟通记录 (写到 Communication 表)。",
		"适用场景: HR/顾问说「帮我在 c-1 加一条沟通记录, 说今天聊了 30 分钟, 候选人对薪酬感兴趣」。",
		"返回: 新创建的沟通记录 ID + 元数据。",
		"鉴权: 候选人 owner / owner 的上级 / admin 才能写。",
		"type 默认 ai_note (小有 写), 跟人写的 call/wechat/message 区分。",
	].join("\n"),
	parameters: Type.Object({
		candidateId: Type.String({ description: "候选人 ID (例: 'c-1')" }),
		content: Type.String({ description: "沟通内容, 必填, ≤ 4000 字 (例: '跟候选人就字节架构师 P7 机会聊了 30 分钟, 候选人对薪酬 60-80W 范围感兴趣, 下周一再聊')" }),
		subject: Type.Optional(Type.String({ description: "可选, 沟通主题 (例: '薪酬沟通'), ≤ 200 字" })),
		type: Type.Optional(
			Type.Union(
				[
					Type.Literal("ai_note"),
					Type.Literal("call"),
					Type.Literal("wechat"),
					Type.Literal("message"),
					Type.Literal("email"),
					Type.Literal("meeting"),
					Type.Literal("note"),
				],
				{ description: "可选, 沟通类型, 默认 ai_note (小有 写)" },
			),
		),
		direction: Type.Optional(
			Type.Union([Type.Literal("outbound"), Type.Literal("inbound")], {
				description: "可选, 方向, 默认 outbound (顾问→候选人)",
			}),
		),
	}),
	execute: async (toolCallId, params, signal) => {
		const p = params as {
			candidateId: string;
			content: string;
			subject?: string;
			type?: string;
			direction?: string;
		};
		const ctx: ToolContext = getToolContext();
		// v0.8.21+ M1.4: 走 executeToolSafe
		const result = await executeToolSafe("add_communication", p, ctx);
		return toolResultToAgent(result);
	},
};

// ============================================================
// v0.8.22+ M2-7 飞书扩展 (7 tool)
// 命名约定: xiaoyou_feishu_* (维护者 M2-7 派活链定)
// 复用: executeToolSafe -> executeTool -> src/lib/feishu-{approval,contact,task}.ts
// ============================================================

/**
 * 1. xiaoyou_feishu_approval_list - 查待我审批的
 * 输入: { userId?, approvalCode?, status?, page?, pageSize? }
 */
const xiaoyouFeishuApprovalListTool: AgentTool = {
	name: "xiaoyou_feishu_approval_list",
	label: "飞书待审批查询",
	description: [
		"查询飞书审批待办(默认查 PENDING, 也可查 APPROVED/REJECTED 等)。",
		"适用场景: HR/顾问问「我有什么待审批?」「最近批过的有哪些?」。",
		"返回: items 列表 (含 instanceId/title/submitter/timeline) + total + hasMore。",
		"鉴权: 走 tenant_access_token, 需要飞书 App 有 approval 权限。",
		"凭证缺失时返 no_config, 不会抛错。",
	].join("\n"),
	parameters: Type.Object({
		userId: Type.Optional(Type.String({ description: "可选, 飞书 open_id (默认维护者)" })),
		approvalCode: Type.Optional(Type.String({ description: "可选, 审批定义 code" })),
		status: Type.Optional(
			Type.Union(
				[
					Type.Literal("PENDING"),
					Type.Literal("APPROVED"),
					Type.Literal("REJECTED"),
					Type.Literal("CANCELED"),
					Type.Literal("TRANSFERRED"),
				],
				{ description: "可选, 默认 PENDING" }
			)
		),
		page: Type.Optional(Type.Number({ description: "可选, 页码 (1-based), 默认 1" })),
		pageSize: Type.Optional(Type.Number({ description: "可选, 页大小 1-200, 默认 20" })),
	}),
	execute: async (toolCallId, params, signal) => {
		const p = params as { userId?: string; approvalCode?: string; status?: any; page?: number; pageSize?: number };
		const ctx: ToolContext = getToolContext();
		const result = await executeToolSafe("xiaoyou_feishu_approval_list", p, ctx);
		return toolResultToAgent(result);
	},
};

/**
 * 2. xiaoyou_feishu_approval_action - 批准/拒绝
 * 输入: { instanceId, action: "approve"|"reject", comment? }
 */
const xiaoyouFeishuApprovalActionTool: AgentTool = {
	name: "xiaoyou_feishu_approval_action",
	label: "飞书审批操作",
	description: [
		"对飞书审批实例执行批准或拒绝。",
		"适用场景: HR/顾问说「帮我批一下这个审批」「拒掉这个, 原因 XXX」。",
		"返回: { instanceId, status: APPROVED|REJECTED }。",
		"拒绝时 comment 必填 (飞书要求非空)。",
		"鉴权: 走 tenant_access_token, 无权时返 no_permission。",
	].join("\n"),
	parameters: Type.Object({
		instanceId: Type.String({ description: "审批实例 ID (从 list 拿)" }),
		action: Type.Union([Type.Literal("approve"), Type.Literal("reject")], {
			description: "approve = 批准, reject = 拒绝",
		}),
		comment: Type.Optional(Type.String({ description: "可选, 审批意见 (reject 必填)" })),
		taskId: Type.Optional(Type.String({ description: "可选, 多级审批时必填" })),
		node: Type.Optional(Type.String({ description: "可选, 节点 (单级一般 '1')" })),
	}),
	execute: async (toolCallId, params, signal) => {
		const p = params as { instanceId: string; action: "approve" | "reject"; comment?: string; taskId?: string; node?: string };
		const ctx: ToolContext = getToolContext();
		const result = await executeToolSafe("xiaoyou_feishu_approval_action", p, ctx);
		return toolResultToAgent(result);
	},
};

/**
 * 3. xiaoyou_feishu_contact_resolve - 联系人解析
 * 输入: { queries: [{type: "open_id"|"email"|"name", value: string, departmentId?}] }
 */
const xiaoyouFeishuContactResolveTool: AgentTool = {
	name: "xiaoyou_feishu_contact_resolve",
	label: "飞书联系人解析",
	description: [
		"按 open_id / email / name 解析飞书用户 (支持批量, 最多 50 个)。",
		"适用场景: HR/顾问说「帮我查某候选人的 open_id」「把这 3 个邮箱转成 open_id」。",
		"返回: users 数组 (与 queries 顺序对应, 失败的项 errors[i] 含原因) + cacheHits。",
		"name 查走 search API, 失败时 fallback 列部门匹配。",
		"缓存: 10min TTL LRU, 重复查询零开销。",
	].join("\n"),
	parameters: Type.Object({
		queries: Type.Array(
			Type.Object({
				type: Type.Union([Type.Literal("open_id"), Type.Literal("email"), Type.Literal("name")]),
				value: Type.String({ description: "查询值" }),
				departmentId: Type.Optional(Type.String({ description: "可选, name 查询时指定部门" })),
			}),
			{ minLength: 1, maxLength: 50, description: "查询数组, 1-50 个" }
		),
	}),
	execute: async (toolCallId, params, signal) => {
		const p = params as {
			queries: Array<{ type: "open_id" | "email" | "name"; value: string; departmentId?: string }>;
		};
		const ctx: ToolContext = getToolContext();
		const result = await executeToolSafe("xiaoyou_feishu_contact_resolve", p, ctx);
		return toolResultToAgent(result);
	},
};

/**
 * 4. xiaoyou_feishu_task_create - 创建任务
 * 输入: { taskListId, title, description?, priority?, due?, followers?, collaborators? }
 */
const xiaoyouFeishuTaskCreateTool: AgentTool = {
	name: "xiaoyou_feishu_task_create",
	label: "飞书任务创建",
	description: [
		"在指定任务列表下创建飞书任务。",
		"适用场景: HR/顾问说「给某候选人建个任务, 跟进 c-1 候选人, 明天截止」。",
		"返回: 新建任务的 taskId + 元数据。",
		"前置: 飞书 App 需有 task 权限, 凭证缺失时返 no_config。",
	].join("\n"),
	parameters: Type.Object({
		taskListId: Type.String({ description: "任务列表 ID (飞书 task_list_id)" }),
		title: Type.String({ description: "任务标题, 必填" }),
		description: Type.Optional(Type.String({ description: "可选, 任务描述 (markdown)" })),
		priority: Type.Optional(
			Type.Union([Type.Literal(0), Type.Literal(1), Type.Literal(2), Type.Literal(3)], {
				description: "可选, 0=低 1=中 2=高 3=紧急",
			})
		),
		due: Type.Optional(Type.String({ description: "可选, 截止时间 ISO 8601" })),
		followers: Type.Optional(
			Type.Array(Type.String(), { description: "可选, 负责人 open_id 列表 (默认创建者)" })
		),
		collaborators: Type.Optional(
			Type.Array(Type.String(), { description: "可选, 协作人 open_id 列表" })
		),
	}),
	execute: async (toolCallId, params, signal) => {
		const p = params as {
			taskListId: string;
			title: string;
			description?: string;
			priority?: 0 | 1 | 2 | 3;
			due?: string;
			followers?: string[];
			collaborators?: string[];
		};
		const ctx: ToolContext = getToolContext();
		const result = await executeToolSafe("xiaoyou_feishu_task_create", p, ctx);
		return toolResultToAgent(result);
	},
};

/**
 * 5. xiaoyou_feishu_task_update - 更新任务
 * 输入: { taskId, title?, description?, priority?, due?, followers?, collaborators? }
 */
const xiaoyouFeishuTaskUpdateTool: AgentTool = {
	name: "xiaoyou_feishu_task_update",
	label: "飞书任务更新",
	description: [
		"更新飞书任务的部分字段 (只传要改的)。",
		"适用场景: HR/顾问说「把 c-1 跟进任务的截止日期改到下周五」「给这任务加个协作人」。",
		"返回: 更新后的任务完整信息。",
		"至少传一个可改字段, 否则返 invalid_args。",
	].join("\n"),
	parameters: Type.Object({
		taskId: Type.String({ description: "任务 ID" }),
		title: Type.Optional(Type.String({ description: "可选, 新标题" })),
		description: Type.Optional(Type.String({ description: "可选, 新描述" })),
		priority: Type.Optional(
			Type.Union([Type.Literal(0), Type.Literal(1), Type.Literal(2), Type.Literal(3)])
		),
		due: Type.Optional(Type.String({ description: "可选, 新截止时间 ISO 8601" })),
		followers: Type.Optional(Type.Array(Type.String())),
		collaborators: Type.Optional(Type.Array(Type.String())),
	}),
	execute: async (toolCallId, params, signal) => {
		const p = params as {
			taskId: string;
			title?: string;
			description?: string;
			priority?: 0 | 1 | 2 | 3;
			due?: string;
			followers?: string[];
			collaborators?: string[];
		};
		const ctx: ToolContext = getToolContext();
		const result = await executeToolSafe("xiaoyou_feishu_task_update", p, ctx);
		return toolResultToAgent(result);
	},
};

/**
 * 6. xiaoyou_feishu_task_list - 列表任务
 * 输入: { taskListId, status?, page?, pageSize? }
 */
const xiaoyouFeishuTaskListTool: AgentTool = {
	name: "xiaoyou_feishu_task_list",
	label: "飞书任务列表",
	description: [
		"查询飞书任务列表下的任务 (默认 todo 状态)。",
		"适用场景: HR/顾问问「我今天有什么 todo?」「这列表里做完的有哪些?」。",
		"返回: items 列表 + total + hasMore。",
	].join("\n"),
	parameters: Type.Object({
		taskListId: Type.String({ description: "任务列表 ID" }),
		status: Type.Optional(
			Type.Union([Type.Literal("todo"), Type.Literal("done"), Type.Literal("archived")], {
				description: "可选, 默认 todo",
			})
		),
		page: Type.Optional(Type.Number({ description: "可选, 默认 1" })),
		pageSize: Type.Optional(Type.Number({ description: "可选, 1-100, 默认 20" })),
	}),
	execute: async (toolCallId, params, signal) => {
		const p = params as { taskListId: string; status?: "todo" | "done" | "archived"; page?: number; pageSize?: number };
		const ctx: ToolContext = getToolContext();
		const result = await executeToolSafe("xiaoyou_feishu_task_list", p, ctx);
		return toolResultToAgent(result);
	},
};

/**
 * 7. xiaoyou_feishu_task_complete - 完成任务
 * 输入: { taskId }
 */
const xiaoyouFeishuTaskCompleteTool: AgentTool = {
	name: "xiaoyou_feishu_task_complete",
	label: "飞书任务完成",
	description: [
		"把飞书任务标记为完成。",
		"适用场景: HR/顾问说「这个任务做完了, 标记一下」。",
		"返回: 更新后的任务 (status=done)。",
	].join("\n"),
	parameters: Type.Object({
		taskId: Type.String({ description: "任务 ID" }),
	}),
	execute: async (toolCallId, params, signal) => {
		const p = params as { taskId: string };
		const ctx: ToolContext = getToolContext();
		const result = await executeToolSafe("xiaoyou_feishu_task_complete", p, ctx);
		return toolResultToAgent(result);
	},
};

// ============================================================
// M2-5 / v0.8.40+ P1-3 小有随手记 (Journal) - 5 tool
// 命名约定: xiaoyou_journal_*
// 复用: executeToolSafe -> executeTool -> src/lib/xiaoyou/journal.ts
// 鉴权:
//   - create/read: advisor/leader/boss/admin (业务 4 角色)
//   - update/delete: 业务 4 角色, 但只能改/删自己创建的 (admin 例外)
//   - finance: 全部 0 权限
// 软删: deleteNote 不真删, 加 deletedAt
// web-search 集成: searchWeb=true → 自动搜补充信息 (失败降级)
// ============================================================

/**
 * 1. xiaoyou_journal_create - 创建一条笔记
 * 输入: { title, content, category, candidateId?, projectId?, tags?, pinned?, searchWeb?, webSearchQuery? }
 */
const xiaoyouJournalCreateTool: AgentTool = {
	name: "xiaoyou_journal_create",
	label: "创建随手记",
	description: [
		"创建一条小有随手记 (快速记录工具)。",
		"适用场景: 聊候选人时记下「这个候选人之前在 XX 公司待过」/ 搜索阶段记下「这个 channel 来源质量不错」/ 面试前 brief / 跟进时记「上次答应这周给答复」",
		"返回: 新建笔记的 id + 元数据 (含 webSearch metadata, 如果开了 searchWeb)。",
		"鉴权: advisor/leader/boss/admin 都能创建; candidateId/projectId 必须存在且同 workspace。",
		"重要: title 必填 ≤200 字, content 必填 ≤20000 字, category 必填 (6 选 1)。",
		"web-search 集成: 传 searchWeb=true 会自动搜补充信息 (走 ai-hunter web_search, 失败降级); 给 candidateId 时自动用「候选人 + 公司」拼 query。",
	].join("\n"),
	parameters: Type.Object({
		title: Type.String({ description: "笔记标题, 必填, ≤ 200 字 (例: '王晓明 - 字节 P7 经历')" }),
		content: Type.String({ description: "笔记正文, 必填, ≤ 20000 字, markdown 格式" }),
		category: Type.Union(
			[
				Type.Literal("candidate"),
				Type.Literal("project"),
				Type.Literal("market"),
				Type.Literal("interview"),
				Type.Literal("followup"),
				Type.Literal("general"),
			],
			{ description: "笔记分类, 必填, 6 选 1" },
		),
		candidateId: Type.Optional(Type.String({ description: "可选, 关联候选人 ID (例: 'c-1')。会校验候选人存在且同 workspace" })),
		projectId: Type.Optional(Type.String({ description: "可选, 关联项目 ID (例: 'proj-demo-001')。会校验项目存在且同 workspace" })),
		tags: Type.Optional(Type.Array(Type.String(), { description: "可选, 标签列表 (例: ['BAT', 'P7', '稳定性强'])" })),
		pinned: Type.Optional(Type.Boolean({ description: "可选, 是否置顶, 默认 false" })),
		searchWeb: Type.Optional(Type.Boolean({ description: "可选, 是否走 web-search 搜补充信息 (走 ai-hunter web_search, 失败降级), 默认 false" })),
		webSearchQuery: Type.Optional(Type.String({ description: "可选, 自定义 web-search query。不传时, 如有 candidateId 则自动用「候选人姓名 + 当前公司」拼" })),
	}),
	execute: async (toolCallId, params, signal) => {
		const p = params as {
			title: string;
			content: string;
			category: string;
			candidateId?: string;
			projectId?: string;
			tags?: string[];
			pinned?: boolean;
			searchWeb?: boolean;
			webSearchQuery?: string;
		};
		const ctx: ToolContext = getToolContext();
		const result = await executeToolSafe("xiaoyou_journal_create", p, ctx);
		return toolResultToAgent(result);
	},
};

/**
 * 2. xiaoyou_journal_list - 列表笔记
 * 输入: { category?, candidateId?, projectId?, pinned?, includeDeleted?, limit?, offset? }
 */
const xiaoyouJournalListTool: AgentTool = {
	name: "xiaoyou_journal_list",
	label: "列随手记",
	description: [
		"列出小有随手记 (默认只返当前用户自己创建的, admin 看全 workspace)。",
		"适用场景: 顾问问「我的 candidate 分类笔记有哪些?」「我置顶的笔记」",
		"返回: total + notes 列表 (含 id/title/category/content 摘要/candidateId/projectId/tags/pinned/时间)。",
		"过滤: category / candidateId / projectId / pinned; 默认排除软删 (includeDeleted=true 包含)。",
		"分页: limit (默认 50, 最大 200) + offset (默认 0)。",
		"鉴权: advisor/leader/boss/admin 都能 list。",
	].join("\n"),
	parameters: Type.Object({
		category: Type.Optional(
			Type.Union(
				[
					Type.Literal("candidate"),
					Type.Literal("project"),
					Type.Literal("market"),
					Type.Literal("interview"),
					Type.Literal("followup"),
					Type.Literal("general"),
				],
				{ description: "可选, 按分类过滤 (6 选 1)" },
			),
		),
		candidateId: Type.Optional(Type.String({ description: "可选, 按候选人 ID 过滤" })),
		projectId: Type.Optional(Type.String({ description: "可选, 按项目 ID 过滤" })),
		pinned: Type.Optional(Type.Boolean({ description: "可选, 只看置顶 (true) 或只看非置顶 (false)" })),
		includeDeleted: Type.Optional(Type.Boolean({ description: "可选, 是否包含软删的笔记, 默认 false" })),
		limit: Type.Optional(Type.Number({ description: "可选, 返回数上限, 默认 50, 最大 200" })),
		offset: Type.Optional(Type.Number({ description: "可选, 跳过前 N 条, 默认 0" })),
	}),
	execute: async (toolCallId, params, signal) => {
		const p = params as {
			category?: string;
			candidateId?: string;
			projectId?: string;
			pinned?: boolean;
			includeDeleted?: boolean;
			limit?: number;
			offset?: number;
		};
		const ctx: ToolContext = getToolContext();
		const result = await executeToolSafe("xiaoyou_journal_list", p, ctx);
		return toolResultToAgent(result);
	},
};

/**
 * 3. xiaoyou_journal_get - 取单条笔记详情
 * 输入: { id, includeDeleted? }
 */
const xiaoyouJournalGetTool: AgentTool = {
	name: "xiaoyou_journal_get",
	label: "查随手记",
	description: [
		"取单条小有随手记的完整内容。",
		"适用场景: 顾问要查看某条笔记的完整 markdown / webSearch metadata。",
		"返回: 完整 note (含 content 全文 / tags / metadata / lastEditorId / 时间)。",
		"鉴权: 同 workspace 的人能看; 软删默认看不到 (includeDeleted=true 例外)。",
	].join("\n"),
	parameters: Type.Object({
		id: Type.String({ description: "笔记 ID, 必填" }),
		includeDeleted: Type.Optional(Type.Boolean({ description: "可选, 是否包含软删的笔记, 默认 false" })),
	}),
	execute: async (toolCallId, params, signal) => {
		const p = params as { id: string; includeDeleted?: boolean };
		const ctx: ToolContext = getToolContext();
		const result = await executeToolSafe("xiaoyou_journal_get", p, ctx);
		return toolResultToAgent(result);
	},
};

/**
 * 4. xiaoyou_journal_update - 更新笔记
 * 输入: { id, patch: { title?, content?, category?, tags?, pinned?, candidateId?, projectId? } }
 */
const xiaoyouJournalUpdateTool: AgentTool = {
	name: "xiaoyou_journal_update",
	label: "改随手记",
	description: [
		"更新小有随手记。",
		"适用场景: 顾问说「把那条笔记标题改成 XXX」「pinned=true 置顶」「加 tag」。",
		"返回: 更新后的 note。",
		"鉴权: 只能改自己创建的笔记; admin 例外, 可改任意。已软删的不能 update。",
		"patch: 部分更新, 传什么改什么 (title/content/category/tags/pinned/candidateId/projectId)。",
	].join("\n"),
	parameters: Type.Object({
		id: Type.String({ description: "笔记 ID, 必填" }),
		patch: Type.Object(
			{
				title: Type.Optional(Type.String({ description: "可选, 新标题 ≤200 字" })),
				content: Type.Optional(Type.String({ description: "可选, 新正文 ≤20000 字" })),
				category: Type.Optional(
					Type.Union(
						[
							Type.Literal("candidate"),
							Type.Literal("project"),
							Type.Literal("market"),
							Type.Literal("interview"),
							Type.Literal("followup"),
							Type.Literal("general"),
						],
						{ description: "可选, 新分类 (6 选 1)" },
					),
				),
				tags: Type.Optional(Type.Array(Type.String(), { description: "可选, 新标签列表 (传 [] 清空)" })),
				pinned: Type.Optional(Type.Boolean({ description: "可选, 是否置顶" })),
				candidateId: Type.Optional(Type.Union([Type.String(), Type.Null()], { description: "可选, 关联候选人 (传 null 解绑)" })),
				projectId: Type.Optional(Type.Union([Type.String(), Type.Null()], { description: "可选, 关联项目 (传 null 解绑)" })),
			},
			{ description: "部分更新, 传什么改什么" },
		),
	}),
	execute: async (toolCallId, params, signal) => {
		const p = params as { id: string; patch: any };
		const ctx: ToolContext = getToolContext();
		const result = await executeToolSafe("xiaoyou_journal_update", p, ctx);
		return toolResultToAgent(result);
	},
};

/**
 * 5. xiaoyou_journal_delete - 软删笔记
 * 输入: { id }
 */
const xiaoyouJournalDeleteTool: AgentTool = {
	name: "xiaoyou_journal_delete",
	label: "删随手记",
	description: [
		"软删小有随手记 (不真删, 加 deletedAt 字段)。",
		"适用场景: 顾问说「删掉那条笔记」「那条过时的清掉」。",
		"返回: { id, deleted, deletedAt, deletedBy }。",
		"鉴权: 只能删自己创建的; admin 例外, 可删任意。",
		"幂等: 二次软删不报错, 直接返已删状态。",
	].join("\n"),
	parameters: Type.Object({
		id: Type.String({ description: "笔记 ID, 必填" }),
	}),
	execute: async (toolCallId, params, signal) => {
		const p = params as { id: string };
		const ctx: ToolContext = getToolContext();
		const result = await executeToolSafe("xiaoyou_journal_delete", p, ctx);
		return toolResultToAgent(result);
	},
};

/**
 * M2-3 / v0.8.43+: 多轮上下文管理 (Xiaoyou Session)
 * 三个 tool: xiaoyou_session_create / xiaoyou_session_list / xiaoyou_session_archive
 * 鉴权: 走 tool-wrapper TOOL_ROLE_MATRIX (advisor/leader/boss/admin, finance 拒)
 * 复用: executeToolSafe -> executeTool -> src/lib/xiaoyou/session.ts
 * 数据: 写 XiaoyouSession + XiaoyouSessionEvent 表 (走 prisma)
 */

/**
 * 1. xiaoyou_session_create - 创建/复用会话
 * 输入: { sessionId?, title?, candidateId?, projectId?, reuse? }
 */
const xiaoyouSessionCreateTool: AgentTool = {
	name: "xiaoyou_session_create",
	label: "建会话",
	description: [
		"创建 (或复用) 一条小有多轮对话会话。",
		"适用场景: HR/顾问说「开始一段新对话, 关于 c-1 候选人」「复用那个 session 继续聊」。",
		"返回: { id, title, turns, tokenCount, reused, candidateId, projectId, createdAt, updatedAt }。",
		"鉴权: advisor/leader/boss/admin 都能创建; finance 拒。",
		"复用: 传相同 sessionId + reuse=true → 复用现有; reuse=false (默认) → 报 session_already_exists。",
		"不传 sessionId: 自动生成 sess-XXXX 风格 ID。",
		"可选关联: candidateId / projectId (M2-3 增强检索用)。",
	].join("\n"),
	parameters: Type.Object({
		sessionId: Type.Optional(Type.String({ description: "可选, 自定义 session ID (例: 'sess-2026-08-01-c1')" })),
		title: Type.Optional(Type.String({ description: "可选, 会话标题 (≤200 字)" })),
		candidateId: Type.Optional(Type.String({ description: "可选, 关联候选人 ID (例: 'c-1')" })),
		projectId: Type.Optional(Type.String({ description: "可选, 关联项目 ID (例: 'proj-demo-001')" })),
		reuse: Type.Optional(Type.Boolean({ description: "可选, sessionId 已存在时是否复用 (默认 false)" })),
	}),
	execute: async (toolCallId, params, signal) => {
		const p = params as {
			sessionId?: string;
			title?: string;
			candidateId?: string;
			projectId?: string;
			reuse?: boolean;
		};
		const ctx: ToolContext = getToolContext();
		const result = await executeToolSafe("xiaoyou_session_create", p, ctx);
		return toolResultToAgent(result);
	},
};

/**
 * 2. xiaoyou_session_list - 列表会话
 * 输入: { archived?, candidateId?, projectId?, limit? }
 */
const xiaoyouSessionListTool: AgentTool = {
	name: "xiaoyou_session_list",
	label: "列会话",
	description: [
		"列出当前用户的会话 (默认只列自己创建的、未归档的; admin 看全 workspace)。",
		"适用场景: 顾问问「我有哪些会话」「跟 c-1 候选人聊过的所有会话」",
		"返回: { total, sessions: [{id, title, tokenCount, turnCount, candidateId, projectId, archived, updatedAt}] }。",
		"过滤: archived (默认 false) / candidateId / projectId / limit (默认 50)。",
		"鉴权: advisor/leader/boss/admin 都能 list; finance 拒。",
		"workspace 隔离: 跨 workspace 不可见, admin 可跨 workspace。",
	].join("\n"),
	parameters: Type.Object({
		archived: Type.Optional(Type.Boolean({ description: "可选, 是否看已归档, 默认 false" })),
		candidateId: Type.Optional(Type.String({ description: "可选, 按候选人 ID 过滤" })),
		projectId: Type.Optional(Type.String({ description: "可选, 按项目 ID 过滤" })),
		limit: Type.Optional(Type.Number({ description: "可选, 返回数上限 1-100, 默认 50" })),
	}),
	execute: async (toolCallId, params, signal) => {
		const p = params as {
			archived?: boolean;
			candidateId?: string;
			projectId?: string;
			limit?: number;
		};
		const ctx: ToolContext = getToolContext();
		const result = await executeToolSafe("xiaoyou_session_list", p, ctx);
		return toolResultToAgent(result);
	},
};

/**
 * 3. xiaoyou_session_archive - 归档/恢复会话
 * 输入: { sessionId, restore? }
 */
const xiaoyouSessionArchiveTool: AgentTool = {
	name: "xiaoyou_session_archive",
	label: "归档会话",
	description: [
		"归档 (软删) 或恢复一条会话 (不真删, 改 archived 字段)。",
		"适用场景: 顾问说「这个会话归档了吧」「把那个归档的恢复一下」。",
		"返回: { id, archived, restored }。",
		"鉴权: 只能操作自己创建的; admin 例外。",
		"幂等: 二次归档不报错, 直接返已归档状态。",
		"restore=true: 取消归档 (archived=false); restore=false 或不传: 软删 (archived=true)。",
	].join("\n"),
	parameters: Type.Object({
		sessionId: Type.String({ minLength: 1, description: "会话 ID, 必填" }),
		restore: Type.Optional(Type.Boolean({ description: "可选, true=取消归档, false(默认)=软删" })),
	}),
	execute: async (toolCallId, params, signal) => {
		const p = params as { sessionId: string; restore?: boolean };
		const ctx: ToolContext = getToolContext();
		const result = await executeToolSafe("xiaoyou_session_archive", p, ctx);
		return toolResultToAgent(result);
	},
};


// ============================================================
// v0.8.42+ M2-4 Smart Failover (2 tool, admin only)
//   - xiaoyou_llm_status: 查看 key 池健康 + failover 历史 (admin 监控)
//   - xiaoyou_llm_test  : 主动测一个 key 通不通 (走 classifyError, admin 调试)
//
// 鉴权: 跟 tool-wrapper.ts TOOL_ROLE_MATRIX 不耦合, 走 getToolContext().user.role
//   (2026-11-26 起不再读进程级 globalThis.__xiaoyouToolCtx —— 那个是并发越权根因)
//   admin 独有; advisor/leader/boss/finance 全 403 no_permission
// 复用:
//   - src/lib/xiaoyou/smart-failover-singleton.ts: smartFailover
//   - src/lib/llm-pool.ts: clientPool
// ============================================================

/**
 * 1. xiaoyou_llm_status - 查看 SmartFailover 状态
 * 输入: {} (无参)
 * 返回: { totalKeys, healthyKeys, keysInCooldown, recentFailures5min, status: SmartFailoverStatus, snapshotAt }
 */
const xiaoyouLlmStatusTool: AgentTool = {
	name: "xiaoyou_llm_status",
	label: "LLM 状态",
	description: [
		"查看当前 LLM key 池健康 + SmartFailover 熔断/重试/历史。",
		"适用场景: 顾问/HR 说「LLM 服务是不是挂了?」「为什么刚才答得慢?」「现在有几把 key 可用?」。",
		"返回: totalKeys (clientPool 大小) + healthyKeys (不在熔断冷却) + keysInCooldown (熔断中) + recentFailures5min (近 5min switch/circuit_open 数) + 完整 status (含 keys/healthScore/history)。",
		"鉴权: 仅 admin 角色 (u-9)。advisor/leader/boss/finance 全 403 no_permission。",
		"注意: 这是只读端点, 不会触发 LLM 调用, 不会改 SmartFailover 状态。",
	].join("\n"),
	parameters: Type.Object({}),
	execute: async (toolCallId, params, signal) => {
		const ctx: ToolContext = getToolContext();
		const user = ctx?.user;
		if (!user || !user.id) {
			return toolResultToAgent({
				ok: false,
				toolName: "xiaoyou_llm_status",
				error: "no_permission",
				code: 403,
				message: "未登录或无 user context",
				latencyMs: 0,
			});
		}
		if (user.role !== "admin") {
			return toolResultToAgent({
				ok: false,
				toolName: "xiaoyou_llm_status",
				error: "no_permission",
				code: 403,
				message: `xiaoyou_llm_status 仅 admin 角色可用, 当前角色: ${user.role} (${user.name})`,
				latencyMs: 0,
			});
		}
		try {
			const mod = await import("./smart-failover-singleton.ts");
			const status = await mod.smartFailover.getStatus();
			const keysInCooldown = status.keys.filter((k) => k.inCooldown).length;
			const healthyKeys = status.keys.filter((k) => !k.inCooldown).length;
			const recentFailures = status.history.filter(
				(e) => (e.type === "switch" || e.type === "circuit_open") &&
					e.ts > Date.now() - 5 * 60 * 1000
			).length;
			return toolResultToAgent({
				ok: true,
				toolName: "xiaoyou_llm_status",
				data: {
					totalKeys: status.totalKeys,
					healthyKeys,
					keysInCooldown,
					recentFailures5min: recentFailures,
					status: {
						strategy: status.strategy,
						keys: status.keys.map((k) => ({
							keyId: k.keyId,
							inCooldown: k.inCooldown,
							score: k.score,
							state: k.state,
						})),
						historyLength: status.historyLength,
						lastSelectTs: status.lastSelectTs,
						lastSuccessTs: status.lastSuccessTs,
						lastFailureTs: status.lastFailureTs,
						recentHistory: status.history.slice(-10),
					},
					snapshotAt: new Date().toISOString(),
				},
				latencyMs: 0,
			});
		} catch (e: any) {
			return toolResultToAgent({
				ok: false,
				toolName: "xiaoyou_llm_status",
				error: "internal_error",
				code: 500,
				message: e?.message || "smartFailover.getStatus failed",
				latencyMs: 0,
			});
		}
	},
};

/**
 * 2. xiaoyou_llm_test - 主动测一个 key
 * 输入: { keyId?: string, prompt?: string }
 *  - keyId 不传 = 走 SmartFailover 自动选最佳
 *  - prompt 不传 = 默认 "1+1=?" (极短, 验连通性)
 * 返回: { ok, keyId, keyName, latencyMs, reply, classified: { retryable, switchKey, reason } }
 */
const xiaoyouLlmTestTool: AgentTool = {
	name: "xiaoyou_llm_test",
	label: "LLM 连通性测试",
	description: [
		"主动测一个 LLM key 是否通 (走 SmartFailover.classifyError 分类)。",
		"适用场景: 顾问说「这把 key 还能用吗?」「为啥我刚才那个请求挂了?」, admin 想 debug。",
		"返回: { ok, keyId, keyName, latencyMs, reply, classified: { retryable, switchKey, reason } }。",
		"鉴权: 仅 admin 角色 (u-9)。advisor/leader/boss/finance 全 403。",
		"注意: 会真发一次 LLM 调用 (默认 prompt='1+1=?', 极短), 会消耗少量 token 计入 quota。",
		"keyId 不传 = 走 SmartFailover 自动选最佳 (跟正常调用同路径, 用于压测)。",
	].join("\n"),
	parameters: Type.Object({
		keyId: Type.Optional(Type.String({ description: "可选, 指定测的 keyId (从 xiaoyou_llm_status 拿)。不传 = 自动选最佳" })),
		prompt: Type.Optional(Type.String({ description: "可选, 测试 prompt, 默认 '1+1=?', ≤ 200 字" })),
	}),
	execute: async (toolCallId, params, signal) => {
		const ctx: ToolContext = getToolContext();
		const user = ctx?.user;
		if (!user || !user.id) {
			return toolResultToAgent({
				ok: false,
				toolName: "xiaoyou_llm_test",
				error: "no_permission",
				code: 403,
				message: "未登录或无 user context",
				latencyMs: 0,
			});
		}
		if (user.role !== "admin") {
			return toolResultToAgent({
				ok: false,
				toolName: "xiaoyou_llm_test",
				error: "no_permission",
				code: 403,
				message: `xiaoyou_llm_test 仅 admin 角色可用, 当前角色: ${user.role} (${user.name})`,
				latencyMs: 0,
			});
		}
		const p = params as { keyId?: string; prompt?: string };
		const testPrompt = (p?.prompt || "1+1=?").slice(0, 200);
		try {
			const mod = await import("./smart-failover-singleton.ts");
			const { smartFailover } = mod;
			const start = Date.now();
			let selectedKey: any = null;
			let classified: any = null;
			let reply = "";
			let testOk = false;
			let errMsg = "";
			try {
				if (p?.keyId) {
					const { clientPool } = await import("../llm-pool.ts");
					const entry = clientPool.find((e) => (e.keyId || e.name) === p.keyId);
					if (!entry) {
						return toolResultToAgent({
							ok: false,
							toolName: "xiaoyou_llm_test",
							error: "not_found",
							code: 404,
							message: `keyId=${p.keyId} 不在 clientPool (refresh 后失效? 用 xiaoyou_llm_status 看现有 key)`,
							latencyMs: 0,
						});
					}
					selectedKey = { id: entry.keyId || entry.name, name: entry.name, modelName: entry.modelName, client: entry.client };
				} else {
					selectedKey = await smartFailover.selectKey("test", { excludeIds: [] });
				}

				const res = await selectedKey.client.chat.completions.create({
					model: selectedKey.modelName || MINIMAX_MODEL,
					messages: [{ role: "user", content: testPrompt }],
					max_tokens: 50,
				});
				reply = res.choices?.[0]?.message?.content || "";
				testOk = true;
			} catch (e: any) {
				errMsg = String(e?.message || e);
				classified = smartFailover.getStrategy().classifyError(e);
				if (selectedKey?.id) {
					smartFailover.recordFailure(selectedKey.id, e);
				}
			}
			const latencyMs = Date.now() - start;

			if (testOk && selectedKey?.id) {
				smartFailover.recordSuccess(selectedKey.id, latencyMs);
			}

			// 分支: 成功返 ok:true 形状, 失败返 ok:false 形状 (跟 SafeToolResult 对齐)
			const result: SafeToolResult = testOk
				? {
					ok: true,
					toolName: "xiaoyou_llm_test",
					data: {
						ok: true,
						keyId: selectedKey?.id,
						keyName: selectedKey?.name,
						modelName: selectedKey?.modelName,
						prompt: testPrompt,
						latencyMs,
						reply,
						classified: { retryable: false, switchKey: false, reason: "ok" },
						recordedAt: new Date().toISOString(),
					},
					latencyMs,
				}
				: {
					ok: false,
					toolName: "xiaoyou_llm_test",
					error: "llm_unavailable",
					code: 503,
					message: errMsg || "LLM 调用失败",
					retryable: classified?.retryable ?? true,
					details: {
						ok: false,
						keyId: selectedKey?.id,
						keyName: selectedKey?.name,
						modelName: selectedKey?.modelName,
						prompt: testPrompt,
						latencyMs,
						error: errMsg,
						classified: classified || { retryable: true, switchKey: true, reason: "unknown" },
						recordedAt: new Date().toISOString(),
					},
					latencyMs,
				};
			return toolResultToAgent(result);
		} catch (e: any) {
			return toolResultToAgent({
				ok: false,
				toolName: "xiaoyou_llm_test",
				error: "internal_error",
				code: 500,
				message: e?.message || "xiaoyou_llm_test failed",
				latencyMs: 0,
			});
		}
	},
};

// ============================================================
// v0.8.41+ M2-6 P1-4 猎头知识库 (Knowledge Base) - 7 tool
// 命名约定: xiaoyou_knowledge_*
// 鉴权 (见 tool-wrapper.ts TOOL_ROLE_MATRIX):
//   - create / list / get / search / history: advisor/leader/boss/admin
//   - update: leader/boss/admin (advisor 不能 update)
//   - delete: boss/admin
//   - finance: 全部 403
// 复用: executeToolSafe -> executeTool -> src/lib/xiaoyou/knowledge-base.ts
// ============================================================

/**
 * 1. xiaoyou_knowledge_create
 * 输入: { category, title, content, tags?, source?, confidence?, enrichWithWebSearch? }
 */
const xiaoyouKnowledgeCreateTool: AgentTool = {
	name: "xiaoyou_knowledge_create",
	label: "创建知识",
	description: [
		"创建一条猎头知识库条目 (Markdown 格式)。",
		"适用场景: 顾问说「我刚打听到 Java 高级 P7 北京 5-8 年 大厂 60-80W, 帮我存起来」「这次招聘 总结下 XX 公司晋升通道」。",
		"返回: 新建 entry 的 id + 元数据 + enrichmentStatus (enriched/skipped)。",
		"鉴权: advisor/leader/boss/admin 都能创建; finance 403。",
		"重要: title ≤ 200 字, content ≤ 50000 字 markdown, category 7 选 1 (salary/persona/company/channel/trend/interview/general)。",
		"web-search 富化: 传 enrichWithWebSearch=true 会自动用 DuckDuckGo HTML 搜补充信息, 失败降级标 skipped。",
	].join("\n"),
	parameters: Type.Object({
		category: Type.Union(
			[
				Type.Literal("salary"),
				Type.Literal("persona"),
				Type.Literal("company"),
				Type.Literal("channel"),
				Type.Literal("trend"),
				Type.Literal("interview"),
				Type.Literal("general"),
			],
			{ description: "知识分类, 必填, 7 选 1" },
		),
		title: Type.String({ minLength: 1, maxLength: 200, description: "标题, 必填, ≤ 200 字" }),
		content: Type.String({ minLength: 1, maxLength: 50000, description: "Markdown 正文, 必填, ≤ 50000 字" }),
		tags: Type.Optional(Type.Array(Type.String({ maxLength: 50 }), { maxItems: 20 })),
		source: Type.Optional(Type.String({ maxLength: 500 })),
		confidence: Type.Optional(Type.Number({ minimum: 0, maximum: 100 })),
		enrichWithWebSearch: Type.Optional(Type.Boolean()),
	}),
	execute: async (toolCallId, params, signal) => {
		const p = params as {
			category: string;
			title: string;
			content: string;
			tags?: string[];
			source?: string;
			confidence?: number;
			enrichWithWebSearch?: boolean;
		};
		const ctx: ToolContext = getToolContext();
		const result = await executeToolSafe("xiaoyou_knowledge_create", p, ctx);
		return toolResultToAgent(result);
	},
};

/**
 * 2. xiaoyou_knowledge_update - 更新 (自动 +version)
 */
const xiaoyouKnowledgeUpdateTool: AgentTool = {
	name: "xiaoyou_knowledge_update",
	label: "更新知识",
	description: [
		"更新一条知识库条目 (自动创建新 version, 旧 version 保留)。",
		"适用场景: 顾问说「把这条 Java P7 薪酬更新到 2026 Q2」「这条公司画像补充一下组织架构」。",
		"返回: 更新后的 entry + 新 version 号 + 上一 version 号。",
		"鉴权: leader/boss/admin (advisor 不能 update; finance 403)。",
		"重要: changeNote 必填 (≤ 500 字, 记录本次变更原因)。",
		"软删的 entry 不能 update (返 not_found)。",
	].join("\n"),
	parameters: Type.Object({
		id: Type.String({ minLength: 1, description: "entry ID, 必填" }),
		changeNote: Type.String({ minLength: 1, maxLength: 500, description: "变更备注, 必填" }),
		category: Type.Optional(
			Type.Union(
				[
					Type.Literal("salary"),
					Type.Literal("persona"),
					Type.Literal("company"),
					Type.Literal("channel"),
					Type.Literal("trend"),
					Type.Literal("interview"),
					Type.Literal("general"),
				],
			),
		),
		title: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
		content: Type.Optional(Type.String({ minLength: 1, maxLength: 50000 })),
		tags: Type.Optional(Type.Array(Type.String({ maxLength: 50 }), { maxItems: 20 })),
		source: Type.Optional(Type.String({ maxLength: 500 })),
		confidence: Type.Optional(Type.Number({ minimum: 0, maximum: 100 })),
	}),
	execute: async (toolCallId, params, signal) => {
		const p = params as {
			id: string;
			changeNote: string;
			category?: string;
			title?: string;
			content?: string;
			tags?: string[];
			source?: string;
			confidence?: number;
		};
		const ctx: ToolContext = getToolContext();
		const result = await executeToolSafe("xiaoyou_knowledge_update", p, ctx);
		return toolResultToAgent(result);
	},
};

/**
 * 3. xiaoyou_knowledge_delete - 软删
 */
const xiaoyouKnowledgeDeleteTool: AgentTool = {
	name: "xiaoyou_knowledge_delete",
	label: "删知识",
	description: [
		"软删一条知识 (deletedAt + deletedById, 不真删)。",
		"适用场景: boss 说「这条数据错了, 删掉」「过期了, 清理一下」。",
		"返回: id + deletedAt + alreadyDeleted 标志 (重复删返 true)。",
		"鉴权: 仅 boss/admin; advisor/leader 403; finance 403。",
		"软删后 list/get/search 默认不可见, version 历史保留。",
	].join("\n"),
	parameters: Type.Object({
		id: Type.String({ minLength: 1, description: "entry ID, 必填" }),
	}),
	execute: async (toolCallId, params, signal) => {
		const p = params as { id: string };
		const ctx: ToolContext = getToolContext();
		const result = await executeToolSafe("xiaoyou_knowledge_delete", p, ctx);
		return toolResultToAgent(result);
	},
};

/**
 * 4. xiaoyou_knowledge_list - 列表
 */
const xiaoyouKnowledgeListTool: AgentTool = {
	name: "xiaoyou_knowledge_list",
	label: "列知识",
	description: [
		"列出知识库条目 (按 category/tags/搜索/排序/分页)。",
		"适用场景: 顾问说「列出所有 salary 类别的知识」「按更新时间倒序看 10 条」。",
		"返回: items + total + page/pageSize/hasMore。",
		"鉴权: advisor/leader/boss/admin; 默认过滤软删 (includeDeleted=true 才看删过的)。",
		"workspace 隔离: 跨 workspace 不可见 (admin 走 ctx.workspaceId)。",
	].join("\n"),
	parameters: Type.Object({
		category: Type.Optional(
			Type.Union(
				[
					Type.Literal("salary"),
					Type.Literal("persona"),
					Type.Literal("company"),
					Type.Literal("channel"),
					Type.Literal("trend"),
					Type.Literal("interview"),
					Type.Literal("general"),
				],
			),
		),
		tag: Type.Optional(Type.String({ maxLength: 50 })),
		search: Type.Optional(Type.String({ maxLength: 200 })),
		includeDeleted: Type.Optional(Type.Boolean()),
		sortBy: Type.Optional(
			Type.Union([Type.Literal("newest"), Type.Literal("oldest"), Type.Literal("recentlyUpdated")]),
		),
		page: Type.Optional(Type.Number({ minimum: 1 })),
		pageSize: Type.Optional(Type.Number({ minimum: 1, maximum: 100 })),
	}),
	execute: async (toolCallId, params, signal) => {
		const p = params as {
			category?: string;
			tag?: string;
			search?: string;
			includeDeleted?: boolean;
			sortBy?: "newest" | "oldest" | "recentlyUpdated";
			page?: number;
			pageSize?: number;
		};
		const ctx: ToolContext = getToolContext();
		const result = await executeToolSafe("xiaoyou_knowledge_list", p, ctx);
		return toolResultToAgent(result);
	},
};

/**
 * 5. xiaoyou_knowledge_get - 单条详情 (含所有 version)
 */
const xiaoyouKnowledgeGetTool: AgentTool = {
	name: "xiaoyou_knowledge_get",
	label: "查知识",
	description: [
		"取单条知识详情 (含完整 version 历史)。",
		"适用场景: 顾问说「给我看下这条知识的完整历史」「比较 v1 和 v3 的差别」。",
		"返回: entry 详情 + versions 数组 (按 version desc) + versionCount。",
		"鉴权: advisor/leader/boss/admin; 软删返 not_found。",
	].join("\n"),
	parameters: Type.Object({
		id: Type.String({ minLength: 1, description: "entry ID, 必填" }),
	}),
	execute: async (toolCallId, params, signal) => {
		const p = params as { id: string };
		const ctx: ToolContext = getToolContext();
		const result = await executeToolSafe("xiaoyou_knowledge_get", p, ctx);
		return toolResultToAgent(result);
	},
};

/**
 * 6. xiaoyou_knowledge_search - 全文搜索
 */
const xiaoyouKnowledgeSearchTool: AgentTool = {
	name: "xiaoyou_knowledge_search",
	label: "搜知识",
	description: [
		"全文搜索知识库 (title/content/tags 三个字段 OR 包含, LIKE 兜底, v0.8.42+ 升 FTS5)。",
		"适用场景: 顾问说「帮我找 Java P7 北京相关的薪酬数据」「搜下有哪些公司组织架构的笔记」。",
		"返回: items + total + searchMode=like-substring + preview/titleHighlight (含 <mark> 高亮)。",
		"鉴权: advisor/leader/boss/admin; workspace 隔离; 默认过滤软删。",
	].join("\n"),
	parameters: Type.Object({
		query: Type.String({ minLength: 1, maxLength: 200, description: "搜索关键词, 必填, 1-200 字 (中文 OK)" }),
		category: Type.Optional(
			Type.Union(
				[
					Type.Literal("salary"),
					Type.Literal("persona"),
					Type.Literal("company"),
					Type.Literal("channel"),
					Type.Literal("trend"),
					Type.Literal("interview"),
					Type.Literal("general"),
				],
			),
		),
		limit: Type.Optional(Type.Number({ minimum: 1, maximum: 50 })),
	}),
	execute: async (toolCallId, params, signal) => {
		const p = params as { query: string; category?: string; limit?: number };
		const ctx: ToolContext = getToolContext();
		const result = await executeToolSafe("xiaoyou_knowledge_search", p, ctx);
		return toolResultToAgent(result);
	},
};

/**
 * 7. xiaoyou_knowledge_history - 版本历史
 */
const xiaoyouKnowledgeHistoryTool: AgentTool = {
	name: "xiaoyou_knowledge_history",
	label: "知识历史",
	description: [
		"取一条知识的版本历史 (轻量版, 跟 getKnowledge 的 versions 字段一致, 单独可调)。",
		"适用场景: 顾问说「这条知识改过几次?」「谁改的?」",
		"返回: id + title + currentVersion + totalVersions + versions[] (按 version desc)。",
		"鉴权: advisor/leader/boss/admin; workspace 隔离; 软删 entry 仍能查 history。",
	].join("\n"),
	parameters: Type.Object({
		id: Type.String({ minLength: 1, description: "entry ID, 必填" }),
	}),
	execute: async (toolCallId, params, signal) => {
		const p = params as { id: string };
		const ctx: ToolContext = getToolContext();
		const result = await executeToolSafe("xiaoyou_knowledge_history", p, ctx);
		return toolResultToAgent(result);
	},
};

/** 全部 AgentTool 列表,供 pi-agent-core Agent 注册
 * v0.8.22+ M2-7: 4 + 7 = 11 tool
 * v0.8.42+ M2-4: + 2 = 13 tool (Smart Failover 监控, admin only)
 * v0.8.40+ M2-5: + 5 = 18 tool (小有随手记)
 * v0.8.41+ M2-6: + 7 = 25 tool (猎头知识库)
 * v0.8.43+ M2-3: + 3 = 28 tool (多轮上下文管理) */
export const ALL_AGENT_TOOLS: AgentTool[] = [
	getStageAdviceTool,
	listCalendarEventsTool,
	generateFollowupPlanTool,
	addCommunicationTool,
	// v0.8.22+ M2-7 飞书扩展 (7 tool)
	xiaoyouFeishuApprovalListTool,
	xiaoyouFeishuApprovalActionTool,
	xiaoyouFeishuContactResolveTool,
	xiaoyouFeishuTaskCreateTool,
	xiaoyouFeishuTaskUpdateTool,
	xiaoyouFeishuTaskListTool,
	xiaoyouFeishuTaskCompleteTool,
	// v0.8.42+ M2-4 Smart Failover 监控 (2 tool, admin only)
	xiaoyouLlmStatusTool,
	xiaoyouLlmTestTool,
	// v0.8.40+ M2-5 小有随手记 (5 tool)
	xiaoyouJournalCreateTool,
	xiaoyouJournalListTool,
	xiaoyouJournalGetTool,
	xiaoyouJournalUpdateTool,
	xiaoyouJournalDeleteTool,
	// v0.8.41+ M2-6 猎头知识库 (7 tool)
	xiaoyouKnowledgeCreateTool,
	xiaoyouKnowledgeUpdateTool,
	xiaoyouKnowledgeDeleteTool,
	xiaoyouKnowledgeListTool,
	xiaoyouKnowledgeGetTool,
	xiaoyouKnowledgeSearchTool,
	xiaoyouKnowledgeHistoryTool,
	// v0.8.43+ M2-3 多轮上下文管理 (3 tool)
	xiaoyouSessionCreateTool,
	xiaoyouSessionListTool,
	xiaoyouSessionArchiveTool,
];
