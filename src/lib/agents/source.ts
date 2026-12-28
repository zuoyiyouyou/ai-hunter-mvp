// AI Hunter · M5 Day 1: Source Agent (M4-1) Registry 桥接
//   拍板: 2026-08-19 23:40 维护者
//   模式: 桥接 — 保留原 processSourcing 不动, 通过 registry 包一层
//   原因: Phase 1 风险最低, 验证模式可行后再全量迁移
//   关联: lib/sourcing-agent.ts (processSourcing 527 行 + processSourcingWithCtx 122 行 P3-C 包装)
//
// 设计 (M5 P3-C 2026-08-31 拍板):
//   1. ctx 提供时优先调 processSourcingWithCtx (走 ctx.sessions 落 4 类事件)
//   2. ctx 为空时 fallback 老 processSourcing (兼容老调用方, 含 4/19 之前没 ctx 的 4 测试 e2e)
//   3. 老 527 行 processSourcing 0 改动 (Phase 2 收尾时再深入 ctx-driven 改造, 不在 P3 范围)
//   4. 入参 schema: 透传 SourcingRequest, 不在 zod 重复定义
//
// 验收:
//   - GET /api/agent/source 元信息展示
//   - POST /api/agent/source 走 withAgent,行为跟原 route 一致

import { z } from "zod";
import { registerAgent, type Agent } from "../agent-registry";
import { processSourcing, processSourcingWithCtx } from "../sourcing-agent";
import type { SourcingRequest, SourcingResult, SourcingError } from "../sourcing-types";

/** Agent 输入 (跟 SourcingRequest 等价, zod 仅校验必需字段) */
const SourcingInputSchema = z.object({
  projectId: z.string({ message: "projectId 必填" }).min(1, "projectId 必填"),
  platform: z.enum(["boss", "liepin", "manual"], { message: "platform 必填 (boss/liepin/manual)" }),
  candidates: z.array(z.any(), { message: "candidates 数组不能为空" }).min(1, "candidates 数组不能为空").max(50, "一次最多 50 个候选人"),
  workspaceId: z.string().optional(),
  ownerId: z.string().optional(),
  feishuOpenId: z.string().optional(),
  enableEvaluate: z.boolean().optional(),
});

/** Agent 输出 = 成功 SourcingResult 或失败 SourcingError */
export type SourceAgentOutput = SourcingResult | SourcingError;

export const sourceAgent: Agent<SourcingRequest, SourceAgentOutput> = {
  name: "source",
  description: "M4-1 AI 寻源 Agent: mac 端 CLI (boss/liepin) 跑出 JSON → POST 到本端 → AI 解析 + 入库 + 推飞书 P1 卡片",
  inputSchema: SourcingInputSchema as unknown as z.ZodType<SourcingRequest>,
  maxDurationSec: 180,
  errors: [
    "missing_projectId",
    "missing_platform",
    "missing_candidates",
    "project_not_found",
    "rate_limited",
    "internal_error",
  ],
  async run(input, ctx): Promise<SourceAgentOutput> {
    // M5 P3-C (2026-08-31): ctx 提供时优先 ctx-driven 包装 (走 ctx.sessions 4 类事件)
    // ctx 缺失 (老 4 测试 e2e 路径) fallback 老 processSourcing, 100% 兼容
    let result;
    if (ctx && (ctx as any).sessions) {
      result = await processSourcingWithCtx(input as SourcingRequest, ctx as any);
    } else {
      // 桥接到原 processSourcing (Phase 1 路径, 0 改动)
      result = await processSourcing(input as SourcingRequest);
    }

    // 原 processSourcing / processSourcingWithCtx 都返 SourcingResult | SourcingError
    if ((result as any).ok === false) {
      return result as SourcingError;
    }
    return result as SourcingResult;
  },
};

// 顶层注册 (启动时一次性)
registerAgent(sourceAgent);
