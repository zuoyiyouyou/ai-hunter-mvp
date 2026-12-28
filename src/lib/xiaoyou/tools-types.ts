// AI Hunter · 小有 (Xiaoyou) Copilot Tool Type Definitions
// D-12 阶段 3 续: tools.ts 拆 3 文件 - 1/3 (类型 + 26 tool schema + ALL_TOOLS)
//
// v0.7.56+ 起小有 26 个 tool:
//   - 4 基础: get_stage_advice / list_calendar_events / generate_followup_plan / add_communication
//   - 5 随手记: xiaoyou_journal_{create,list,get,update,delete}  (M2-5 / v0.8.40+)
//   - 7 知识库: xiaoyou_knowledge_{create,update,list,get,search,delete,history}  (M2-6 / v0.8.41+ P1-4)
//   - 7 飞书: xiaoyou_feishu_approval_{list,action} / contact_resolve / task_{create,update,list,complete}  (M2-7 / v0.8.22+)
//   - 3 会话: xiaoyou_session_{create,list,archive}  (M2-3 / v0.8.43+)
//
// 拆分说明:
//   - tools-types.ts (本文件, ~960 行): 类型 + 26 tool schema + ALL_TOOLS + TOOL_NAMES
//   - tools-handlers.ts (~1000 行): 26 handler 实现 + 2 classify helper + TOOL_HANDLERS 路由表
//   - tools.ts (主入口, ~120 行): re-export 全部 + executeTool 主调度 + 鉴权 helper + getToolDisplayName
//
// 5 个外部 import 路径完全不变 (向后兼容):
//   - src/app/api/xiaoyou/chat/route.ts
//   - src/lib/xiaoyou/agent.ts
//   - src/lib/xiaoyou/agent-tools.ts
//   - src/lib/xiaoyou/tool-wrapper.ts
//   - tests/xiaoyou/* (如存在)

// ============== 类型 ==============

/** OpenAI function calling 工具定义 */
export interface ToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: {
      type: "object";
      properties: Record<string, any>;
      required?: string[];
    };
  };
}

/** Tool 执行结果 (统一 {ok, ...} 格式) */
export type ToolResult =
  | { ok: true; toolName: string; data: any; latencyMs: number }
  | { ok: false; toolName: string; error: string; message: string; latencyMs: number };

/** Tool 执行入参 (小有 → tool handler) */
export interface ToolContext {
  /** 当前 user (5 角色) */
  user: import("../data").User;
  /** 当前候选 ID (从 context.candidateId 来) */
  candidateId?: string;
  /** 当前项目 ID (从 context.projectId 来) */
  projectId?: string;
}

// ============== 工具 Schema 定义 ==============

/** 1. get_stage_advice - 调 src/lib/stage-advisor.ts 的 getStageAdvice() */
const GET_STAGE_ADVICE_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "get_stage_advice",
    description: [
      "获取小有 对某候选人在某项目下当前 stage 的推进建议。",
      "适用场景: HR/顾问问「这个候选人该不该推 interview?」「下一步 stage 是什么?」",
      "返回: nextStage (interview/offered/null) + reason (≤30 字中文) + confidence (0-1) + alert (风险预警)。",
      "硬规则: 只在 sourced/interview 阶段建议相邻下一步; < 2 条沟通时强制 confidence=0。",
      "注意: 必须先知道 projectCandidateId, 可从候选人详情页的关联项目拿到, 不在系统里盲猜。",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        projectCandidateId: {
          type: "string",
          description: "ProjectCandidate 记录的 ID (例: 'pc-c1' 或 cuid), 不是 candidateId 也不是 projectId",
        },
      },
      required: ["projectCandidateId"],
    },
  },
};

