// AI Hunter · 小有触达邮件 cron 端点 (M2 周任务 #3, v0.8.50+)
//
// POST /api/cron/xiaoyou-email
//   输入 { candidateId, projectId?, category } → LLM 4 维上下文生成邮件草稿 → 落 Communication.email_draft
//
// 鉴权:
//   - Header X-Cron-Secret 必须 = env CRON_SECRET
//
// 调度:
//   - M2-#3 不是定时任务, 是"按需生成"端点
//   - 飞书私聊 "给 王晓明 写封面试邀约" 走 M4-4 IM 触发 Agent → 调本端点
//   - lh 端候选人详情页 "AI 写邮件" 按钮 → 调本端点
//   - cron 自动跟进 (M4-3) 在 candidates 长期未回复时, 自动触发本端点
//
// 请求:
//   POST { candidateId, projectId?, category, userId? }
//
// 响应:
//   { ok, draftId, subject, bodyPreview, toneAnalysis, keyPoints, followupSuggestion, templateIds, durationMs, error, errorKind }
//
// 错误归类:
//   - invalid_input (400): candidateId 缺 / category 非法
//   - candidate_not_found (404): 候选人不存在
//   - project_not_found (404): projectId 指定但项目不存在
//   - unauthorized (401): X-Cron-Secret 不匹配
//   - cron_secret_not_configured (503): CRON_SECRET env 未设置
//   - db_error (500): prisma 落库失败 (LLM 失败不阻断, 降级为 fallback 模板)

import { NextRequest, NextResponse } from "next/server";
import {
  createEmailDraft,
  type EmailCategory,
  EMAIL_CATEGORIES,
  EMAIL_CATEGORY_META,
} from "@/lib/xiaoyou/email-draft";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;  // 1 LLM 30-45s + 4 维 db 查询 2-3s + 1 落库 1s, 60s 兜底

const CRON_SECRET = process.env.CRON_SECRET || "";

interface CreateDraftRequest {
  candidateId: string;
  projectId?: string;
  category: EmailCategory;
  userId?: string;
}

export async function POST(req: NextRequest) {
  const start = Date.now();

  // 1) 鉴权
  const secret = req.headers.get("x-cron-secret") || req.nextUrl.searchParams.get("secret");
  if (!CRON_SECRET) {
    return NextResponse.json(
      { ok: false, error: "cron_secret_not_configured", message: "CRON_SECRET env 未设置, 拒绝访问" },
      { status: 503 }
    );
  }
  if (secret !== CRON_SECRET) {
    return NextResponse.json(
      { ok: false, error: "unauthorized", message: "X-Cron-Secret 不匹配" },
      { status: 401 }
    );
  }

  // 2) 解析 body
  let body: CreateDraftRequest;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "invalid_json", message: "请求体必须是合法 JSON" },
      { status: 400 }
    );
  }

  if (!body.candidateId || typeof body.candidateId !== "string") {
    return NextResponse.json(
      {
        ok: false,
        error: "invalid_input",
        errorKind: "invalid_input",
        message: "candidateId 必填 (string)",
      },
      { status: 400 }
    );
  }
  if (!EMAIL_CATEGORIES.includes(body.category)) {
    return NextResponse.json(
      {
        ok: false,
        error: "invalid_input",
        errorKind: "invalid_input",
        message: `category 必须是 ${EMAIL_CATEGORIES.join("/")} 之一`,
      },
      { status: 400 }
    );
  }

  // 3) 调核心 createEmailDraft
  const result = await createEmailDraft({
    candidateId: body.candidateId,
    projectId: body.projectId || null,
    category: body.category,
    userId: body.userId,
  });

  // 4) 错误归类 → HTTP 状态
  let status: number;
  if (result.ok) {
    status = 200;
  } else if (result.errorKind === "invalid_input") {
    status = 400;
  } else if (result.errorKind === "candidate_not_found" || result.errorKind === "project_not_found") {
    status = 404;
  } else if (result.errorKind === "db_error") {
    status = 500;
  } else if (result.errorKind === "llm_unavailable") {
    status = 200;  // LLM 失败已降级, 仍返 200 (但 errorKind 标记)
  } else {
    status = 500;
  }

  return NextResponse.json(
    {
      ...result,
      mode: "cron-xiaoyou-email",
      at: new Date().toISOString(),
    },
    { status }
  );
}

export async function GET(req: NextRequest) {
  // 健康检查
  const secret = req.headers.get("x-cron-secret") || req.nextUrl.searchParams.get("secret");
  if (secret !== CRON_SECRET) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  return NextResponse.json({
    ok: true,
    tool: "xiaoyou-email-cron",
    version: "1.0.0",
    config: { cronSecretConfigured: Boolean(CRON_SECRET) },
    categories: EMAIL_CATEGORIES.map((c) => ({
      value: c,
      label: EMAIL_CATEGORY_META[c].label,
      purpose: EMAIL_CATEGORY_META[c].purpose,
      tone: EMAIL_CATEGORY_META[c].tone,
    })),
    usage: "POST { candidateId: 'c-xxx', projectId?: 'p-xxx', category: 'first_contact' | ... }",
    schedule: "On-demand (M2 周任务 #3 按需生成端点, 不是定时任务)",
  });
}
