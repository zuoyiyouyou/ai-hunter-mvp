// AI Hunter · M5 P1: Im-Trigger Agent (M4-4) Registry 桥接
//   拍板: 2026-08-19 23:40 维护者 (Day 1 时刻意留 Phase 2), P1 落地 2026-08-31
//   模式: 桥接 — 保留原 processImTrigger 不动, 通过 registry 包一层
//   关联: lib/im-trigger-agent.ts (原主流程不动), lib/im-trigger-types.ts (BOSS 常量)
//
// 设计:
//   1. run() 内部调 processImTrigger(input) — BOSS_OPEN_ID 安全校验在原 agent 内部
//   2. 错误透传: { ok: false, error: <code> } 由 with-agent wrapper 包装
//      (with-agent P1 起推断 unauthorized/forbidden → 403, 对齐原 route 行为)
//   3. 入参 schema: zod 跟 ImTriggerInput 对齐 (chatId/userId/source 可选, 原逻辑无 missing_chatId)
//
// 验收:
//   - POST /api/agent/im-trigger 走 withAgent, 10/10 e2e 行为一致
//     (missing_message 400 / missing_senderOpenId 400 / unauthorized 403 / invalid_json 400)

import { z } from "zod";
import { registerAgent, type Agent } from "../agent-registry";
import { processImTrigger } from "../im-trigger-agent";

/** Agent 输入 schema (跟 ImTriggerInput 对齐) */
const ImTriggerInputSchema = z.object({
  message: z.string({ message: "message 必填" }).min(1, "message 必填"),
  senderOpenId: z.string({ message: "senderOpenId 必填" }).min(1, "senderOpenId 必填"),
  chatId: z.string().optional(),
  userId: z.string().optional(),
  source: z.string().optional(),
});

export const imTriggerAgent: Agent<z.infer<typeof ImTriggerInputSchema>, Awaited<ReturnType<typeof processImTrigger>>> = {
  name: "im-trigger",
  description: "M4-4 飞书 IM 触发: mac wrapper 用 lark-cli 拉老板飞书私聊最新 1 条, LLM 解析意图 (source/greet/followup/unknown) + db 找候选人/项目, 生成路由建议 (URL + boss-cli 命令) + 推飞书 P1 卡片 + Communication 审计 (type=ai_im_trigger)。只接受 BOSS_OPEN_ID 消息。",
  inputSchema: ImTriggerInputSchema,
  maxDurationSec: 60,  // 1 个 LLM 意图解析 + 1 个 db 查询, 比 M4-2/M4-3 快
  errors: [
    "missing_message",
    "missing_senderOpenId",
    "unauthorized",
    "llm_failed",
    "candidate_not_resolved",
    "project_not_resolved",
  ],
  async run(input, _ctx) {
    // 桥接到原 processImTrigger (Phase 1 不传 ctx, 沿用顶层 import; BOSS 校验在内部)
    return processImTrigger(input as any);
  },
};

registerAgent(imTriggerAgent);