/** 2. list_calendar_events - 调 src/lib/feishu-calendar.ts 的 listCalendarEvents() */
const LIST_CALENDAR_EVENTS_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "list_calendar_events",
    description: [
      "查询飞书日历事件 (飞书 App 视角)。",
      "适用场景: HR/顾问问「我今天/这周有什么会议?」「下次面试什么时候?」",
      "返回: events 列表 (含 summary/startTime/endTime/location/attendees) + total 数。",
      "前置: 飞书 App 必须已加 4 个 calendar scope 并完成授权, 否则返友好错误。",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        start: {
          type: "string",
          description: "查询起始时间 ISO 8601 (例: '2026-07-28T00:00:00+08:00')",
        },
        end: {
          type: "string",
          description: "查询结束时间 ISO 8601 (例: '2026-07-28T23:59:59+08:00')",
        },
        query: {
          type: "string",
          description: "可选, 搜索关键词 (例: '面试' / '王晓明')",
        },
        pageSize: {
          type: "number",
          description: "可选, 返回事件数上限, 默认 20, 最大 100",
        },
      },
      required: ["start", "end"],
    },
  },
};

/** 3. generate_followup_plan - 调 src/lib/post-hire.ts 的 generateFollowupPlan() */
const GENERATE_FOLLOWUP_PLAN_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "generate_followup_plan",
    description: [
      "为已入职 (hired/onJob) 候选人生成保证期回访计划 (默认 3 个月, 可改 6/12)。",
      "适用场景: HR/顾问问「给 hired 候选人做 3 月回访计划」「这个入职的人要怎么跟进?」",
      "返回: followupPlan (每月关注点/话术/风险) + overallAssessment + keyRiskSignals + confidence。",
      "前提: 候选人必须已 hire (在 hired/onJob 状态), 否则 LLM 输入数据不合理, 仍会跑但效果差。",
      "注意: 必须知道 projectId (候选人入职哪个项目), 从候选人详情页关联项目拿。",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        candidateId: {
          type: "string",
          description: "候选人 ID (例: 'c-1')",
        },
        projectId: {
          type: "string",
          description: "项目 ID (例: 'proj-demo-001')",
        },
        contractMonths: {
          type: "number",
          description: "可选, 保证期月数, 默认 3, 可选 1-12",
        },
        hireDate: {
          type: "string",
          description: "可选, 入职日期 ISO 8601, 默认今天",
        },
      },
      required: ["candidateId", "projectId"],
    },
  },
};

/** 4. add_communication - 调 src/lib/communication.ts 的 addCommunication() */
const ADD_COMMUNICATION_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "add_communication",
    description: [
      "给候选人加一条沟通记录 (写到 Communication 表)。",
      "适用场景: HR/顾问说「帮我在 c-1 加一条沟通记录, 说今天聊了 30 分钟, 候选人对薪酬感兴趣」。",
      "返回: 新创建的沟通记录 ID + 元数据。",
      "鉴权: 候选人 owner / owner 的上级 / admin 才能写。",
      "type 默认 ai_note (小有 写), 跟人写的 call/wechat/message 区分。",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        candidateId: {
          type: "string",
          description: "候选人 ID (例: 'c-1')",
        },
        subject: {
          type: "string",
          description: "可选, 沟通主题 (例: '薪酬沟通'), ≤ 200 字",
        },
        content: {
          type: "string",
          description: "沟通内容, 必填, ≤ 4000 字 (例: '跟候选人就字节架构师 P7 机会聊了 30 分钟, 候选人对薪酬 60-80W 范围感兴趣, 下周一再聊')",
        },
        type: {
          type: "string",
          enum: ["ai_note", "call", "wechat", "message", "email"],
          description: "可选, 沟通类型, 默认 ai_note",
        },
        occurredAt: {
          type: "string",
          description: "可选, 沟通发生时间 ISO 8601, 默认 now",
        },
      },
      required: ["candidateId", "content"],
    },
  },
};

