// AI Hunter · 小有 (Xiaoyou) Skill Tool Wrapper (M2-1 / v0.8.40+)
//
// 职责: 把 SKILL.md 定义的 skill 包装成 pi-agent-core AgentTool
// 跟 src/lib/xiaoyou/agent-tools.ts 4 个 HR tool 一致的设计:
//   - TypeBox schema (从 skill 的 "allowed-tools" 或入口文件推断)
//   - 走 executeToolSafe 风格的鉴权 + 错误归类
//   - 调 skill 自己的 index.mjs (走 child_process 或动态 import)
//
// 数据流:
//   LLM (tool_call skill:xxx) → AgentTool.execute() → executeSkillSafe()
//     → 鉴权 (isAuthorized) → rate limit (checkRateLimit)
//     → 调 skill 入口 (index.mjs) 传 args
//     → 错误归类 → 返 SafeToolResult
//
// 暴露:
//   - registerSkill(def: SkillDefinition): void
//   - getSkillTool(name): AgentTool | null
//   - executeSkill(name, args, ctx): Promise<SafeToolResult>
//   - listRegisteredSkills(): SkillDefinition[]
//   - registerAllSkills(defs): void (批量)
//
// 复用:
//   - src/lib/xiaoyou/skill-loader.ts: SkillDefinition
//   - src/lib/xiaoyou/skill-registry.ts: 鉴权 + rate limit
//   - src/lib/xiaoyou/tool-wrapper.ts: SafeToolResult + 错误码

import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join, basename } from "node:path";

import { type SkillDefinition } from "./skill-loader";
import { type SafeToolResult, type ToolContext } from "./tool-wrapper";
import { getToolContext } from "./tool-context-store";
import { getSkillMeta, isAuthorized, checkRateLimit, listAllSkills, type SkillMeta } from "./skill-registry";
import { listImportedSkillFiles, readImportedSkillFile } from "../skills/reader";
import type { User } from "../data";

const execFileAsync = promisify(execFile);

// ============== 类型 ==============

/** skill 工具的输入参数 (动态生成) */
export interface SkillToolParams {
  /** 调用的 action (例: send / list / create) */
  action: string;
  /** action 的参数 (key-value, 传给 skill index.mjs) */
  params?: Record<string, any>;
}

/** skill 工具的执行结果 (内部) */
export interface SkillExecResult {
  ok: boolean;
  data?: any;
  error?: string;
  message?: string;
  latencyMs: number;
}

// ============== Registry of registered skill tools ==============
//
// 挂在 globalThis 上: Next 下不同 route bundle 可能是不同模块实例,
// admin 导入/启停/删除后调用 refreshSkills() 需要让 chat 路由立即看到最新注册表。
type SkillToolRegistryState = {
  tools: Map<string, AgentTool>;
  defs: Map<string, SkillDefinition>;
};
const _skillToolRegistryGlobal = globalThis as any;
const _skillToolRegistryState: SkillToolRegistryState =
  _skillToolRegistryGlobal.__AIHUNTER_SKILL_TOOL_REGISTRY__ ||
  (_skillToolRegistryGlobal.__AIHUNTER_SKILL_TOOL_REGISTRY__ = {
    tools: new Map<string, AgentTool>(),
    defs: new Map<string, SkillDefinition>(),
  });

/** 内部: skill → AgentTool 映射 */
const toolRegistry: Map<string, AgentTool> = _skillToolRegistryState.tools;

/** 内部: skill → SkillDefinition 映射 */
const defRegistry: Map<string, SkillDefinition> = _skillToolRegistryState.defs;

// ============== 导入 skill 只读判定 / 执行 ==============

/**
 * 是否导入 skill (只读文本, 绝不执行脚本)
 * 判定: 来自导入目录 || meta.category === "imported" || 无 entry (动态 meta entry 为空)
 */
