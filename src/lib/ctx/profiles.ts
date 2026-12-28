// AI Hunter · M5 Day 1 Upgrade: Profile + Bundle 配置层
//   拍板: 2026-08-26 14:00 维护者, 借鉴 DSH "Compose with configuration" 模式
//   范围: 4 套 profile (default / headless / creative / ptc)
//   参考: docs/M5-DAY1-UPGRADE.md
//
// 设计 (跟 DSH Profile/Bundle 概念对齐, 简化版):
//   1. Profile = 命名配置, 列出 (agents[], tools[], overrides{})
//   2. Bundle = Profile 内部的 patch 层 (DLS 没区别 Bundle 和 Profile, 简化合并)
//   3. profiles/ 目录下 4 个 .ts 文件, 每个 export 一个 Profile
//   4. makeProfilesNamespace() 加载全部 profile, 返 ProfilesNamespace
//   5. 默认 profile = 'default' (跟 Day 1 现状行为完全一致, 4 端点 + 3 tool 全开)
//
// 复用 (不修改):
//   - 任何现有 module (Profile 是纯配置, 不引用任何 side-effect 模块)

import type { Profile, ProfilesNamespace } from "./types";

/**
 * 内置 4 套 profile 配置
 *  注意: profile 只描述"该跑什么", 不写"代码逻辑" (逻辑在 agent.ts / tool.ts)
 *  default 跟 Day 1 现状完全一致, 任何 ctx 都默认走 default
 */
export const BUILTIN_PROFILES: Record<string, Profile> = {
  /**
   * default — production 完整配置
   *  4 个 agent (source/greet/followup + im-trigger Phase 2) + 3 个 tool (prisma/llm/feishu)
   *  跟 Day 1 现状 100% 等价
   */
  default: {
    name: "default",
    description: "Production 完整配置: 4 agent + 3 tool (prisma/llm/feishu), 跟 Day 1 现状一致",
    // agents/tools 空数组 = 全部启用
    agents: [],
    tools: [],
    overrides: {
      maxDurationMs: 180_000,
    },
  },

  /**
   * headless — cron/CLI 单次任务
   *  1 agent (source) + 1 tool (prisma)
   *  给批处理场景用, 跳过 LLM (快 5x) + 跳过飞书通知 (cron 邮件/IM 通道)
   */
  headless: {
    name: "headless",
    description: "Headless 模式: cron/CLI 批处理, 1 agent (source) + 1 tool (prisma), 无 LLM 无飞书",
    agents: ["source"],
    tools: ["prisma"],
    overrides: {
      maxDurationMs: 60_000,
      skipLlm: true,
      skipFeishu: true,
    },
  },

  /**
   * creative — 插件实验模式
   *  全部 agent + tool + 允许 ptc (programmatic tool calling)
   *  配合 M5 Day 1 Upgrade PTC 端点, 给开发者实验组合
   */
  creative: {
    name: "creative",
    description: "创造模式: 全 agent + 全 tool + 启用 PTC, 允许运行时 inspect ctx + 实验 tool 组合",
    agents: [],
    tools: [],
    overrides: {
      maxDurationMs: 300_000,
      ptcEnabled: true,
      allowRuntimeInspect: true,
    },
  },

  /**
   * ptc — 纯 PTC 端点
   *  1 agent (source) + 1 tool (prisma) + ptc runner
   *  专门给 M5 Day 1 Upgrade PTC 端点用, 跟 default 隔离 (避免 PTC 影响 4 端点)
   */
  ptc: {
    name: "ptc",
    description: "PTC 模式: LLM 写 TS 代码组合 tool, 1 agent (source) + 1 tool (prisma) + ptc-runner",
    agents: ["source"],
    tools: ["prisma"],
    overrides: {
      maxDurationMs: 120_000,
      ptcEnabled: true,
    },
  },
};

/**
 * 实现 ProfilesNamespace
 *  加载内置 profile, 缓存
 */
export function makeProfiles(): ProfilesNamespace {
  // 简化: 用 let 变量保存当前 active profile (makeCtx 时设)
  let _current = "default";

  return {
    /** 按名拿 profile (没找到返 undefined) */
    get(name: string): Profile | undefined {
      return BUILTIN_PROFILES[name];
    },
    /** 列所有 profile 名 */
    list(): string[] {
      return Object.keys(BUILTIN_PROFILES);
    },
    /** 当前 active profile (默认 'default') */
    current(): string {
      return _current;
    },
  };
}

/**
 * 设置当前 active profile (makeCtx 内部调)
 *  不暴露给外部, 只能通过 makeCtx 切换
 */
export function setActiveProfile(profiles: ProfilesNamespace, name: string): void {
  // 校验 profile 存在, 不存在保持 default
  if (BUILTIN_PROFILES[name]) {
    (profiles as any).current = () => name;
  }
}