/** 5-9. M2-5 / v0.8.40+ 小有随手记 5 个 tool */
const XIAOYOU_JOURNAL_CREATE_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "xiaoyou_journal_create",
    description: [
      "创建一条小有随手记 (note), 关联到候选人/项目/会话。",
      "适用场景: HR/顾问说「帮我记一下 c-1 今天聊到阿里 P7 offer, 候选人想再考虑 3 天」。",
      "返回: 新建 note 的 ID + 元数据。",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        candidateId: { type: "string", description: "候选人 ID (可选)" },
        projectId: { type: "string", description: "项目 ID (可选)" },
        sessionId: { type: "string", description: "会话 ID (可选)" },
        content: { type: "string", description: "随手记内容, 必填, ≤ 4000 字" },
        tag: { type: "string", description: "可选, 标签 (例: '面试' / '薪酬' / '离职')" },
        priority: { type: "string", enum: ["low", "normal", "high"], description: "可选, 优先级, 默认 normal" },
      },
      required: ["content"],
    },
  },
};

const XIAOYOU_JOURNAL_LIST_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "xiaoyou_journal_list",
    description: [
      "列小有随手记 (支持按 candidateId/projectId/tag 过滤)。",
      "适用场景: HR/顾问问「c-1 的随手记有哪些?」",
      "返回: notes 数组 (含 id/content/tag/priority/createdAt) + total。",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        candidateId: { type: "string", description: "候选人 ID 过滤 (可选)" },
        projectId: { type: "string", description: "项目 ID 过滤 (可选)" },
        tag: { type: "string", description: "标签过滤 (可选)" },
        limit: { type: "number", description: "可选, 返回条数, 默认 20" },
        offset: { type: "number", description: "可选, 偏移, 默认 0" },
      },
    },
  },
};

const XIAOYOU_JOURNAL_GET_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "xiaoyou_journal_get",
    description: [
      "取一条随手记详情。",
      "适用场景: HR/顾问说「看下 note-n-1 写的什么」。",
      "返回: note 全字段。",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        noteId: { type: "string", description: "随手记 ID (必填, 例: 'note-n-1')" },
      },
      required: ["noteId"],
    },
  },
};

const XIAOYOU_JOURNAL_UPDATE_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "xiaoyou_journal_update",
    description: [
      "更新一条随手记 (content/tag/priority 任意字段)。",
      "适用场景: HR/顾问说「把 note-n-1 的 tag 改成 '面试'」。",
      "返回: 更新后的 note。",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        noteId: { type: "string", description: "随手记 ID (必填)" },
        content: { type: "string", description: "新内容 (可选)" },
        tag: { type: "string", description: "新标签 (可选)" },
        priority: { type: "string", enum: ["low", "normal", "high"], description: "新优先级 (可选)" },
      },
      required: ["noteId"],
    },
  },
};

const XIAOYOU_JOURNAL_DELETE_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "xiaoyou_journal_delete",
    description: [
      "软删除一条随手记 (db 打 deleted 标记, 不真删)。",
      "适用场景: HR/顾问说「note-n-1 写错了, 删掉」。",
      "返回: { deleted: true, noteId }。",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        noteId: { type: "string", description: "随手记 ID (必填)" },
      },
      required: ["noteId"],
    },
  },
};

/** 10-16. M2-6 / v0.8.41+ P1-4 猎头知识库 7 个 tool */
const XIAOYOU_KNOWLEDGE_CREATE_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "xiaoyou_knowledge_create",
    description: [
      "创建一条猎头知识库条目 (title + content + tags)。",
      "适用场景: HR/顾问说「把这条 JD 存到知识库, tag 标 'P7'」。",
      "返回: 新建 knowledge 的 ID + 元数据。",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "知识标题 (必填, ≤ 200 字)" },
        content: { type: "string", description: "知识内容 (必填, ≤ 8000 字)" },
        tags: { type: "array", items: { type: "string" }, description: "可选, 标签数组" },
        category: { type: "string", description: "可选, 分类 (例: 'JD' / '面试题' / '行业')" },
      },
      required: ["title", "content"],
    },
  },
};

const XIAOYOU_KNOWLEDGE_UPDATE_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "xiaoyou_knowledge_update",
    description: [
      "更新一条知识库条目 (会写 history, 保留历史版本)。",
      "返回: 更新后的 knowledge + version 号。",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        knowledgeId: { type: "string", description: "知识 ID (必填)" },
        title: { type: "string", description: "新标题 (可选)" },
        content: { type: "string", description: "新内容 (可选)" },
        tags: { type: "array", items: { type: "string" }, description: "新标签 (可选)" },
      },
      required: ["knowledgeId"],
    },
  },
};