function isImportedSkillDefinition(def: SkillDefinition, meta: SkillMeta | null): boolean {
  return def.imported === true || meta?.category === "imported" || !meta?.entry;
}

/**
 * 导入 skill 只读执行: 返回 SKILL.md 正文 + 参考文件名, 或按 file 读取参考文件
 * 不碰 child_process / 动态 import。
 */
function runImportedSkillRead(
  def: SkillDefinition,
  p: { action?: string; file?: string } | undefined,
): SkillExecResult {
  const start = Date.now();
  const name = def.name;
  let files: string[] = [];
  try {
    files = listImportedSkillFiles(name).filter((f) => f !== "SKILL.md");
  } catch {
    files = [];
  }

  if (p?.file) {
    const r = readImportedSkillFile(name, p.file);
    if (!r.ok) {
      const errKind =
        r.code === "not_found" ? "not_found" : r.code === "invalid_args" ? "invalid_args" : "exception";
      return { ok: false, error: errKind, message: r.message, latencyMs: Date.now() - start };
    }
    return {
      ok: true,
      data: {
        skill: name,
        description: def.description,
        file: r.file,
        content: r.content,
        files: r.files,
      },
      latencyMs: Date.now() - start,
    };
  }

  if (p?.action === "list") {
    return {
      ok: true,
      data: { skill: name, description: def.description, files },
      latencyMs: Date.now() - start,
    };
  }

  return {
    ok: true,
    data: {
      skill: name,
      description: def.description,
      content: def.body,
      files,
      hint: files.length > 0 ? "可传 file 参数读取参考文件" : "此 skill 无参考文件",
    },
    latencyMs: Date.now() - start,
  };
}

// ============== 错误归类 ==============

/**
 * 把 skill 执行错误归类到 SafeToolResult 错误格式
 * 跟 tool-wrapper.classifyHandlerError 思路一致
 */
type SkillErrorKind = "no_permission" | "invalid_args" | "not_found" | "forbidden" | "llm_unavailable" | "db_error" | "unknown_tool" | "internal_error";
function classifySkillError(err: { error: string; message: string }): {
  error: SkillErrorKind;
  code: 400 | 403 | 404 | 500 | 503;
  retryable: boolean;
  trackable: boolean;
} {
  const m = String(err.message || "").toLowerCase();
  if (err.error === "no_permission" || err.error === "forbidden") {
    return { error: "no_permission", code: 403, retryable: false, trackable: false };
  }
  if (err.error === "rate_limited") {
    return { error: "no_permission", code: 403, retryable: true, trackable: false };
  }
  if (err.error === "network_error") {
    return { error: "llm_unavailable", code: 503, retryable: true, trackable: true };
  }
  if (err.error === "not_found") {
    return { error: "not_found", code: 404, retryable: false, trackable: false };
  }
  if (err.error === "invalid_args" || err.error === "missing_args" || err.error === "missing_action") {
    return { error: "invalid_args", code: 400, retryable: false, trackable: false };
  }
  // exception: 看消息归类
  if (err.error === "exception") {
    const isNetwork = m.includes("timeout") || m.includes("econn") || m.includes("fetch") || m.includes("rate") || m.includes("network") || m.includes("abort") || m.includes("econnrefused") || m.includes("enotfound");
    const isPermission = m.includes("permission") || m.includes("forbidden") || m.includes("unauthorized") || m.includes("401") || m.includes("403");
    if (isNetwork) {
      return { error: "llm_unavailable", code: 503, retryable: true, trackable: true };
    }
    if (isPermission) {
      return { error: "no_permission", code: 403, retryable: false, trackable: false };
    }
    return { error: "internal_error", code: 500, retryable: false, trackable: true };
  }
  return { error: "internal_error", code: 500, retryable: false, trackable: true };
}

// ============== Skill 调用 ==============

