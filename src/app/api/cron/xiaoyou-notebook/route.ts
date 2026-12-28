// AI Hunter · 小有随手记 cron 端点 (M2 周任务 #2, v0.8.50+)
//
// POST /api/cron/xiaoyou-notebook
//   接收一句话文字 → LLM 1 维分类 → 落 XiaoyouNote 表 (v0.8.40 M2-5 已建)
//
// 鉴权:
//   - Header X-Cron-Secret 必须 = env CRON_SECRET
//   - 不对普通用户开放 (admin 也用不了, 纯 cron 入口)
//
// 调度:
//   - M2-#2 不是定时任务, 是"快速入口"端点
//   - 飞书私聊 "随手记 xxx" 走 M4-4 IM 触发 Agent → 调本端点
//   - lh 端 "快速笔记" 按钮 → 调本端点
//   - IMAP 自动归档候选 (P1-6 后续) → 调本端点
//
// 请求:
//   POST { text: "一句话文字", userId?: "u-9" (默认兜底) }
//
// 响应:
//   { ok, noteId, category, title, tags, classification, durationMs, error, errorKind }
//
// 错误归类:
//   - invalid_input (400): text 为空 / 超长
//   - unauthorized (401): X-Cron-Secret 不匹配
//   - cron_secret_not_configured (503): CRON_SECRET env 未设置
//   - db_error (500): prisma 落库失败 (LLM 失败不阻断, 降级为 general 分类)

import { NextRequest, NextResponse } from "next/server";
import {
  createQuickNote,
  type NoteCategory,
  NOTE_CATEGORIES,
} from "@/lib/xiaoyou/notebook";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;  // 1 LLM 5-15s + 1 db 写 1-2s, 30s 兜底

const CRON_SECRET = process.env.CRON_SECRET || "";

interface CreateNoteRequest {
  text: string;
  userId?: string;
  forceCategory?: NoteCategory;
  extraTags?: string[];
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
  let body: CreateNoteRequest;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "invalid_json", message: "请求体必须是合法 JSON" },
      { status: 400 }
    );
  }

  const text = (body.text || "").trim();
  if (!text) {
    return NextResponse.json(
      { ok: false, error: "invalid_input", errorKind: "invalid_input", message: "text 必填" },
      { status: 400 }
    );
  }
  if (text.length > 500) {
    return NextResponse.json(
      { ok: false, error: "invalid_input", errorKind: "invalid_input", message: "text 超过 500 字限制" },
      { status: 400 }
    );
  }

  // 3) 校验 forceCategory
  let forceCategory: NoteCategory | undefined;
  if (body.forceCategory) {
    if (!NOTE_CATEGORIES.includes(body.forceCategory)) {
      return NextResponse.json(
        {
          ok: false,
          error: "invalid_input",
          errorKind: "invalid_input",
          message: `forceCategory 必须是 ${NOTE_CATEGORIES.join("/")} 之一`,
        },
        { status: 400 }
      );
    }
    forceCategory = body.forceCategory;
  }

  // 4) 调核心 createQuickNote
  const result = await createQuickNote({
    text,
    userId: body.userId,
    forceCategory,
    extraTags: body.extraTags,
  });

  // 5) 错误归类 → HTTP 状态
  let status: number;
  if (result.ok) {
    status = 200;
  } else if (result.errorKind === "invalid_input") {
    status = 400;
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
      mode: "cron-xiaoyou-notebook",
      receivedText: text.slice(0, 50) + (text.length > 50 ? "..." : ""),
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
    tool: "xiaoyou-notebook-cron",
    version: "1.0.0",
    config: { cronSecretConfigured: Boolean(CRON_SECRET) },
    categories: NOTE_CATEGORIES,
    usage: "POST { text: '一句话', userId?: 'u-9', forceCategory?: '...', extraTags?: [...] }",
    schedule: "On-demand (M2 周任务 #2 入口端点, 不是定时任务)",
  });
}