const XIAOYOU_KNOWLEDGE_LIST_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "xiaoyou_knowledge_list",
    description: [
      "列知识库 (支持按 category/tag 过滤)。",
      "返回: knowledge 数组 (含 id/title/tags/category/version) + total。",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        category: { type: "string", description: "分类过滤 (可选)" },
        tag: { type: "string", description: "标签过滤 (可选)" },
        limit: { type: "number", description: "可选, 默认 20" },
        offset: { type: "number", description: "可选, 默认 0" },
      },
    },
  },
};

const XIAOYOU_KNOWLEDGE_GET_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "xiaoyou_knowledge_get",
    description: [
      "取一条知识详情。",
      "返回: knowledge 全字段 (含 content + version)。",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        knowledgeId: { type: "string", description: "知识 ID (必填)" },
      },
      required: ["knowledgeId"],
    },
  },
};

const XIAOYOU_KNOWLEDGE_SEARCH_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "xiaoyou_knowledge_search",
    description: [
      "全文搜索知识库 (走 LIKE / 关键词匹配, 暂未上 ES)。",
      "适用场景: HR/顾问问「搜下字节 P7 架构师相关的知识」。",
      "返回: 命中的 knowledge 列表。",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "搜索关键词 (必填, ≤ 200 字)" },
        limit: { type: "number", description: "可选, 默认 10" },
      },
      required: ["query"],
    },
  },
};

const XIAOYOU_KNOWLEDGE_DELETE_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "xiaoyou_knowledge_delete",
    description: [
      "软删除一条知识 (db 打 deleted 标记)。",
      "返回: { deleted: true, knowledgeId }。",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        knowledgeId: { type: "string", description: "知识 ID (必填)" },
      },
      required: ["knowledgeId"],
    },
  },
};

const XIAOYOU_KNOWLEDGE_HISTORY_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "xiaoyou_knowledge_history",
    description: [
      "取一条知识的历史版本 (按 version 倒序)。",
      "适用场景: HR/顾问说「kd-1 上次改了什么」。",
      "返回: history 数组 (含 version/title/content/editedAt/editedBy)。",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        knowledgeId: { type: "string", description: "知识 ID (必填)" },
        limit: { type: "number", description: "可选, 默认 10" },
      },
      required: ["knowledgeId"],
    },
  },
};

/** 17-23. v0.8.22+ M2-7 飞书扩展 7 tool */
const XIAOYOU_FEISHU_APPROVAL_LIST_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "xiaoyou_feishu_approval_list",
    description: [
      "列飞书待审批 (按当前 user 自动过滤)。",
      "适用场景: HR/顾问问「我有哪些待审批」。",
      "返回: approval 列表 (含 id/title/createdAt/urgency)。",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["pending", "approved", "rejected", "all"], description: "可选, 状态过滤, 默认 pending" },
        limit: { type: "number", description: "可选, 默认 20" },
      },
    },
  },
};

const XIAOYOU_FEISHU_APPROVAL_ACTION_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "xiaoyou_feishu_approval_action",
    description: [
      "审批 / 拒绝飞书审批 (approve / reject)。",
      "返回: { action: 'approved' | 'rejected', approvalId }。",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        approvalId: { type: "string", description: "审批 ID (必填)" },
        action: { type: "string", enum: ["approve", "reject"], description: "操作 (必填)" },
        comment: { type: "string", description: "可选, 审批意见, ≤ 500 字" },
      },
      required: ["approvalId", "action"],
    },
  },
};

const XIAOYOU_FEISHU_CONTACT_RESOLVE_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "xiaoyou_feishu_contact_resolve",
    description: [
      "把候选人姓名 / 邮箱 / 手机号 批量解析成飞书 open_id (走飞书 contact API)。",
      "适用场景: HR/顾问说「帮我把 c-1 c-2 c-3 转成飞书 open_id」。",
      "返回: [{ candidateId, name, openId, status }] 列表。",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        candidateIds: { type: "array", items: { type: "string" }, description: "候选人 ID 数组 (必填, 1-50 个)" },
      },
      required: ["candidateIds"],
    },
  },
};