/**
 * 调 skill 的 index.mjs (通过 child_process fork)
 * 走 stdin/stdout JSON 协议, 不依赖 npm 包
 *
 * 协议:
 *   进程从 stdin 读 JSON: { action, params, ctx }
 *   进程向 stdout 写 JSON: { ok, data?, error?, message?, latencyMs }
 *   进程退出码: 0 = 正常 (含业务错误), 1 = 进程异常
 *
 * @param skillDir skill 目录绝对路径
 * @param entry 入口文件名 (例: index.mjs)
 * @param action 调用的 action
 * @param params action 参数
 * @param ctx 上下文 (user/ws)
 * @param timeoutMs 超时 (默认 30s)
 */
async function callSkillProcess(
  skillDir: string,
  entry: string,
  action: string,
  params: Record<string, any> | undefined,
  ctx: { userId?: string; workspaceId?: string; role?: string },
  timeoutMs = 30_000,
): Promise<SkillExecResult> {
  const start = Date.now();
  const scriptPath = join(skillDir, entry);

  try {
    const { stdout, stderr } = await execFileAsync(
      "node",
      [scriptPath, JSON.stringify({ action, params: params || {}, ctx })],
      {
        timeout: timeoutMs,
        maxBuffer: 10 * 1024 * 1024,  // 10MB (skill 可能返大数据)
        cwd: skillDir,
        env: {
          ...process.env,
          // 给 skill 一些有用的环境变量
          SKILL_DIR: skillDir,
          SKILL_NAME: basename(skillDir),
        },
      },
    );
    if (stderr && stderr.trim().length > 0) {
      // 子进程写了 stderr, 一般是日志/debug, 不视为错误
      console.error(`[skill-tool] ${basename(skillDir)} stderr: ${stderr.slice(0, 500)}`);
    }
    if (!stdout || !stdout.trim()) {
      return {
        ok: false,
        error: "exception",
        message: "skill 进程没输出",
        latencyMs: Date.now() - start,
      };
    }
    let parsed: any;
    try {
      parsed = JSON.parse(stdout.trim());
    } catch (e: any) {
      return {
        ok: false,
        error: "exception",
        message: `skill 进程输出非 JSON: ${stdout.slice(0, 200)}`,
        latencyMs: Date.now() - start,
      };
    }
    return {
      ok: parsed.ok === true,
      data: parsed.data,
      error: parsed.error,
      message: parsed.message,
      latencyMs: Date.now() - start,
    };
  } catch (e: any) {
    // execFile 抛错
    if (e?.killed) {
      return { ok: false, error: "exception", message: `skill 超时 (${timeoutMs}ms)`, latencyMs: Date.now() - start };
    }
    if (e?.code === "ENOENT") {
      return { ok: false, error: "not_found", message: `skill 入口文件不存在: ${scriptPath}`, latencyMs: Date.now() - start };
    }
    const msg = String(e?.stderr || e?.message || e);
    return { ok: false, error: "exception", message: msg.slice(0, 500), latencyMs: Date.now() - start };
  }
}

// ============== 主 API ==============

/**
 * 注册一个 skill 为 AgentTool
 * 同时检查鉴权 + rate limit
 */
