// AI Hunter · 小有 (Xiaoyou) Copilot Tool Wrapper (v0.8.21+ M1.4)
// 4 个 HR tool 的统一鉴权 + 错误处理包装层
//
// 设计目标 (M1.4 完整版):
//   1. 集中鉴权: 每 tool 调前走 (1) 角色矩阵 (2) workspace 隔离 (3) 参数校验
//   2. 标准错误: {ok:false, error, code, message, retryable?, details?, latencyMs}
//      - no_permission (403): 角色无权 / workspace 不匹配
//      - invalid_args (400): TypeBox 校验失败
//      - not_found (404): 资源不存在
//      - llm_unavailable (503, retryable=true): LLM 调用失败
//      - db_error (500): DB 查询/写入失败
//   3. 错误归类: 捕 executeTool 返回的 {ok:false, error:"exception"} 自动归类
//      - 错误信息含 ECONN/timeout/fetch/rate → llm_unavailable (503)
//      - 含 prisma/P2002/P2025 → db_error (500)
//      - 含 "不存在"/not_found → not_found (404)
//   4. 错误追踪: 严重错误 (db_error/llm_unavailable) 走 trackError 写 ErrorLog 表
//   5. 不破现有 executeTool: 仅包装,内部仍走 tools.ts 的 handler 链
//
// 数据流:
//   LLM (tool_call) → AgentTool.execute() → executeToolSafe()
//     → validateArgs (TypeBox) → checkRole → checkWorkspace
//     → executeTool() (从 tools.ts) → handler → DB / LLM / feishu-calendar
//     → 捕异常 / 错误归类 → 返 SafeToolResult
//
// 复用:
//   - src/lib/xiaoyou/tools.ts: executeTool (handler 路由,内部已有 isUserAuthorizedForProject)
//   - src/lib/error-tracker.ts: trackError (写 ErrorLog)
//   - src/lib/workspace-guard.ts: 公共 workspace 隔离守卫 (2026-11-26 收敛)
//   - typebox: Compile (TypeBox 运行时校验)

import { checkToolWorkspaceIsolation } from "../workspace-guard";
import { Type, type TSchema } from "typebox";
// v0.8.21+ M1.4: TypeBox 的 Compile/Validator 在子路径 typebox/compile, 主入口不暴露
import { Compile } from "typebox/compile";
import { trackError } from "../error-tracker";
import type { User } from "../data";
import {
  executeTool as executeToolOriginal,
  type ToolContext,
  type ToolResult as OrigToolResult,
} from "./tools";

// ============== 类型定义 ==============

/**
 * 标准 tool 执行结果 (M1.4 完整版)
 * - ok=true: 成功
 * - ok=false: 失败, error 是机器可读错误码, code 是 HTTP 风格状态码, message 是给人看的中文
 */
export type SafeToolResult =
  | {
      ok: true;
      toolName: string;
      data: any;
      latencyMs: number;
    }
  | {
      ok: false;
      toolName: string;
      /** 机器可读错误码 */
      error:
        | "no_permission"      // 角色无权 / workspace 不匹配
        | "invalid_args"       // 参数校验失败
        | "not_found"          // 资源不存在
        | "forbidden"          // 业务级禁止 (候选人不归你 / 项目非成员)
        | "llm_unavailable"    // LLM 调用失败 (网络/限流/超时)
        | "db_error"           // DB 查询/写入失败
        | "unknown_tool"       // 未知 tool
        | "session_already_exists"  // M2-3: session 已存在, 需 reuse=true
        | "internal_error";    // 其他未分类错误
      /** HTTP 风格状态码 (前端可直接用) */
      code: 400 | 401 | 403 | 404 | 409 | 500 | 503;
      message: string;
      /** LLM/db 错误可重试, true 表示前端可重试 */
      retryable?: boolean;
      /** 额外上下文 (例如 invalid_args 时的 ZodIssues 列表) */
      details?: any;
      latencyMs: number;
    };

