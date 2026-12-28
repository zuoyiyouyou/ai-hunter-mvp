// AI Hunter · 小有 (Xiaoyou) Copilot Agent 主入口 (v0.7.56+)
// D-12 阶段 3 续: agent.ts 865 行 拆 3 文件 - 3/3 (re-export + kickoffSkillLoad)
//
// AI 同事 chat 主体 — 基于 LLM 上下文回答, 支持 28 个 tool use (跟 agent-tools.ts ALL_AGENT_TOOLS 一致)
//
// 数据流:
//   客户端 chat 入口 → POST /api/xiaoyou/chat (SSE) → xiaoyouStream()
//   → 注入上下文 (system prompt) → LLM (with tools) → tool_calls ?
//   → executeToolSafe() → 调对应 lib → 回填 messages → 再次调 LLM → 最多 5 轮
//   → 最终回复流式 yield
//
// v0.8.22 M1.6 改造:
//   - D-1 修: PUT 路径 (xiaoyouChat) 改为内部调 xiaoyouStream, 共享 pi-agent-core Agent class
//   - D-2 修: max_tokens 1500 → 3500 (老 xiaoyouChat hardcoded)
//   - 决策 1: finance + list_calendar_events 开权限, v0.8.22 合
//
// v2 设计 (维护者 2026-07-28 拍板 P0-B 5-7 天):
//   1. 上下文注入: 当前候选人 + 关联项目 + 最近 5 条沟通 (自动, 不用 tool call)
//   2. 历史消息: DB 持久化 XiaoyouChatMessage 表, 跨 web/飞书共享
//   3. 流式: SSE (text/event-stream)
//   4. 4 tool use: get_stage_advice / list_calendar_events / generate_followup_plan / add_communication
//   5. Tool use 循环: 最多 5 轮, 失败走 fallback (说不确定)
//
// v3 计划 (对标头部系统):
//   1. 飞书双向通道 (HR 在小有发 → 飞书; 飞书发 → 小有)
//   2. 多 tool 协作 (3-5 tool loop)
//   3. Tool 调用结果缓存 (避免重复调 LLM)
//
// 文件拆分 (D-12 阶段 3 续, 2026-08-19):
//   - agent.ts (本文件, ~80 行): re-export 4 函数 + 2 类型 + kickoffSkillLoad (server 启动时 fire-and-forget)
//   - agent-types.ts (~120 行): 7 类型 + SYSTEM_PROMPT_BASE
//   - agent-core.ts (~700 行): 全部业务逻辑 (buildContextBlock + history + chat + stream + 模型配置)
//
// 3 个外部 import 路径完全不变 (向后兼容):
//   - src/app/api/xiaoyou/chat/route.ts: xiaoyouStream + xiaoyouChat + XiaoyouStreamEvent
//   - src/app/api/xiaoyou/history/route.ts: xiaoyouGetHistory + xiaoyouClearHistory
//   - src/lib/xiaoyou/feishu-bridge.ts: xiaoyouStream + XiaoyouContext

// ============== Re-export 全部 (向后兼容) ==============

import {
  type XiaoyouMessage,
  type XiaoyouContext,
  type XiaoyouChatInput,
  type XiaoyouStreamEvent,
} from "./agent-types";

import {
  xiaoyouChat,
  xiaoyouStream,
  xiaoyouClearHistory,
  xiaoyouGetHistory,
} from "./agent-core";

export {
  type XiaoyouMessage,
  type XiaoyouContext,
  type XiaoyouChatInput,
  type XiaoyouStreamEvent,
};

export {
  xiaoyouChat,
  xiaoyouStream,
  xiaoyouClearHistory,
  xiaoyouGetHistory,
};

// ============== Skill 启动加载 (M2-1) ==============
//
// 启动时 fire-and-forget 加载 8 个 skill, 缓存到 skill-init 内部
// 失败不阻塞 (xiaoyouStream 还能用 28 个原生 AgentTool)
//
// 时机:
//   - server 启动 → loadAllSkills() (fire-and-forget)
//   - xiaoyouStream 调 → getActiveSkillTools() (取缓存, 没 init 就返空)
//
// 注意:
//   - 第一次 xiaoyouStream 可能在 loadAllSkills 完成前, 此时 skill tools 为空
//   - 后续 xiaoyouStream 会带上新 tools (但同一个 Agent 实例不会, 是 create 时决定)
//   - 实战: server 启动 1-2s 后才接 chat, loadAllSkills 早就完了
import { loadAllSkills } from "./skill-init.ts";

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