export function registerSkill(def: SkillDefinition): AgentTool {
  const name = def.name;
  const meta = getSkillMeta(name);

  // AgentTool.name 用 "skill:<name>" 避免跟 4 HR tool 重名
  const toolName = `skill:${name}`;
  const readOnly = isImportedSkillDefinition(def, meta);

  // 参数 schema:
  //   - 内置 skill: action 必填, params 可选 object (保持不变)
  //   - 导入 skill: action / file 均可选 (只读文本, 无需 action)
  const schema = readOnly
    ? Type.Object({
        action: Type.Optional(
          Type.String({ description: "可选: list 仅列出参考文件; 其他/省略 = 读取 SKILL.md 正文" }),
        ),
        file: Type.Optional(
          Type.String({ description: "可选: 参考文件相对路径 (例: references/guide.md), 传入则读取该文件" }),
        ),
      })
    : Type.Object({
        action: Type.String({ minLength: 1, description: "Skill action 名 (例: send / list / create)" }),
        params: Type.Optional(Type.Record(Type.String(), Type.Any(), { description: "action 参数" })),
      });

  const tool: AgentTool = {
    name: toolName,
    label: `Skill: ${name}`,
    description: readOnly
      ? [
          `[Skill] ${def.description}`,
          meta ? `类别: ${meta.category} | 风险: ${meta.riskLevel}` : "",
          "只读 skill（不执行包内脚本）：可直接调用读取 SKILL.md 正文；传 { file } 读取参考文件；传 { action: \"list\" } 仅列出参考文件",
        ].filter(Boolean).join("\n")
      : [
          `[Skill] ${def.description}`,
          meta ? `类别: ${meta.category} | 风险: ${meta.riskLevel}` : "",
          `使用: 调时给 action 必填, params 可选 (action 取值和参数 schema 见 SKILL.md body)`,
        ].filter(Boolean).join("\n"),
    parameters: schema,
    execute: async (toolCallId, params, signal) => {
      // 1. ctx 必填
      const ctx: ToolContext = getToolContext();
      if (!ctx?.user?.id) {
        return skillResultToAgent({
          ok: false,
          toolName,
          error: "no_permission",
          code: 403,
          message: "ctx.user 必填 (M2-1 skill 鉴权)",
          latencyMs: 0,
        });
      }

      // 2. 鉴权
      const userWsId = (ctx.user as any).workspaceId || (ctx as any).workspaceId || null;
      if (!isAuthorized(name, ctx.user.role, userWsId)) {
        return skillResultToAgent({
          ok: false,
          toolName,
          error: "no_permission",
          code: 403,
          message: `角色 ${ctx.user.role} 无权调用 skill ${name} (workspace: ${userWsId || "未指定"})`,
          latencyMs: 0,
        });
      }

      // 3. rate limit
      if (!checkRateLimit(name, ctx.user.id)) {
        return skillResultToAgent({
          ok: false,
          toolName,
          error: "no_permission",
          code: 403,
          message: `rate limit 超限: ${name} (1min 内超过配置上限)`,
          retryable: true,
          latencyMs: 0,
        });
      }

      // 4. 导入 skill: 只读返回文本, 绝不走 child_process / 动态 import
      if (readOnly) {
        const readExec = runImportedSkillRead(def, (params || {}) as { action?: string; file?: string });
        if (readExec.ok) {
          return skillResultToAgent({
            ok: true,
            toolName,
            data: readExec.data,
            latencyMs: readExec.latencyMs,
          });
        }
        const readCls = classifySkillError({
          error: readExec.error || "exception",
          message: readExec.message || "读取 skill 失败",
        });
        return skillResultToAgent({
          ok: false,
          toolName,
          error: readCls.error,
          code: readCls.code,
          message: readExec.message || "读取 skill 失败",
          latencyMs: readExec.latencyMs,
          ...(readCls.retryable ? { retryable: true } : {}),
          details: { skillError: readExec.error },
        });
      }

      // 5. 解析参数
      const p = params as { action: string; params?: Record<string, any> };
      if (!p?.action || typeof p.action !== "string") {
        return skillResultToAgent({
          ok: false,
          toolName,
          error: "invalid_args",
          code: 400,
          message: "action 必填且是非空字符串",
          latencyMs: 0,
        });
      }

      // 6. 调 skill 进程
      const exec = await callSkillProcess(
        def.dir,
        meta?.entry || "index.mjs",
        p.action,
        p.params,
        {
          userId: ctx.user.id,
          workspaceId: userWsId,
          role: ctx.user.role,
        },
      );

      // 6. 转 SafeToolResult
      if (exec.ok) {
        return skillResultToAgent({
          ok: true,
          toolName,
          data: exec.data,
          latencyMs: exec.latencyMs,
        });
      }
      const cls = classifySkillError({ error: exec.error || "exception", message: exec.message || "skill 调用失败" });
      const result: SafeToolResult = {
        ok: false,
        toolName,
        error: cls.error,
        code: cls.code,
        message: exec.message || "skill 调用失败",
        latencyMs: exec.latencyMs,
        ...(cls.retryable ? { retryable: true } : {}),
        details: { skillError: exec.error },
      };
      return skillResultToAgent(result);
    },
  };

  toolRegistry.set(name, tool);
  defRegistry.set(name, def);
  return tool;
}