/** 鉴权失败抛出的 Error (M1.4 跟 admin-auth.AuthError 区分, 这是 tool 内部用) */
export class ToolAuthError extends Error {
  code: "no_permission" | "forbidden";
  status: 401 | 403;
  constructor(
    code: "no_permission" | "forbidden",
    message: string,
    status: 401 | 403 = 403,
  ) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = "ToolAuthError";
  }
}

// ============== 角色权限矩阵 ==============

/**
 * 4 个 tool 的角色权限矩阵 (M1.4 + v0.8.22 M1.6 决策 1):
 *  - advisor / leader / boss / admin: 4 tool 都能用 (业务操作用户)
 *  - finance: 仅 list_calendar_events 能用 (个人日历工具, 跟候选人/项目无关, 业务风险 0)
 *           其他 3 tool 仍 403 (跟 requireBusinessUser 一致, finance 不参与业务)
 *
 * 决策理由 (维护者 2026-07-28 M1.4 拍板, 2026-07-31 M1.6 决策 1 拍板):
 *  - get_stage_advice: 顾问/Leader/老板/Admin 都能看建议 (写权限低, 看的人多)
 *    → finance 排除 (业务推进决策, 跟候选人/项目强绑定)
 *  - list_calendar_events: 5 角色都能看 (日历是个人工具, 无业务敏感)
 *    → v0.8.22 M1.6 决策 1: finance 加入 (财务排付款/催款日程需要)
 *  - generate_followup_plan: 顾问/Leader 主导, boss/admin 可查
 *    → finance 排除 (业务回访, finance 不参与)
 *  - add_communication: 写操作, 仅业务角色
 *    → finance 排除 (写操作, 业务敏感)
 */
const TOOL_ROLE_MATRIX: Record<string, ReadonlyArray<User["role"]>> = {
  get_stage_advice: ["advisor", "leader", "boss", "admin"],
  // v0.8.22 M1.6 决策 1 改: finance 加入 list_calendar_events (维护者 2026-07-31 00:02 拍板)
  list_calendar_events: ["advisor", "leader", "boss", "admin", "finance"],
  generate_followup_plan: ["advisor", "leader", "boss", "admin"],
  add_communication: ["advisor", "leader", "boss", "admin"],
  // M2-6 / v0.8.41+ P1-4 猎头知识库 (knowledge base)
  // 鉴权规则 (维护者 2026-08-01 拍板):
  //   - create:   advisor / leader / boss / admin (4 业务角色)
  //   - update:   leader / boss / admin (advisor 不能 update 别人或自己的)
  //   - delete:   boss / admin (admin 兜底, 业务上 boss 主导)
  //   - read 4:   advisor / leader / boss / admin (所有人都能看知识)
  //   - finance:  全部 0 权限 (业务数据, 跟 add_communication 一致)
  xiaoyou_knowledge_create: ["advisor", "leader", "boss", "admin"],
  xiaoyou_knowledge_update: ["leader", "boss", "admin"],
  xiaoyou_knowledge_delete: ["boss", "admin"],
  xiaoyou_knowledge_list:   ["advisor", "leader", "boss", "admin"],
  xiaoyou_knowledge_get:    ["advisor", "leader", "boss", "admin"],
  xiaoyou_knowledge_search: ["advisor", "leader", "boss", "admin"],
  xiaoyou_knowledge_history:["advisor", "leader", "boss", "admin"],
  // M2-5 / v0.8.40+: 小有随手记 (5 个 tool) - 业务 4 角色
  // 鉴权 (维护者 2026-08-01 拍板):
  //   - create: 4 业务角色都能用
  //   - read 4: 4 业务角色都能用
  //   - update/delete: 4 业务角色都能用, 但只能改/删自己创建的 (admin 例外, 业务层 journal.ts checkNoteEditPermission)
  //   - finance: 全部 0 权限 (个人业务笔记, 跟财务无关)
  xiaoyou_journal_create: ["advisor", "leader", "boss", "admin"],
  xiaoyou_journal_list:   ["advisor", "leader", "boss", "admin"],
  xiaoyou_journal_get:    ["advisor", "leader", "boss", "admin"],
  xiaoyou_journal_update: ["advisor", "leader", "boss", "admin"],
  xiaoyou_journal_delete: ["advisor", "leader", "boss", "admin"],
  // v0.8.22+ M2-7 飞书扩展 (7 tool)
  // 鉴权 (维护者 2026-08-01 拍板):
  //   - approval_list/action: 4 业务角色 + finance (财务流程审批)
  //   - contact_resolve: 4 业务角色 + finance (发通知 / 查通讯录常用)
  //   - task 4 个: 4 业务角色 (任务是个人的, finance 不用)
  xiaoyou_feishu_approval_list:    ["advisor", "leader", "boss", "admin", "finance"],
  xiaoyou_feishu_approval_action:  ["advisor", "leader", "boss", "admin", "finance"],
  xiaoyou_feishu_contact_resolve:  ["advisor", "leader", "boss", "admin", "finance"],
  xiaoyou_feishu_task_create:      ["advisor", "leader", "boss", "admin"],
  xiaoyou_feishu_task_update:      ["advisor", "leader", "boss", "admin"],
  xiaoyou_feishu_task_list:        ["advisor", "leader", "boss", "admin"],
  xiaoyou_feishu_task_complete:    ["advisor", "leader", "boss", "admin"],
  // M2-3 / v0.8.43+: 多轮上下文管理 (Xiaoyou Session)
  // 鉴权: advisor/leader/boss/admin 都能用 (业务对话, 跟 add_communication / journal 一致)
  // finance 排除 (个人业务对话, 跟财务无关)
  xiaoyou_session_create:  ["advisor", "leader", "boss", "admin"],
  xiaoyou_session_list:    ["advisor", "leader", "boss", "admin"],
  xiaoyou_session_archive: ["advisor", "leader", "boss", "admin"],
};

