// AI Hunter · M4-4 飞书 IM 触发 API (2026-08-05 维护者拍板, M4 最后一步)
//   M5 P1 重构 (2026-08-31): 走 withAgent wrapper, 181 行 → ~90 行
//   关联: lib/agents/im-trigger.ts (注册 agent), lib/with-agent.ts (route wrapper)
//
// POST /api/agent/im-trigger
//   body: { message, senderOpenId, chatId?, userId?, source? }
//   鉴权: advisor+ (cookie) 或 X-Cron-Secret (mac wrapper / 飞书 IM 触发)
//
// GET /api/agent/im-trigger
//   - 无 candidateId → 元信息 (withAgentMeta 统一)
//   - 有 candidateId → 拉候选人最近 im-trigger 审计 (mac wrapper 用)
//
// 设计 (维护者 8/5 16:19 拍板, 沿用):
//   1. 双鉴权 — 老板/顾问走 cookie, 飞书 IM 触发 / mac wrapper 走 X-Cron-Secret
//   2. 同步执行 — 1 个 LLM (intent 解析) + 1 个 db 查询
//   3. 失败不抛 — ok: false + error 统一格式; BOSS_OPEN_ID 校验在 agent 内部
//   4. polling 模式 — mac wrapper 用 lark-cli 拉飞书私聊最新 1 条, 不接 webhook

import { NextRequest, NextResponse } from "next/server";
import { withDualAuth } from "@/lib/with-auth";
import { withAgent, withAgentMeta } from "@/lib/with-agent";
import { apiError } from "@/lib/api-errors";
import { getOrGenTraceId } from "@/lib/trace-id";
import { prisma } from "@/lib/prisma";
import { BOSS_OPEN_ID, BOSS_CHAT_ID } from "@/lib/im-trigger-types";
import "@/lib/agents/im-trigger";  // 触发 registerAgent(imTriggerAgent) 顶层副作用

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;  // 1 个 LLM + 1 个 db 查询, 比 M4-3 4 个 LLM 快

// GET 双模式 (跟 greet 一致):
//   - 无 candidateId → 走 withAgentMeta (统一元信息)
//   - 有 candidateId → 走双鉴权 + db 查 (原 route 保留的 "拉最近 im-trigger 审计" 逻辑)
async function handleImTriggerMeta(req: NextRequest) {
  const url = new URL(req.url);
  const candidateId = url.searchParams.get("candidateId");
  const traceId = getOrGenTraceId(req);

  if (!candidateId) {
    // 走统一元信息
    return withAgentMeta("im-trigger", {
      auth: "dual",
      features: [
        "polling 模式: 不接 webhook, 不需要公网域名, mac wrapper 30s 拉 1 次",
        "1 个 LLM 解析: 老板飞书消息 → intent + candidateName + projectKeyword",
        "4 种意图: source (寻源) / greet (打招呼) / followup (跟进) / unknown",
        "db 查询: 候选人按 name 模糊匹配 (取前 5), 项目按 title 模糊匹配 (取前 5)",
        "路由建议: 生成 URL + boss-cli 命令, 指向 M4-1/M4-2/M4-3",
        "安全: 只接受 BOSS_OPEN_ID 的消息 (拒绝陌生人, unauthorized 403)",
        "审计: Communication type=ai_im_trigger, content 含原始消息 + LLM 解析 + 路由",
        "回执: 飞书 P1 卡片 (含原始消息 + LLM 解析 + URL + 命令)",
      ],
      inputs: {
        message: "必填, 老板飞书发的原始消息 (POST)",
        senderOpenId: "必填, 老板 openId (POST, 鉴权用)",
        chatId: "必填, 飞书私聊 oc_xxx (POST, 审计用)",
        userId: "可选, User.id 映射 (POST, 审计用)",
        source: "可选, 触发场景 (feishu_im / manual)",
      },
      extra: {
        examples: [
          { intent: "greet", raw: "打招呼 王晓明", parsed: { intent: "greet", candidateName: "王晓明" } },
          { intent: "followup", raw: "跟进 王晓明", parsed: { intent: "followup", candidateName: "王晓明" } },
          { intent: "source", raw: "寻 高级后端 P7", parsed: { intent: "source", projectKeyword: "高级后端 P7" } },
          { intent: "unknown", raw: "今天天气不错", parsed: { intent: "unknown" } },
        ],
        constants: {
          BOSS_OPEN_ID,
          BOSS_CHAT_ID,
        },
      },
    })(req);
  }

  // 有 candidateId → 拉候选人最近 im-trigger 审计 (mac wrapper 用)
  const candidate = await prisma.candidate.findUnique({
    where: { id: candidateId },
    select: { id: true, name: true },
  }).catch(() => null);
  if (!candidate) {
    return apiError("not_found_error", "candidate_not_found", `候选人 ${candidateId} 不存在`, 404, undefined, traceId);
  }

  // 拿最近 1 个 ai_im_trigger Communication
  const latestAudit = await prisma.communication.findFirst({
    where: { candidateId, type: "ai_im_trigger" },
    orderBy: { id: "desc" },
    select: { id: true, subject: true, content: true, occurredAt: true },
  }).catch(() => null);

  if (!latestAudit) {
    return apiError("not_found_error", "no_audit", `候选人 ${candidateId} 还没有 ai_im_trigger 审计记录, 请先发飞书消息触发`, 404, undefined, traceId);
  }

  // 解析 content JSON
  let parsed: any = {};
  try { parsed = JSON.parse(latestAudit.content); } catch {}

  return NextResponse.json({
    ok: true,
    candidate: { id: candidate.id, name: candidate.name },
    audit: {
      id: latestAudit.id,
      subject: latestAudit.subject,
      occurredAt: latestAudit.occurredAt.toISOString(),
    },
    rawMessage: parsed.rawMessage,
    parsed: parsed.parsed,
    routed: parsed.routed,
  });
}

export const GET = withDualAuth(handleImTriggerMeta);

// POST 调度 agent (BOSS_OPEN_ID 校验在 im-trigger-agent 内部, unauthorized 403 由 with-agent 推断)
export const POST = withAgent("im-trigger", { auth: "dual" });
