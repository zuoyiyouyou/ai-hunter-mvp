// AI Hunter · 小有 (Xiaoyou) Skill Init (M2-1 / v0.8.40+)
//
// 职责: agent 启动时统一初始化 skills
//   1. 调 skill-loader.listSkills() 加载所有 SKILL.md
//   2. 调 skill-tool.registerAllSkills() 包装成 AgentTool
//   3. 调 skill-tool.buildSkillPromptBlock() 生成 system prompt 描述块
//
// 数据流:
//   agent.ts 启动 → loadAllSkills() → 返回 { tools, promptBlock }
//   xiaoyouStream() 调 → getActiveSkillTools() → 给 Agent 注册
//   xiaoyouStream() 调 → buildSkillsSystemPrompt() → 拼到 systemPrompt
//
// 复用:
//   - skill-loader.ts: SkillDefinition
//   - skill-tool.ts: registerAllSkills, buildSkillPromptBlock
//   - skill-registry.ts: 鉴权在 registerSkill 内部已完成

import { listSkills as _listSkills, refreshSkillCache as _refreshCache } from "./skill-loader";
import {
  registerAllSkills as _registerAll,
  getAllSkillTools,
  buildSkillPromptBlock,
  listRegisteredSkillNames,
  listRegisteredSkills,
  clearSkillToolRegistry,
} from "./skill-tool";
import { listAllSkills as _listRegistry, listSkillsForRole } from "./skill-registry";
import type { AgentTool } from "@earendil-works/pi-agent-core";

// ============== 状态 ==============
//
// 挂在 globalThis 上: Next 多 route bundle 可能各自加载一份模块,
// admin 导入/启停/删除 skill 后调用 refreshSkills(), 需要让 chat 路由里的 skill-init 立即失效重建。

type SkillInitState = {
  initialized: boolean;
  tools: AgentTool[];
  promptBlock: string;
};
const _skillInitGlobal = globalThis as any;
const _state: SkillInitState =
  _skillInitGlobal.__AIHUNTER_SKILL_INIT_STATE__ ||
  (_skillInitGlobal.__AIHUNTER_SKILL_INIT_STATE__ = {
    initialized: false,
    tools: [],
    promptBlock: "",
  });

/** 缓存: 首次调 loadAllSkills 后, 后续直接用, 不重复 load */
let _initialized = false;
let _tools: AgentTool[] = [];
let _promptBlock: string = "";

/** 同步内存镜像 ↔ 共享状态 */
function syncFromState(): void {
  _initialized = _state.initialized;
  _tools = _state.tools;
  _promptBlock = _state.promptBlock;
}
function syncToState(): void {
  _state.initialized = _initialized;
  _state.tools = _tools;
  _state.promptBlock = _promptBlock;
}
syncFromState();

/** 初始化结果 */
export interface SkillInitResult {
  /** 注册的 AgentTool 列表 (跟 ALL_AGENT_TOOLS 一起喂给 Agent) */
  tools: AgentTool[];
  /** 拼到 system prompt 的描述块 (空 = 加载失败) */
  promptBlock: string;
  /** 加载的 skill 数量 */
  count: number;
  /** 加载的 skill 名字列表 (调试用) */
  names: string[];
  /** 加载耗时 ms */
  loadMs: number;
  /** 错误信息 (非致命, agent 仍能跑, 只是少了 skill) */
  error?: string;
}

// ============== 主 API ==============

/**
 * 加载 + 注册所有 skill (一次性, 后续 cache)
 * 失败不抛, 返 { tools: [], promptBlock: "" } 让 agent 继续跑
 *
 * @param forceRefresh 强制重新加载 (例: dev 模式改了 SKILL.md)
 */
export async function loadAllSkills(forceRefresh = false): Promise<SkillInitResult> {
  const start = Date.now();
  syncFromState();
  if (_initialized && !forceRefresh) {
    return {
      tools: _tools,
      promptBlock: _promptBlock,
      count: _tools.length,
      names: listRegisteredSkillNames(),
      loadMs: 0,
    };
  }
  try {
    const defs = await _listSkills();
    // 重建前清空旧注册表, 避免停用/删除的 skill 工具残留
    clearSkillToolRegistry();
    const tools = _registerAll(defs);
    _tools = tools;
    _promptBlock = buildSkillPromptBlock();
    _initialized = true;
    syncToState();
    return {
      tools: _tools,
      promptBlock: _promptBlock,
      count: _tools.length,
      names: listRegisteredSkillNames(),
      loadMs: Date.now() - start,
    };
  } catch (e: any) {
    // 加载失败不致命, agent 继续跑 (只是少了 skill)
    const msg = e?.message || String(e);
    console.error(`[skill-init] loadAllSkills failed: ${msg}`);
    return {
      tools: [],
      promptBlock: "",
      count: 0,
      names: [],
      loadMs: Date.now() - start,
      error: msg,
    };
  }
}

/**
 * 取当前已激活的 skill tools
 * 如果还没 init, 同步返空 (xiaoyouStream 调时可能还没 init)
 */
export function getActiveSkillTools(): AgentTool[] {
  syncFromState();
  if (!_initialized) return [];
  return getAllSkillTools();
}

/**
 * 取 system prompt 描述块
 */
export function buildSkillsSystemPrompt(): string {
  syncFromState();
  if (!_initialized) return "";
  return _promptBlock;
}

/**
 * 是否已初始化
 */
export function isSkillsLoaded(): boolean {
  syncFromState();
  return _initialized;
}

/**
 * 强制刷新 (开发时改 SKILL.md 后, 或 admin 导入/启停/删除导入 skill 后, 不重启 server 立即生效)
 * 1. 清空 skill-loader 缓存
 * 2. 重置 init 状态 + 清空已注册工具
 * 3. 重新加载全部 skill 并重建 prompt 块
 */
export async function refreshSkills(): Promise<SkillInitResult> {
  _initialized = false;
  _tools = [];
  _promptBlock = "";
  syncToState();
  clearSkillToolRegistry();
  await _refreshCache();
  return loadAllSkills();
}

/**
 * 取注册表里的所有 skill 名 (不实际 load SKILL.md)
 * 给 system prompt 生成 / UI 列表展示
 */
export function getRegistrySkillNames(): string[] {
  return _listRegistry().map((s) => s.name);
}

/**
 * 按 user 角色过滤可见 skill
 * 给 UI 端展示
 */
export function getVisibleSkillsForUser(userRole: string, workspaceId?: string | null) {
  return listSkillsForRole(userRole as any, workspaceId);
}

// ============== 测试用 ==============

/** 重置 init 状态 (测试用) */
export function _resetInitForTest(): void {
  _initialized = false;
  _tools = [];
  _promptBlock = "";
  syncToState();
}