// ============== TypeBox schemas (运行时校验) ==============

/**
 * TypeBox schema (跟 src/lib/xiaoyou/agent-tools.ts 形状一致, 这里用作运行时校验)
 * 约束: 不改 agent-tools.ts 的 schema, 这里是独立的运行时校验 schema
 *  - agent-tools.ts 走 pi-agent-core AgentTool 接口, 用 schema 字段 (不会被执行)
 *  - 这里走 Type.Compile + Check 做真实校验, 失败返 invalid_args
 */
const TOOL_TYPEBOX_SCHEMAS: Record<string, TSchema> = {
  get_stage_advice: Type.Object({
    projectCandidateId: Type.String({ minLength: 1 }),
  }),
  list_calendar_events: Type.Object({
    start: Type.String({ minLength: 1 }),
    end: Type.String({ minLength: 1 }),
    query: Type.Optional(Type.String()),
    pageSize: Type.Optional(Type.Number({ minimum: 1, maximum: 100 })),
  }),
  generate_followup_plan: Type.Object({
    candidateId: Type.String({ minLength: 1 }),
    projectId: Type.String({ minLength: 1 }),
    contractMonths: Type.Optional(Type.Number({ minimum: 1, maximum: 12 })),
    hireDate: Type.Optional(Type.String()),
  }),
  add_communication: Type.Object({
    candidateId: Type.String({ minLength: 1 }),
    content: Type.String({ minLength: 1, maxLength: 4000 }),
    subject: Type.Optional(Type.String({ maxLength: 200 })),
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
      ),
    ),
    direction: Type.Optional(
      Type.Union([Type.Literal("outbound"), Type.Literal("inbound")]),
    ),
  }),
  // M2-6 / v0.8.41+ P1-4 猎头知识库 — TypeBox 校验
  // category enum 走 Type.Union Literal 严格匹配
  // (跟 KNOWLEDGE_CATEGORIES 数组同步, 改 schema 时一起改)
  xiaoyou_knowledge_create: Type.Object({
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
      { description: "知识分类" },
    ),
    title: Type.String({ minLength: 1, maxLength: 200 }),
    content: Type.String({ minLength: 1, maxLength: 50000 }),
    tags: Type.Optional(Type.Array(Type.String({ maxLength: 50 }), { maxItems: 20 })),
    source: Type.Optional(Type.String({ maxLength: 500 })),
    confidence: Type.Optional(Type.Number({ minimum: 0, maximum: 100 })),
    enrichWithWebSearch: Type.Optional(Type.Boolean()),
  }),
  xiaoyou_knowledge_update: Type.Object({
    id: Type.String({ minLength: 1 }),
    changeNote: Type.String({ minLength: 1, maxLength: 500, description: "本次变更备注 (e.g. '更新 2026 Q2 薪酬数据')" }),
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
  xiaoyou_knowledge_list: Type.Object({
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
  xiaoyou_knowledge_get: Type.Object({
    id: Type.String({ minLength: 1 }),
  }),
  xiaoyou_knowledge_search: Type.Object({
    query: Type.String({ minLength: 1, maxLength: 200 }),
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
  xiaoyou_knowledge_delete: Type.Object({
    id: Type.String({ minLength: 1 }),
  }),
  xiaoyou_knowledge_history: Type.Object({
    id: Type.String({ minLength: 1 }),
  }),
  // M2-5 / v0.8.40+: 小有随手记 (5 个 tool) - TypeBox 校验
  // (跟 NOTE_CATEGORIES 数组同步, 改 schema 时一起改)
  xiaoyou_journal_create: Type.Object({
    title: Type.String({ minLength: 1, maxLength: 200 }),
    content: Type.String({ minLength: 1, maxLength: 20000 }),
    category: Type.Union(
      [
        Type.Literal("candidate"),
        Type.Literal("project"),
        Type.Literal("market"),
        Type.Literal("interview"),
        Type.Literal("followup"),
        Type.Literal("general"),
      ],
      { description: "笔记分类 (6 选 1)" },
    ),
    candidateId: Type.Optional(Type.String({ minLength: 1 })),
    projectId: Type.Optional(Type.String({ minLength: 1 })),
    tags: Type.Optional(Type.Array(Type.String({ maxLength: 50 }), { maxItems: 20 })),
    pinned: Type.Optional(Type.Boolean()),
    searchWeb: Type.Optional(Type.Boolean()),
    webSearchQuery: Type.Optional(Type.String({ maxLength: 200 })),
  }),
  xiaoyou_journal_list: Type.Object({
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
      ),
    ),
    candidateId: Type.Optional(Type.String({ minLength: 1 })),
    projectId: Type.Optional(Type.String({ minLength: 1 })),
    pinned: Type.Optional(Type.Boolean()),
    includeDeleted: Type.Optional(Type.Boolean()),
    limit: Type.Optional(Type.Number({ minimum: 1, maximum: 200 })),
    offset: Type.Optional(Type.Number({ minimum: 0 })),
  }),
  xiaoyou_journal_get: Type.Object({
    id: Type.String({ minLength: 1 }),
    includeDeleted: Type.Optional(Type.Boolean()),
  }),
  xiaoyou_journal_update: Type.Object({
    id: Type.String({ minLength: 1 }),
    patch: Type.Object({
      title: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
      content: Type.Optional(Type.String({ minLength: 1, maxLength: 20000 })),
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
        ),
      ),
      tags: Type.Optional(Type.Array(Type.String({ maxLength: 50 }), { maxItems: 20 })),
      pinned: Type.Optional(Type.Boolean()),
      candidateId: Type.Optional(Type.Union([Type.String({ minLength: 1 }), Type.Null()])),
      projectId: Type.Optional(Type.Union([Type.String({ minLength: 1 }), Type.Null()])),
    }),
  }),
  xiaoyou_journal_delete: Type.Object({
    id: Type.String({ minLength: 1 }),
  }),

  // v0.8.22+ M2-7 飞书扩展 7 tool — TypeBox 校验
  // 跟 agent-tools.ts 的 schema 形状一致, 这里做运行时校验
  xiaoyou_feishu_approval_list: Type.Object({
    userId: Type.Optional(Type.String()),
    approvalCode: Type.Optional(Type.String()),
    status: Type.Optional(
      Type.Union([
        Type.Literal("PENDING"),
        Type.Literal("APPROVED"),
        Type.Literal("REJECTED"),
        Type.Literal("CANCELED"),
        Type.Literal("TRANSFERRED"),
      ])
    ),
    page: Type.Optional(Type.Number({ minimum: 1 })),
    pageSize: Type.Optional(Type.Number({ minimum: 1, maximum: 200 })),
  }),
  xiaoyou_feishu_approval_action: Type.Object({
    instanceId: Type.String({ minLength: 1 }),
    action: Type.Union([Type.Literal("approve"), Type.Literal("reject")]),
    comment: Type.Optional(Type.String({ maxLength: 2000 })),
    taskId: Type.Optional(Type.String()),
    node: Type.Optional(Type.String()),
  }),
  xiaoyou_feishu_contact_resolve: Type.Object({
    queries: Type.Array(
      Type.Object({
        type: Type.Union([Type.Literal("open_id"), Type.Literal("email"), Type.Literal("name")]),
        value: Type.String({ minLength: 1 }),
        departmentId: Type.Optional(Type.String()),
      }),
      { minItems: 1, maxItems: 50 }
    ),
  }),
  xiaoyou_feishu_task_create: Type.Object({
    taskListId: Type.String({ minLength: 1 }),
    title: Type.String({ minLength: 1, maxLength: 1000 }),
    description: Type.Optional(Type.String({ maxLength: 10000 })),
    priority: Type.Optional(
      Type.Union([Type.Literal(0), Type.Literal(1), Type.Literal(2), Type.Literal(3)])
    ),
    due: Type.Optional(Type.String()),
    followers: Type.Optional(Type.Array(Type.String())),
    collaborators: Type.Optional(Type.Array(Type.String())),
  }),
  xiaoyou_feishu_task_update: Type.Object({
    taskId: Type.String({ minLength: 1 }),
    title: Type.Optional(Type.String({ minLength: 1, maxLength: 1000 })),
    description: Type.Optional(Type.String({ maxLength: 10000 })),
    priority: Type.Optional(
      Type.Union([Type.Literal(0), Type.Literal(1), Type.Literal(2), Type.Literal(3)])
    ),
    due: Type.Optional(Type.String()),
    followers: Type.Optional(Type.Array(Type.String())),
    collaborators: Type.Optional(Type.Array(Type.String())),
  }),
  xiaoyou_feishu_task_list: Type.Object({
    taskListId: Type.String({ minLength: 1 }),
    status: Type.Optional(
      Type.Union([Type.Literal("todo"), Type.Literal("done"), Type.Literal("archived")])
    ),
    page: Type.Optional(Type.Number({ minimum: 1 })),
    pageSize: Type.Optional(Type.Number({ minimum: 1, maximum: 100 })),
  }),
  xiaoyou_feishu_task_complete: Type.Object({
    taskId: Type.String({ minLength: 1 }),
  }),
  // M2-3 / v0.8.43+: 多轮上下文管理 (3 个 tool) - TypeBox 校验
  xiaoyou_session_create: Type.Object({
    sessionId: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
    title: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
    candidateId: Type.Optional(Type.String({ minLength: 1 })),
    projectId: Type.Optional(Type.String({ minLength: 1 })),
    reuse: Type.Optional(Type.Boolean()),
  }),
  xiaoyou_session_list: Type.Object({
    archived: Type.Optional(Type.Boolean()),
    candidateId: Type.Optional(Type.String({ minLength: 1 })),
    projectId: Type.Optional(Type.String({ minLength: 1 })),
    limit: Type.Optional(Type.Number({ minimum: 1, maximum: 100 })),
  }),
  xiaoyou_session_archive: Type.Object({
    sessionId: Type.String({ minLength: 1 }),
    restore: Type.Optional(Type.Boolean()),
  }),
};

// ============== 校验 helpers ==============

/**
 * TypeBox 运行时校验 — 用 Compile + Check (TypeBox 1.3.8)
 * @returns { ok: true } 或 { ok: false, details: [errors] }
 */
function validateArgsWithTypeBox(
  toolName: string,
  args: any,
): { ok: true; parsed: any } | { ok: false; details: string[] } {
  const schema = TOOL_TYPEBOX_SCHEMAS[toolName];
  if (!schema) {
    // 未知 tool 不在校验范围 (executeTool 内部会返 unknown_tool)
    return { ok: true, parsed: args };
  }

  // args 可能是 string (LLM 返的 JSON) 或 object (已 parse)
  let parsed: any = args;
  if (typeof args === "string") {
    try {
      parsed = JSON.parse(args);
    } catch (e: any) {
      return { ok: false, details: [`args JSON 解析失败: ${e?.message?.slice(0, 100)}`] };
    }
  }
  if (parsed == null || typeof parsed !== "object") {
    return { ok: false, details: ["args 必须是 JSON 对象"] };
  }

  try {
    const validator = Compile(schema);
    if (validator.Check(parsed)) {
      return { ok: true, parsed };
    }
    const errors = validator.Errors(parsed).map((err) => {
      // TypeBox 1.3.8: TValidationError 有 instancePath + schemaPath + message
      const path = err.instancePath || "/";
      return `${path}: ${err.message}`;
    });
    return { ok: false, details: errors.length > 0 ? errors : ["参数校验失败"] };
  } catch (e: any) {
    // TypeBox 编译失败 (schema 自身有问题) — 这是 bug, 不该出现
    console.error("[tool-wrapper] TypeBox 编译失败:", e?.message);
    return { ok: true, parsed };  // 兜底放行, 避免阻塞主流程
  }
}

/**
 * 角色权限校验
 */
function checkRolePermission(
  toolName: string,
  user: User,
): { allowed: true } | { allowed: false; error: "no_permission"; message: string } {
  const allowedRoles = TOOL_ROLE_MATRIX[toolName];
  if (!allowedRoles) {
    return {
      allowed: false,
      error: "no_permission",
      message: `未知 tool: ${toolName}`,
    };
  }
  if (!allowedRoles.includes(user.role)) {
    return {
      allowed: false,
      error: "no_permission",
      message: `角色 ${user.role} 无权使用 ${toolName} (允许: ${allowedRoles.join("/")})`,
    };
  }
  return { allowed: true };
}

/**
 * Workspace 隔离校验 (2026-11-26 收敛到公共守卫)
 *   → src/lib/workspace-guard.ts 的 checkToolWorkspaceIsolation
 *   契约与文案 100% 不变:
 *     - admin: 例外, 可跨 workspace (后台管理)
 *     - 其他: user.workspaceId 必须 == 目标对象 (candidate/project) 的 workspaceId
 *     - list_calendar_events: 不需要 (日历是 user 自己的, 跟 candidate/project 无关)
 *     - 目标不存在 → not_found 404; 不匹配 → no_permission 403
 *
 * @returns { allowed: true } 或 { allowed: false, error, message }
 */
async function checkWorkspaceIsolation(
  toolName: string,
  args: any,
  user: User,
): Promise<{ allowed: true } | { allowed: false; error: "not_found" | "no_permission"; message: string }> {
  return checkToolWorkspaceIsolation(toolName, args, user);
}

// ============== 错误归类 ==============

/**
 * 把 executeTool 返的 {ok:false, error, message} 翻译成标准 SafeToolResult 错误格式
 *
 * 错误映射:
 *   - forbidden → no_permission (403)
 *   - not_found / candidate_not_found / project_not_found → not_found (404)
 *   - missing_args / missing_* / invalid_args_json → invalid_args (400)
 *   - exception + 消息含 LLM 关键词 → llm_unavailable (503, retryable=true)
 *   - exception + 消息含 prisma/Pxxx → db_error (500)
 *   - exception (其他) → internal_error (500)
 *   - unknown_tool → unknown_tool (400)
 */
function classifyHandlerError(
  result: { ok: false; toolName: string; error: string; message: string; latencyMs: number },
): {
  error: "no_permission" | "invalid_args" | "not_found" | "forbidden" | "llm_unavailable" | "db_error" | "unknown_tool" | "session_already_exists" | "internal_error";
  code: 400 | 403 | 404 | 409 | 500 | 503;
  message: string;
  retryable?: boolean;
  trackable: boolean;  // 是否写 ErrorLog
} {
  const { error, message } = result;

  if (error === "forbidden") {
    return { error: "no_permission", code: 403, message, trackable: false };
  }
  if (error === "unknown_tool") {
    return { error: "unknown_tool", code: 400, message, trackable: false };
  }
  if (error === "not_found" || error === "candidate_not_found" || error === "project_not_found") {
    return { error: "not_found", code: 404, message, trackable: false };
  }
  // M2-3 / v0.8.43+: session_already_exists → 409 Conflict (跟 standard 错误码区分)
  // 走 409 + retryable=false (业务冲突, 不重试; 让 LLM 知道该传 reuse=true)
  if (error === "session_already_exists") {
    return { error: "session_already_exists", code: 409, message, trackable: false };
  }
  if (
    error === "missing_args" ||
    error === "missing_project_candidate_id" ||
    error === "missing_candidate_id" ||
    error === "missing_content" ||
    error === "invalid_args_json" ||
    error === "missing_user" ||
    error === "no_user" ||
    error === "invalid_input" ||
    error === "content_too_long"
  ) {
    return { error: "invalid_args", code: 400, message, trackable: false };
  }
  if (error === "exception") {
    // 归类 exception
    const m = String(message || "").toLowerCase();
    const isLLM = m.includes("llm") || m.includes("fetch") || m.includes("econn") || m.includes("timeout") || m.includes("rate") || m.includes("api") || m.includes("openai") || m.includes("minimax");
    const isDB = m.includes("prisma") || m.includes("database") || /p\d{4}/.test(m);  // P2002, P2025, etc.
    if (isLLM) {
      return { error: "llm_unavailable", code: 503, message, retryable: true, trackable: true };
    }
    if (isDB) {
      return { error: "db_error", code: 500, message, trackable: true };
    }
    return { error: "internal_error", code: 500, message, trackable: true };
  }

  // 其他未知错误 (例如 communication 返的 forbidden/no_user 等)
  if (error === "no_user") {
    return { error: "invalid_args", code: 400, message, trackable: false };
  }
  if (error === "forbidden") {
    return { error: "no_permission", code: 403, message, trackable: false };
  }
  // 兜底
  return { error: "internal_error", code: 500, message, trackable: true };
}

// ============== 测试 hook (生产无副作用) ==============

/**
 * 测试用: 替换 executeTool 的底层实现
 * 仅供 tests/xiaoyou/agent-tools.test.mjs 用, 正常业务不要碰
 * @internal
 */
let _executeToolImpl: typeof executeToolOriginal = executeToolOriginal;
export function __setExecuteToolForTest(
  fn: typeof executeToolOriginal | null,
): void {
  _executeToolImpl = fn ?? executeToolOriginal;
}

// ============== 主函数 ==============

/**
 * 统一执行 tool (M1.4 完整版)
 * 流程:
 *   1. TypeBox 校验 args
 *   2. 角色权限校验
 *   3. workspace 隔离校验
 *   4. 调 executeTool (tools.ts) → 归类错误
 *   5. 严重错误 (db_error/llm_unavailable) 走 trackError 写 ErrorLog
 */
export async function executeToolSafe(
  toolName: string,
  args: any,
  ctx: ToolContext,
): Promise<SafeToolResult> {
  const start = Date.now();

  // 0. ctx.user 必填
  if (!ctx?.user?.id) {
    return {
      ok: false,
      toolName,
      error: "no_permission",
      code: 403,
      message: "ctx.user 必填 (M1.4 强制鉴权)",
      latencyMs: Date.now() - start,
    };
  }

  // 1. TypeBox 参数校验
  const v = validateArgsWithTypeBox(toolName, args);
  if (!v.ok) {
    return {
      ok: false,
      toolName,
      error: "invalid_args",
      code: 400,
      message: `参数校验失败: ${v.details.join("; ")}`,
      details: v.details,
      latencyMs: Date.now() - start,
    };
  }
  // 用 parsed args 替换原 args (string → object)
  const finalArgs = v.parsed;

  // 2. 角色权限校验
  const roleCheck = checkRolePermission(toolName, ctx.user);
  if (!roleCheck.allowed) {
    return {
      ok: false,
      toolName,
      error: "no_permission",
      code: 403,
      message: roleCheck.message,
      latencyMs: Date.now() - start,
    };
  }

  // 3. workspace 隔离校验
  let wsCheck: Awaited<ReturnType<typeof checkWorkspaceIsolation>>;
  try {
    wsCheck = await checkWorkspaceIsolation(toolName, finalArgs, ctx.user);
  } catch (e: any) {
    // workspace 校验时 DB 抛错
    const msg = String(e?.message || e);
    const m = msg.toLowerCase();
    const isDB = m.includes("prisma") || m.includes("database") || /p\d{4}/.test(m);
    if (isDB) {
      // 写 ErrorLog
      await trackError(e, {
        source: "api",
        url: `xiaoyou/tool-wrapper/${toolName}`,
        level: "error",
      }).catch(() => {});
      return {
        ok: false,
        toolName,
        error: "db_error",
        code: 500,
        message: `workspace 校验 DB 失败: ${msg.slice(0, 200)}`,
        latencyMs: Date.now() - start,
      };
    }
    // 非 DB 错误, 当 internal_error
    return {
      ok: false,
      toolName,
      error: "internal_error",
      code: 500,
      message: `workspace 校验异常: ${msg.slice(0, 200)}`,
      latencyMs: Date.now() - start,
    };
  }
  if (!wsCheck.allowed) {
    return {
      ok: false,
      toolName,
      error: wsCheck.error,
      code: wsCheck.error === "not_found" ? 404 : 403,
      message: wsCheck.message,
      latencyMs: Date.now() - start,
    };
  }

  // 4. 调 executeTool (handler 链)
  let result: OrigToolResult;
  try {
    result = await _executeToolImpl(toolName, finalArgs, ctx);
  } catch (e: any) {
    // executeTool 理论上不会 throw (handler 内部都 try/catch 了), 兜底
    const msg = String(e?.message || e);
    const m = msg.toLowerCase();
    const isLLM = m.includes("llm") || m.includes("fetch") || m.includes("econn") || m.includes("timeout");
    const isDB = m.includes("prisma") || m.includes("database") || /p\d{4}/.test(m);
    if (isLLM) {
      await trackError(e, { source: "api", url: `xiaoyou/tool/${toolName}`, level: "warn" }).catch(() => {});
      return {
        ok: false,
        toolName,
        error: "llm_unavailable",
        code: 503,
        message: `LLM 调用失败: ${msg.slice(0, 200)}`,
        retryable: true,
        latencyMs: Date.now() - start,
      };
    }
    await trackError(e, { source: "api", url: `xiaoyou/tool/${toolName}`, level: "error" }).catch(() => {});
    return {
      ok: false,
      toolName,
      error: "db_error",
      code: 500,
      message: `执行异常: ${msg.slice(0, 200)}`,
      latencyMs: Date.now() - start,
    };
  }

  // 5. 转标准格式
  if (result.ok) {
    return {
      ok: true,
      toolName: result.toolName,
      data: result.data,
      latencyMs: result.latencyMs,
    };
  }

  // 5.1 错误归类
  const cls = classifyHandlerError(result);
  if (cls.trackable) {
    await trackError(new Error(`${toolName}: ${result.message}`), {
      source: "api",
      url: `xiaoyou/tool/${toolName}`,
      level: cls.error === "llm_unavailable" ? "warn" : "error",
    }).catch(() => {});
  }
  return {
    ok: false,
    toolName,
    error: cls.error,
    code: cls.code,
    message: cls.message,
    retryable: cls.retryable,
    latencyMs: result.latencyMs,
  };
}

// ============== 兼容导出 (给 agent-tools.ts 和 agent.ts 用) ==============

/** 兼容老 executeTool — 内部走 executeToolSafe (保留同名 import 路径) */
export async function executeTool(
  toolName: string,
  args: any,
  ctx: ToolContext,
): Promise<SafeToolResult> {
  return executeToolSafe(toolName, args, ctx);
}

/** 透传原始 ToolResult 类型 (给 convert-to-llm 等用) */
export type { ToolContext, OrigToolResult as ToolResult };