const XIAOYOU_FEISHU_TASK_CREATE_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "xiaoyou_feishu_task_create",
    description: [
      "创建飞书任务 (可指定 assignee_open_id)。",
      "适用场景: HR/顾问说「帮我在飞书建个任务, 周五前 review 完 c-1」。",
      "返回: { taskId, url }。",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        summary: { type: "string", description: "任务标题 (必填, ≤ 200 字)" },
        description: { type: "string", description: "可选, 任务详情, ≤ 4000 字" },
        dueAt: { type: "string", description: "可选, 截止时间 ISO 8601" },
        assigneeOpenId: { type: "string", description: "可选, 负责人飞书 open_id" },
      },
      required: ["summary"],
    },
  },
};

const XIAOYOU_FEISHU_TASK_UPDATE_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "xiaoyou_feishu_task_update",
    description: [
      "更新飞书任务 (summary / description / dueAt)。",
      "返回: { taskId, updated: true }。",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        taskId: { type: "string", description: "任务 ID (必填)" },
        summary: { type: "string", description: "新标题 (可选)" },
        description: { type: "string", description: "新详情 (可选)" },
        dueAt: { type: "string", description: "新截止时间 (可选)" },
      },
      required: ["taskId"],
    },
  },
};

const XIAOYOU_FEISHU_TASK_LIST_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "xiaoyou_feishu_task_list",
    description: [
      "列飞书任务 (按当前 user 自动过滤, 可按 status 二次过滤)。",
      "返回: tasks 数组 (含 taskId/summary/status/dueAt)。",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["pending", "done", "all"], description: "可选, 默认 pending" },
        limit: { type: "number", description: "可选, 默认 20" },
      },
    },
  },
};

const XIAOYOU_FEISHU_TASK_COMPLETE_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "xiaoyou_feishu_task_complete",
    description: [
      "完成飞书任务 (改 status=done)。",
      "返回: { taskId, completed: true }。",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        taskId: { type: "string", description: "任务 ID (必填)" },
      },
      required: ["taskId"],
    },
  },
};

/** 24-26. M2-3 / v0.8.43+ 多轮上下文会话 3 个 tool */
const XIAOYOU_SESSION_CREATE_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "xiaoyou_session_create",
    description: [
      "创建小有 多轮会话 (跟 LLM 上下文挂钩, 持 5 轮 memory)。",
      "适用场景: HR/顾问开始聊一个新主题, 想保留下文。",
      "返回: { sessionId, createdAt }。",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "可选, 会话标题, ≤ 100 字" },
        candidateId: { type: "string", description: "可选, 关联候选人" },
        projectId: { type: "string", description: "可选, 关联项目" },
      },
    },
  },
};

/** 27. v0.8.49+ M5-1: 小有 接 mmx search (网页搜索, M5-1 寻源核心)
 * 走 mmx-cli 1.0.16 (MiniMax 官方 CLI, 7 大能力其中 1 个)
 * 跟 M4-1 寻源 mock 不同: 真实搜 SEO 数据 (10 个 organic), LLM 二次筛成 RawCandidate
 */
const XIAOYOU_MMX_SEARCH_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "xiaoyou_mmx_search",
    description: [
      "网页搜索 (走 mmx-cli 1.0.16, MiniMax 官方 search API)。",
      "适用场景: HR/顾问说「帮我搜下字节 P7 架构师 北京」「找蚂蚁 P7 杭州的招聘信息」「寻源前先搜搜行业动态」。",
      "返回: organic 数组 (含 title / link / snippet / date), 默认 10 条, client 侧 limit 可配 1-20。",
      "鉴权: advisor/leader/boss/admin 都能调, finance 不能 (跟寻源一致)。",
      "注意: 走 SEO 数据 (CSDN/牛客/知乎/官网 等), 真实但有合规风险, 维护者 8/19 拍板 PoC 验。",
      "依赖: 系统装 mmx-cli (npm i -g mmx-cli), ~/.mmx/config.json 有 API key (D-109 实战铁律: 必清空 MINIMAX_BASE_URL 避免 endpoint 冲突)。",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "搜索关键词, 必填, ≤ 200 字 (例: '字节跳动 P7 架构师 北京')",
        },
        limit: {
          type: "number",
          description: "可选, 返回条数, 默认 10, 范围 1-20",
        },
      },
      required: ["query"],
    },
  },
};

