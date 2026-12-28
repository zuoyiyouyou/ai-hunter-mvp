// AI Hunter · M5 Day 1: Followup Agent (M4-3) Registry 桥接
//   拍板: 2026-08-19 23:40 维护者
//   模式: 桥接 — 保留原 generateFollowupAi 不动, 通过 registry 包一层
//   关联: lib/chatlist-agent.ts (原 698 行不动)
//
// 设计:
//   1. run() 内部调 generateFollowupAi(input)
//   2. 错误透传: FollowupAiResult 失败时 { ok: false, error: <code> }, 由 with-agent wrapper 包装
//   3. 入参 schema: zod 跟 FollowupAiInput 对齐
//
// 验收:
//   - GET /api/agent/followup 元信息展示
//   - POST /api/agent/followup 走 withAgent,行为跟原 route 一致

import { z } from "zod";
import { registerAgent, type Agent } from "../agent-registry";
import { generateFollowupAi } from "../chatlist-agent";
import type { FollowupAiResult } from "../chatlist-types";

/** Agent 输入 schema (跟 FollowupAiInput 对齐) */
const FollowupInputSchema = z.object({
  candidateId: z.string({ message: "candidateId 必填" }).min(1, "candidateId 必填"),
  projectId: z.string().optional(),
  editorId: z.string().optional(),
  editedFollowupText: z.string().max(200).optional(),
  editedStrategy: z.enum([
    "answer_question", "push_resume", "schedule_interview",
    "share_jd", "soft_followup", "address_concern", "stop_followup",
  ]).optional(),
  editedTiming: z.enum(["immediate", "3days", "7days", "14days", "stop"]).optional(),
  source: z.string().optional(),
});

export const followupAgent: Agent<z.infer<typeof FollowupInputSchema>, FollowupAiResult> = {
  name: "followup",
  description: "LLM 4 维 AI 输出 (跟进策略 + 跟进话术 + 跟进时机 + boss-cli send 命令) + 人工编辑 + 飞书 P1 卡片 + Communication 审计 (type=ai_followup)。Phase 1 只做跟进话术生成, 老板手动跑 boss send; Phase 2 老板 1 键真发。",
  inputSchema: FollowupInputSchema,
  maxDurationSec: 180,
  errors: [
    "missing_candidateId",
    "candidate_not_found",
    "project_not_found",
    "llm_failed",
  ],
  async run(input, _ctx): Promise<FollowupAiResult> {
    // 桥接到原 generateFollowupAi (Phase 1 不传 ctx, 沿用顶层 import)
    const result = await generateFollowupAi(input as any);
    return result;
  },
};

registerAgent(followupAgent);