/**
 * 取已注册的 AgentTool
 */
export function getSkillTool(name: string): AgentTool | null {
  return toolRegistry.get(name) || null;
}

/**
 * 取所有已注册的 AgentTool
 */
export function getAllSkillTools(): AgentTool[] {
  return Array.from(toolRegistry.values());
}

/**
 * 取所有已注册的 skill 名字
 */
export function listRegisteredSkillNames(): string[] {
  return Array.from(toolRegistry.keys()).sort();
}

/**
 * 批量注册
 */
export function registerAllSkills(defs: SkillDefinition[]): AgentTool[] {
  const tools: AgentTool[] = [];
  for (const def of defs) {
    // v0.8.40+ M2-1: 只接 SKILL_REGISTRY 白名单(8 个项目 skill),其他全局 skill 跳过
    // 避免误加载 ~/.ai-hunter/skills/ 全局 100+ skill 进 LLM tool list
    if (!getSkillMeta(def.name)) continue;
    tools.push(registerSkill(def));
  }
  return tools;
}

/**
 * 取已注册的 skill 完整定义
 */
export function listRegisteredSkills(): SkillDefinition[] {
  return Array.from(defRegistry.values());
}

/**
 * 取已注册的 skill 名字 + 描述 (注入到 system prompt)
 * 按 registry 中已注册顺序, 输出精简描述
 */
export function buildSkillPromptBlock(): string {
  const defs = listRegisteredSkills();
  if (defs.length === 0) return "";

  // 按 category 分组
  const byCategory: Record<string, SkillDefinition[]> = {};
  for (const def of defs) {
    const meta = getSkillMeta(def.name);
    const cat = meta?.category || "other";
    if (!byCategory[cat]) byCategory[cat] = [];
    byCategory[cat].push(def);
  }

  const lines: string[] = ["**可用 skills (M2-1 新增)**:"];
  const catOrder = ["notification", "calendar", "email", "contact", "search", "devops", "monitoring", "task", "imported"];
  for (const cat of catOrder) {
    const skills = byCategory[cat];
    if (!skills || skills.length === 0) continue;
    const catName: Record<string, string> = {
      notification: "通知",
      calendar: "日历",
      email: "邮件",
      contact: "通讯录",
      search: "搜索",
      devops: "开发工具",
      monitoring: "监控",
      task: "任务",
      imported: "导入 skills",
    };
    lines.push(`\n[${catName[cat] || cat}]`);
    for (const s of skills) {
      // 描述截断 (避免 system prompt 过长)
      const desc = s.description.length > 80 ? s.description.slice(0, 80) + "..." : s.description;
      lines.push(`- **skill:${s.name}** — ${desc}`);
    }
  }
  const hasImported = defs.some((d) => getSkillMeta(d.name)?.category === "imported");
  lines.push(
    `\n调用: 传 { action, params }, 详细参数见 SKILL.md body。` +
      (hasImported ? ` 导入 skill 为只读文本: 可直接调用读取正文, 传 { file } 读取参考文件。` : ""),
  );
  return lines.join("\n");
}

// ============== ToolContext 注入复用 ==============
// 跟 agent-tools.ts 一致, 由 xiaoyouStream 调 setToolContext 注入

// ============== 内部 helper ==============

