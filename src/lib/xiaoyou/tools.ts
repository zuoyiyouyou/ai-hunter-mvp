// AI Hunter · 小有 (Xiaoyou) Copilot Tool Use (v0.7.56+)
// v0.8.22+ M2-7: 新增 7 个飞书扩展 tool (审批 / 联系人 / 任务)
// D-12 阶段 3 续: tools.ts 拆 3 文件 - 3/3 (主入口, re-export + executeTool + getToolDisplayName)
//
// 现有 26 tool:
//   - 4 基础: get_stage_advice / list_calendar_events / generate_followup_plan / add_communication
//   - 5 随手记: xiaoyou_journal_{create,list,get,update,delete}
//   - 7 知识库: xiaoyou_knowledge_{create,update,list,get,search,delete,history}
//   - 7 飞书: xiaoyou_feishu_approval_{list,action} / contact_resolve / task_{create,update,list,complete}
//   - 3 会话: xiaoyou_session_{create,list,archive}
//
// 文件拆分 (D-12 阶段 3 续, 2026-08-19):
//   - tools-types.ts     (675 行): ToolDefinition + ToolResult + ToolContext 类型 + 26 tool schema + ALL_TOOLS + TOOL_NAMES
//   - tools-handlers.ts (1099 行): 26 handler 实现 + 2 classify + 2 鉴权 helper + TOOL_HANDLERS 路由表
//   - tools.ts (本文件, ~120 行): re-export 全部 + executeTool 主调度 + getToolDisplayName 中文名映射
//
// 5 个外部 import 路径完全不变 (向后兼容):
//   - src/app/api/xiaoyou/chat/route.ts
//   - src/lib/xiaoyou/agent.ts
//   - src/lib/xiaoyou/agent-tools.ts
//   - src/lib/xiaoyou/tool-wrapper.ts
//   - tests/xiaoyou/* (如存在)
//
// 设计 (维护者 2026-07-28 拍板, M2-7 2026-08-01 拍板):
//   1. 26 个 tool 对应小有 主动执行的 26 类操作
//   2. Schema 走 OpenAI function calling 格式 (type/function/parameters)
//   3. 每个 tool handler 走 admin-auth 鉴权 (跟现有 API 一致)
//   4. Tool 失败时返 {ok:false, error, message}, LLM 看到后走 fallback (说不确定)
//
// 数据流:
//   小有 chat → LLM (带 tools 参数) → LLM 返 tool_calls → executeTool()
//   → 调对应 lib (stage-advisor / feishu-calendar / post-hire / communication
//                    / feishu-approval / feishu-contact / feishu-task)
//   → 返结果 → 回填 messages → 再次调 LLM → 最多 5 轮 → 返最终回复

// ============== Re-export 全部 (向后兼容) ==============

import {
  type ToolDefinition,
  type ToolResult,
  type ToolContext,
  ALL_TOOLS,
  TOOL_NAMES,
} from "./tools-types";

import {
  TOOL_HANDLERS,
  isUserAuthorizedForCandidate,
  isUserAuthorizedForProject,
} from "./tools-handlers";

export {
  type ToolDefinition,
  type ToolResult,
  type ToolContext,
  ALL_TOOLS,
  TOOL_NAMES,
};

export {
  TOOL_HANDLERS,
  isUserAuthorizedForCandidate,
  isUserAuthorizedForProject,
};

// ============== 主调度 ==============

/**
 * 路由 + 执行 tool
 * @param toolName  工具名 (LLM 返的 function.name)
 * @param args      LLM 返的 arguments (JSON 字符串或已 parse 的对象)
 * @param ctx       上下文 (user/candidateId/projectId)
 */
export async function executeTool(
  toolName: string,
  args: any,
  ctx: ToolContext
): Promise<ToolResult> {
  const handler = TOOL_HANDLERS[toolName];
  if (!handler) {
    return {
      ok: false, toolName,
      error: "unknown_tool",
      message: `未知 tool: ${toolName} (已知: ${TOOL_NAMES.join(", ")})`,
      latencyMs: 0,
    };
  }

  // 解析 args (LLM 返的可能是 string, 也可能已经是 object)
  let parsedArgs: any;
  if (typeof args === "string") {
    try {
      parsedArgs = JSON.parse(args);
    } catch (e: any) {
      return { ok: false, toolName, error: "invalid_args_json", message: `无法 parse args: ${e?.message?.slice(0, 100)}`, latencyMs: 0 };
    }
  } else {
    parsedArgs = args || {};
  }

  return handler(parsedArgs, ctx);
}

/** 取 tool 中文名 (UI 展示用) */
export function getToolDisplayName(toolName: string): string {
  const map: Record<string, string> = {
    get_stage_advice: "stage 推进建议",
    list_calendar_events: "飞书日历查询",
    generate_followup_plan: "入职回访计划",
    add_communication: "加沟通记录",
    // M2-5 / v0.8.40+: 小有随手记
    xiaoyou_journal_create: "创建随手记",
    xiaoyou_journal_list: "列随手记",
    xiaoyou_journal_get: "查随手记",
    xiaoyou_journal_update: "改随手记",
    xiaoyou_journal_delete: "删随手记",
    // M2-3 / v0.8.43+: 多轮上下文会话
    xiaoyou_session_create: "建会话",
    xiaoyou_session_list: "列会话",
    xiaoyou_session_archive: "归档会话",
    // M2-6 / v0.8.41+ P1-4: 猎头知识库
    xiaoyou_knowledge_create: "创建知识",
    xiaoyou_knowledge_update: "更新知识",
    xiaoyou_knowledge_list: "列知识",
    xiaoyou_knowledge_get: "查知识",
    xiaoyou_knowledge_search: "搜知识",
    xiaoyou_knowledge_delete: "删知识",
    xiaoyou_knowledge_history: "知识历史",
    // v0.8.22+ M2-7: 飞书扩展 7 tool
    xiaoyou_feishu_approval_list: "飞书待审批",
    xiaoyou_feishu_approval_action: "飞书审批操作",
    xiaoyou_feishu_contact_resolve: "飞书联系人解析",
    xiaoyou_feishu_task_create: "飞书任务创建",
    xiaoyou_feishu_task_update: "飞书任务更新",
    xiaoyou_feishu_task_list: "飞书任务列表",
    xiaoyou_feishu_task_complete: "飞书任务完成",
  };
  return map[toolName] || toolName;
}
