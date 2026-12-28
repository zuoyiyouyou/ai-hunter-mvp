// AI Hunter · M4 阶段一: AI 寻源 API (2026-08-04 维护者拍板, M5 Day 1 改造)
//   M5 重构: 走 withAgent wrapper, 沿用 agent-registry
//   模式: 桥接 — 原 processSourcing 逻辑 0 改动, 只在 src/lib/agents/source.ts 包装
//   关联: lib/agents/source.ts (注册 agent), lib/with-agent.ts (route wrapper)

import { withAgent, withAgentMeta } from "@/lib/with-agent";
import "@/lib/agents/source";  // 触发 registerAgent(sourceAgent) 顶层副作用

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;  // 50 候选人 × LLM ~25s + 缓冲

// GET 元信息
export const GET = withAgentMeta("source", {
  auth: "dual",
  features: [
    "数据源: boss-cli / liepin-cli (mac 端跑, lh 端没 Chrome)",
    "AI 解析: 复用 P1-6 parseResume (LLM 30 字段)",
    "入库: 复用 P1-6 importCandidate (dedup + create)",
    "关联: 自动创建 ProjectCandidate (stage=sourced)",
    "回执: 飞书 P1 卡片 (notifyProgress)",
    "限流: 1 次最多 50 个候选人 (LLM 串行 ~25s/个)",
  ],
  inputs: {
    projectId: "必填, 项目 ID (候选人关联到该项目)",
    platform: "boss / liepin / manual",
    candidates: "RawCandidate 数组 (boss/liepin wrapper 已标准化, 最大 50 个)",
    workspaceId: "可选, 默认取当前工作区",
    ownerId: "可选, 默认 u-1",
    feishuOpenId: "可选, 飞书推送目标 (默认不发)",
    enableEvaluate: "可选, true 时跑 AI 评估 (实验性)",
  },
});

// POST 调度 agent
//   - D-58 v1.3 实战铁律 (route 层防御) 改在 with-agent wrapper 内部补 platform, route 只负责调度
//   - D-12 阶段 2 试水: withDualAuth 由 withAgent 内部接管
export const POST = withAgent("source", { auth: "dual" });
