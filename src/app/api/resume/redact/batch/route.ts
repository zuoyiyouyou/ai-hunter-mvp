// AI Hunter 简历脱敏 批量 API v1.0 (D1 #11 升级)
//
// POST /api/resume/redact/batch
//   入参: { items: Array<{text, candidateId?, level?}>, note?: string }
//   出参: { ok: true, totalCount, results, totalFieldCount, byLevel, totalDurationMs }
//
// 鉴权: advisor+ (跟单条 redact 一致)
// 限制: items 最多 10 条 (防止 LLM 滥用)

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { batchRedactResume, MAX_INPUT_CHARS, type RedactLevel, VALID_REDACT_LEVELS } from "@/lib/resume-redactor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300; // 10 条 × 60s = 10min 兜底

const MAX_ITEMS = 10;

export async function POST(req: NextRequest) {
  const t0 = Date.now();

  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "invalid_json" },
      { status: 400 }
    );
  }

  const items = body?.items;
  if (!Array.isArray(items)) {
    return NextResponse.json(
      { ok: false, error: "missing_items", message: "缺少 items 数组" },
      { status: 400 }
    );
  }
  if (items.length === 0) {
    return NextResponse.json(
      { ok: false, error: "empty_items", message: "items 不能为空" },
      { status: 400 }
    );
  }
  if (items.length > MAX_ITEMS) {
    return NextResponse.json(
      { ok: false, error: "too_many_items", message: `items 最多 ${MAX_ITEMS} 条 (当前 ${items.length})` },
      { status: 413 }
    );
  }

  // 入参校验每条
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (typeof it?.text !== "string") {
      return NextResponse.json(
        { ok: false, error: "invalid_item", message: `第 ${i + 1} 条 text 缺失或非字符串` },
        { status: 400 }
      );
    }
    if (it.text.length > MAX_INPUT_CHARS) {
      return NextResponse.json(
        { ok: false, error: "item_too_long", message: `第 ${i + 1} 条 text 超过 ${MAX_INPUT_CHARS} 字符` },
        { status: 413 }
      );
    }
  }

  // 归一化 level
  const normalized = items.map((it: any) => ({
    text: it.text,
    candidateId: typeof it.candidateId === "string" ? it.candidateId : undefined,
    level: VALID_REDACT_LEVELS.includes(it.level) ? it.level : "standard" as RedactLevel,
  }));

  try {
    const result = await batchRedactResume(normalized);
    return NextResponse.json({
      ok: true,
      totalCount: result.totalCount,
      totalFieldCount: result.totalFieldCount,
      byLevel: result.byLevel,
      results: result.results.map((r) => ({
        candidateId: r.candidateId,
        level: r.level,
        redactedText: r.redactedText,
        hiddenFields: r.hiddenFields,
        fieldCount: r.fieldCount,
        originalLength: r.originalLength,
        redactedLength: r.redactedLength,
        durationMs: r.durationMs,
        model: r.model,
      })),
      totalDurationMs: Date.now() - t0,
      by: user.id,
    });
  } catch (e: any) {
    console.error("[api/resume/redact/batch] error:", e);
    return NextResponse.json(
      { ok: false, error: "batch_failed", message: e?.message || "批量脱敏失败", totalDurationMs: Date.now() - t0 },
      { status: 500 }
    );
  }
}
