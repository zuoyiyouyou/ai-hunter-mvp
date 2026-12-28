// AI Hunter · 从 JD / 四段岗位摘要 自动提取猎头 SOP 职位分析 (v0.8.50.5)
// POST /api/projects/extract-brief
// Body: {
//   blocks?: JobBriefBlocks,           // 四段摘要 (岗位职责/岗位要求/人才画像/备注), 任意一段非空即走摘要解析
//   jdText?: string,                   // 兼容旧调用方: 没有 blocks 时按 JD 原文解析
//   projectTitle?: string,
//   clientName?: string,
//   existing?: Partial<JobBrief>,
// }
// Response: { ok: true, brief: JobBrief, filled: number }
//
// 用途: 项目编辑/新建页的「AI 识别并填入详细字段」/「从 JD 一键提取填充」按钮。
// 只产草稿, 不改库 —— 顾问确认后再走 PATCH/POST 保存。

import { NextRequest, NextResponse } from "next/server";
import { authErrorResponse, requireUser } from "@/lib/admin-auth";
import { extractJobBriefFromJd, extractJobBriefFromBlocks } from "@/lib/job-brief-llm";
import { jobBriefFilledCount } from "@/lib/job-brief";
import {
  sanitizeJobBriefBlocks,
  blocksFilledCount,
} from "@/lib/job-brief-blocks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

// 与 /api/projects/extract-profile 同口径限流
const RATE_LIMIT_WINDOW = 60_000;
const RATE_LIMIT_MAX = 30;
const buckets = new Map<string, number[]>();
function checkRate(ip: string): boolean {
  const now = Date.now();
  const arr = buckets.get(ip) || [];
  const fresh = arr.filter((t) => now - t < RATE_LIMIT_WINDOW);
  if (fresh.length >= RATE_LIMIT_MAX) {
    buckets.set(ip, fresh);
    return false;
  }
  fresh.push(now);
  buckets.set(ip, fresh);
  return true;
}
function getClientIp(req: NextRequest): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "unknown"
  );
}

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);
  if (!checkRate(ip)) {
    return NextResponse.json(
      { error: "rate_limited", message: "请求过于频繁, 请稍后再试" },
      { status: 429, headers: { "Retry-After": "60" } }
    );
  }

  try {
    requireUser(req);
  } catch (e: any) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    return NextResponse.json({ error: "unauthorized", message: "未登录" }, { status: 401 });
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体格式错误" }, { status: 400 });
  }

  const projectTitle = typeof body.projectTitle === "string" ? body.projectTitle : undefined;
  const clientName = typeof body.clientName === "string" ? body.clientName : undefined;
  const existing = body.existing && typeof body.existing === "object" ? body.existing : undefined;

  // 四段摘要路径: 任意一段非空
  const blocks = body.blocks && typeof body.blocks === "object" ? sanitizeJobBriefBlocks(body.blocks) : null;
  const hasBlocks = !!blocks && blocksFilledCount(blocks) > 0;
  const jdText = typeof body.jdText === "string" ? body.jdText.trim() : "";

  if (!hasBlocks && jdText.length < 10) {
    return NextResponse.json(
      { error: "invalid_input", message: "请先填写岗位职责/岗位要求等岗位摘要, 或粘贴 JD 原文 (至少 10 字) 再提取" },
      { status: 400 }
    );
  }

  try {
    let brief;
    if (hasBlocks) {
      brief = await extractJobBriefFromBlocks(blocks!, { projectTitle, clientName, existing });
      // 把顾问原文附回 brief.blocks (extractJobBriefFromBlocks 已附一次, 这里再兜底确保一致)
      brief.blocks = blocks!;
    } else {
      brief = await extractJobBriefFromJd({ jdText, projectTitle, clientName, existing });
    }
    return NextResponse.json({ ok: true, brief, filled: jobBriefFilledCount(brief) });
  } catch (e: any) {
    console.error("[api/projects/extract-brief] 失败:", e?.message || String(e));
    return NextResponse.json(
      { error: "llm_failed", message: e?.message || "AI 提取失败, 请手动填写" },
      { status: 502 }
    );
  }
}
