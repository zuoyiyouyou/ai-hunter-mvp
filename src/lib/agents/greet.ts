// AI Hunter · M5 Day 1: Greet Agent (M4-2) Registry 桥接
//   拍板: 2026-08-19 23:40 维护者
//   模式: 桥接 — 保留原 generateGreetAi 不动, 通过 registry 包一层
//   关联: lib/greet-agent.ts (原 698 行不动)
//
// 设计:
//   1. run() 内部调 generateGreetAi(input)
//   2. 错误透传: GreetAiResult 失败时 { ok: false, error: <code> }, 由 with-agent wrapper 包装
//   3. 入参 schema: zod 跟 GreetAiInput 对齐
//
// 验收:
//   - GET /api/agent/greet 元信息展示
//   - POST /api/agent/greet 走 withAgent,行为跟原 route 一致

import { z } from "zod";
import { registerAgent, type Agent } from "../agent-registry";
import { generateGreetAi } from "../greet-agent";
import type { GreetAiResult } from "../greet-types";

/** Agent 输入 schema (跟 GreetAiInput 对齐) */
const GreetInputSchema = z.object({
  candidateId: z.string({ message: "candidateId 必填" }).min(1, "candidateId 必填"),
  projectId: z.string().optional(),
  editorId: z.string().optional(),
  editedBossText: z.string().max(100).optional(),
  editedInviteText: z.string().max(200).optional(),
  editedJobKeyword: z.string().optional(),
  editedCriteria: z.object({
    age: z.string().optional(),
    degree: z.string().optional(),
    city: z.string().optional(),
    salary: z.string().optional(),
    keywords: z.string().optional(),
  }).optional(),
  source: z.string().optional(),
});

export const greetAgent: Agent<z.infer<typeof GreetInputSchema>, GreetAiResult> = {
  name: "greet",
  description: "LLM 4 维 AI 输出 (邀约话术 + boss 招呼话术 + 候选人分级 + boss-cli 命令) + 人工编辑 + 飞书 P1 卡片 + Communication 审计 (type=ai_greet)。Phase 1 只做话术生成, 不真发。",
  inputSchema: GreetInputSchema,
  maxDurationSec: 180,
  errors: [
    "missing_candidateId",
    "candidate_not_found",
    "project_not_found",
    "llm_failed",
  ],
  async run(input, _ctx): Promise<GreetAiResult> {
    // 桥接到原 generateGreetAi (Phase 1 不传 ctx, 沿用顶层 import)
    const result = await generateGreetAi(input as any);
    return result;
  },
};

registerAgent(greetAgent);