const XIAOYOU_SESSION_LIST_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "xiaoyou_session_list",
    description: [
      "列当前 user 的会话 (按 updatedAt 倒序)。",
      "返回: sessions 数组 (含 sessionId/title/status/updatedAt)。",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["active", "archived", "all"], description: "可选, 默认 active" },
        limit: { type: "number", description: "可选, 默认 20" },
      },
    },
  },
};

const XIAOYOU_SESSION_ARCHIVE_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "xiaoyou_session_archive",
    description: [
      "归档会话 (改 status=archived, 不真删)。",
      "返回: { sessionId, archived: true }。",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        sessionId: { type: "string", description: "会话 ID (必填)" },
      },
      required: ["sessionId"],
    },
  },
};

// ============== 全部 tool 列表 ==============

/** 全部 tool 列表 (传给 OpenAI chat.completions.create({tools})) */
export const ALL_TOOLS: ToolDefinition[] = [
  GET_STAGE_ADVICE_TOOL,
  LIST_CALENDAR_EVENTS_TOOL,
  GENERATE_FOLLOWUP_PLAN_TOOL,
  ADD_COMMUNICATION_TOOL,
  // v0.8.22+ M2-7 飞书扩展 (7 tool)
  XIAOYOU_FEISHU_APPROVAL_LIST_TOOL,
  XIAOYOU_FEISHU_APPROVAL_ACTION_TOOL,
  XIAOYOU_FEISHU_CONTACT_RESOLVE_TOOL,
  XIAOYOU_FEISHU_TASK_CREATE_TOOL,
  XIAOYOU_FEISHU_TASK_UPDATE_TOOL,
  XIAOYOU_FEISHU_TASK_LIST_TOOL,
  XIAOYOU_FEISHU_TASK_COMPLETE_TOOL,
  // M2-5 / v0.8.40+: 小有随手记 (5 个 tool)
  XIAOYOU_JOURNAL_CREATE_TOOL,
  XIAOYOU_JOURNAL_LIST_TOOL,
  XIAOYOU_JOURNAL_GET_TOOL,
  XIAOYOU_JOURNAL_UPDATE_TOOL,
  XIAOYOU_JOURNAL_DELETE_TOOL,
  // M2-6 / v0.8.41+ P1-4 猎头知识库 (7 个 tool)
  XIAOYOU_KNOWLEDGE_CREATE_TOOL,
  XIAOYOU_KNOWLEDGE_UPDATE_TOOL,
  XIAOYOU_KNOWLEDGE_LIST_TOOL,
  XIAOYOU_KNOWLEDGE_GET_TOOL,
  XIAOYOU_KNOWLEDGE_SEARCH_TOOL,
  XIAOYOU_KNOWLEDGE_DELETE_TOOL,
  XIAOYOU_KNOWLEDGE_HISTORY_TOOL,
  // M2-3 / v0.8.43+ 多轮上下文管理 (3 个 tool)
  XIAOYOU_SESSION_CREATE_TOOL,
  XIAOYOU_SESSION_LIST_TOOL,
  XIAOYOU_SESSION_ARCHIVE_TOOL,
  // M5-1 / v0.8.49+ mmx search (网页搜索, 1 tool)
  XIAOYOU_MMX_SEARCH_TOOL,
];

/** 工具名 → 定义 (供日志 / UI 展示用) */
export const TOOL_NAMES = ALL_TOOLS.map((t) => t.function.name);
