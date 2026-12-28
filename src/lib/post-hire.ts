// AI Hunter · 工具 #8: 入职后智能跟进 (D1 P1, 2026-07-14)
// post-hire.ts 主入口 (D-12 refactor 阶段 3, 2026-08-18)
//
// 原 2170 行单文件 → 拆 5 文件 (本文件作为 re-export 入口 + 1 个 helper 函数):
//   - post-hire-types.ts    ~350 行 (types + 3 validate)
//   - post-hire-prompts.ts  ~500 行 (3 对 SYSTEM_PROMPT + 2 helper)
//   - post-hire-llm.ts      ~1100 行 (4 LLM 入口 + 通知分发 + 跑批)
//   - post-hire-cards.ts    ~700 行 (6 个 build*Card)
//   - post-hire.ts (本文件) ~250 行 (re-export + checkWorkspaceForCaller + getLlmUsageSnapshot)
//
// **完全向后兼容**: 外部 `import { xxx } from "@/lib/post-hire"` 路径不变, 全部从本文件 re-export
//
// 规格: 7-ai-tools-spec/8-post-hire-followup.md (v1.0)

import { assertWorkspaceByIds } from "@/lib/workspace-guard";
import { prisma } from "./prisma.ts";
import { getUsageSnapshot } from "./llm.ts";
import { type SessionUser, PostHireError } from "./post-hire-types.ts";

// ============== Re-export 全部 (保持外部 import 路径不变) ==============

export * from "./post-hire-types.ts";
export * from "./post-hire-llm.ts";
export * from "./post-hire-cards.ts";
export { decodeArr, normalizeRiskLevel } from "./post-hire-prompts.ts";
// post-hire-prompts.ts 内部 prompt 模板 (SYSTEM_PROMPT_* / *_PROMPT / Llm*Json) 不 export
// 外部不需要直接访问, 走 post-hire-llm.ts 的 LLM 入口

// ============== Workspace 隔离 (D1 #8 v0.8.28 增量) ==============

/**
 * 检查调用方 user 跟 candidate 的 workspace 是否一致
 * - admin 例外 (可跨 workspace, 后台管理)
 * - 其他角色: user.workspaceId 必须 == candidate.workspaceId
 * - 跟 src/lib/xiaoyou/tool-wrapper.ts checkWorkspaceIsolation 行为一致
 * - 没传 sessionUser 时跳过 (单测/脚本场景, 跟 D1 #4 recommend.ts 一致)
 *
 * 业务背景 (跟 D1 #4 / D-3 一致):
 *   - post-hire 业务是"候选人入职后跟进", workspace 隔离 = 候选人 workspaceId 跟 caller 一致
 *   - project.workspaceId 不强制 (D-3 决策: 候选人可跨项目, project.ws 跟 user.ws 不必一致)
 *   - tool-wrapper 层 (M1.4) 已对 4 tool 做 ws 隔离; post-hire.ts 业务函数层补一刀
 *
 * @throws PostHireError workspace_forbidden (403) | workspace_mismatch (403)
 */
export async function checkWorkspaceForCaller(
  sessionUser: SessionUser | undefined,
  candidateWorkspaceId: string,
): Promise<void> {
  // 2026-11-26: 收敛到公共守卫 src/lib/workspace-guard.ts
  await assertWorkspaceByIds(
    sessionUser,
    [{ kind: "candidate", workspaceId: candidateWorkspaceId }],
    (code, message, status) => new PostHireError(code, message, status),
  );
}

// ============== LLM 用量暴露 ==============

/** LLM 用量快照 (全局, 简化处理) */
export function getLlmUsageSnapshot() {
  return getUsageSnapshot();
}