/** SafeToolResult → pi-agent-core AgentToolResult */
function skillResultToAgent(result: SafeToolResult): {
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
  const errPayload = {
    error: result.error,
    code: result.code,
    message: result.message,
    retryable: result.retryable,
  };
  return {
    content: [{ type: "text", text: JSON.stringify(errPayload) }],
    details: result,
  };
}

// ============== 调试 ==============

/** 清空已注册 skill 工具 (refresh 时重建用) */
export function clearSkillToolRegistry(): void {
  toolRegistry.clear();
  defRegistry.clear();
}

/** 清注册表 (测试用) */
export function _clearRegistryForTest(): void {
  clearSkillToolRegistry();
}

/** 直接调 skill (不走 AgentTool 层, 给 e2e 用) */
export async function executeSkill(
  name: string,
  args: { action: string; params?: Record<string, any> },
  ctx: { user: { id: string; role: User["role"]; workspaceId?: string | null } },
): Promise<SafeToolResult> {
  const start = Date.now();
  const def = defRegistry.get(name);
  if (!def) {
    return {
      ok: false,
      toolName: `skill:${name}`,
      error: "not_found" as any,
      code: 404,
      message: `skill ${name} 未注册, 请先调 registerSkill()`,
      latencyMs: Date.now() - start,
    };
  }
  const meta = getSkillMeta(name);
  if (!meta) {
    return {
      ok: false,
      toolName: `skill:${name}`,
      error: "not_found" as any,
      code: 404,
      message: `skill ${name} 不在 SKILL_REGISTRY 中`,
      latencyMs: Date.now() - start,
    };
  }

  if (!isAuthorized(name, ctx.user.role, ctx.user.workspaceId)) {
    return {
      ok: false,
      toolName: `skill:${name}`,
      error: "no_permission" as any,
      code: 403,
      message: `角色 ${ctx.user.role} 无权调用 skill ${name}`,
      latencyMs: Date.now() - start,
    };
  }
  if (!checkRateLimit(name, ctx.user.id)) {
    return {
      ok: false,
      toolName: `skill:${name}`,
      error: "no_permission" as any,
      code: 403,
      message: `rate limit 超限`,
      retryable: true,
      latencyMs: Date.now() - start,
    };
  }

  // 导入 skill: 只读文本, 不执行脚本
  if (isImportedSkillDefinition(def, meta)) {
    const readExec = runImportedSkillRead(def, args as any);
    if (readExec.ok) {
      return {
        ok: true,
        toolName: `skill:${name}`,
        data: readExec.data,
        latencyMs: readExec.latencyMs,
      };
    }
    const readCls = classifySkillError({
      error: readExec.error || "exception",
      message: readExec.message || "读取 skill 失败",
    });
    return {
      ok: false,
      toolName: `skill:${name}`,
      error: readCls.error,
      code: readCls.code,
      message: readExec.message || "读取 skill 失败",
      latencyMs: readExec.latencyMs,
      ...(readCls.retryable ? { retryable: true } : {}),
      details: { skillError: readExec.error },
    };
  }

  const exec = await callSkillProcess(
    def.dir,
    meta.entry,
    args.action,
    args.params,
    {
      userId: ctx.user.id,
      workspaceId: ctx.user.workspaceId || undefined,
      role: ctx.user.role,
    },
  );

  if (exec.ok) {
    return {
      ok: true,
      toolName: `skill:${name}`,
      data: exec.data,
      latencyMs: exec.latencyMs,
    };
  }
  const cls = classifySkillError({ error: exec.error || "exception", message: exec.message || "skill 调用失败" });
  return {
    ok: false,
    toolName: `skill:${name}`,
    error: cls.error,
    code: cls.code,
    message: exec.message || "skill 调用失败",
    latencyMs: exec.latencyMs,
    ...(cls.retryable ? { retryable: true } : {}),
    details: { skillError: exec.error },
  };
}

// 让 listAllSkills 暴露给 system prompt 生成
export { listAllSkills };
