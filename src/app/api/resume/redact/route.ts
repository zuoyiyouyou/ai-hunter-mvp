// AI Hunter 简历脱敏 API v1.0 完整版 (D1 #11 升级, M3 阶段三)
//
// POST /api/resume/redact
//   入参: { text: string, candidateId?: string, level?: 'light'|'standard'|'aggressive', note?: string, persist?: boolean }
//   出参: { ok: true, redactedText, hiddenFields, fieldCount, ..., auditPersisted?: boolean }
//
// POST /api/resume/redact/batch
//   入参: { items: Array<{text, candidateId?, level?}>, note?: string }
//   出参: { ok: true, totalCount, results: [...], totalFieldCount, byLevel, totalDurationMs }
//
// GET /api/resume/redact?candidateId=xxx
//   → 拉历史脱敏记录 (Communication type=resume_redact)
//
// v1.0 实战铁律 (维护者 8/3 拍板):
//   - 鉴权放宽: advisor/leader/boss/admin 都能用 (不再是 admin only)
//   - 3 档 level: light (仅手机) / standard (手机+邮箱+身份证+住址) / aggressive (+ 全部 PII + 公司/学校)
//   - 鉴权可选用 persist=true 落 Communication 审计
//   - 失败不抛: 走 ok: false + error
//   - 实时调用, 无状态

import { NextRequest, NextResponse } from "next/server";
import {
  requireUser,
  authErrorResponse,
} from "@/lib/admin-auth";
import {
  redactResume,
  batchRedactResume,
  auditRedact,
  REDACT_MARKER,
  MAX_INPUT_CHARS,
  VALID_REDACT_LEVELS,
  type RedactLevel,
} from "@/lib/resume-redactor";
import { prisma } from "@/lib/prisma";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// 60s timeout - 简历一般 < 3000 字, 兜底给 60s 应对 M3 reasoning 慢
export const maxDuration = 60;

// ============== POST /api/resume/redact ==============

export async function POST(req: NextRequest) {
  const t0 = Date.now();

  // 1. 鉴权 (v1.0: 放宽到 advisor+)
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // 2. 解析 body
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "invalid_json", message: "请求体不是合法 JSON" },
      { status: 400 }
    );
  }

  // 3. 入参校验
  const text = body?.text;
  if (typeof text !== "string") {
    return NextResponse.json(
      { ok: false, error: "missing_text", message: "缺少 text 字段或不是字符串" },
      { status: 400 }
    );
  }
  if (text.trim().length === 0) {
    return NextResponse.json(
      { ok: false, error: "empty_text", message: "text 不能为空" },
      { status: 400 }
    );
  }
  if (text.length > MAX_INPUT_CHARS) {
    return NextResponse.json(
      {
        ok: false,
        error: "text_too_long",
        message: `text 不能超过 ${MAX_INPUT_CHARS} 字符 (当前 ${text.length})`,
      },
      { status: 413 }
    );
  }

  const candidateId = typeof body?.candidateId === "string" ? body.candidateId : undefined;
  const note = typeof body?.note === "string" ? body.note.slice(0, 200) : undefined;
  const persist = body?.persist === true;

  const level: RedactLevel = VALID_REDACT_LEVELS.includes(body?.level) ? body.level : "standard";
  const useLlm = body?.useLlm !== false;

  // 4. 调脱敏
  try {
    const result = await redactResume(text, { level, useLlm });

    // 5. 落审计 (可选)
    let auditPersisted = false;
    if (persist && candidateId) {
      // 拿 user workspaceId (prisma 直查)
      const u = await prisma.user.findUnique({
        where: { id: user.id },
        select: { workspaceId: true },
      }).catch(() => null);
      const workspaceId = u?.workspaceId || (await resolveDefaultWorkspaceId());
      auditPersisted = await auditRedact({
        candidateId,
        level: result.level,
        fieldCount: result.fieldCount,
        hiddenFields: result.hiddenFields,
        redactedLength: result.redactedLength,
        originalLength: result.originalLength,
        byUserId: user.id,
        workspaceId,
        note,
      });
    }

    return NextResponse.json({
      ok: true,
      candidateId: candidateId ?? null,
      level: result.level,
      redactedText: result.redactedText,
      hiddenFields: result.hiddenFields,
      fieldCount: result.fieldCount,
      countsByType: result.countsByType,
      originalLength: result.originalLength,
      redactedLength: result.redactedLength,
      model: result.model,
      llmDurationMs: result.llmDurationMs,
      redactMarker: REDACT_MARKER,
      durationMs: result.durationMs,
      totalDurationMs: Date.now() - t0,
      by: user.id,
      auditPersisted,
    });
  } catch (err: any) {
    console.error("[api/resume/redact] error:", err);
    return NextResponse.json(
      {
        ok: false,
        error: "redact_failed",
        message: err?.message || "简历脱敏失败",
        totalDurationMs: Date.now() - t0,
      },
      { status: 500 }
    );
  }
}

// ============== GET /api/resume/redact?candidateId=xxx (历史) ==============

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const candidateId = url.searchParams.get("candidateId");

  // 1) 不带 candidateId 返元信息 (公开, 描述 API 用法)
  if (!candidateId) {
    return NextResponse.json({
      ok: true,
      name: "AI Hunter 简历脱敏 v1.0",
      version: "1.0.0",
      inputSchema: {
        text: `string (简历文本, 必填, 上限 ${MAX_INPUT_CHARS} 字符)`,
        candidateId: "string? (候选人 ID, 可选, 便于审计/追踪)",
        level: `'light' | 'standard' | 'aggressive' (默认 'standard', light 仅手机, aggressive 全部 PII + 公司/学校 LLM 智能识别)`,
        note: "string? (审计备注, ≤ 200 字符)",
        persist: "boolean? (默认 false; true 落 Communication 审计, 需 candidateId)",
        useLlm: "boolean? (默认 true; false 跳过 LLM, aggressive 档无 LLM 时只走规则)",
      },
      outputSchema: {
        ok: "boolean",
        level: "RedactLevel",
        redactedText: "string (脱敏后简历, PII 值替换为 [已隐藏] / [公司] / [学校])",
        hiddenFields: "Array<{type, original, span?}>",
        fieldCount: "number",
        countsByType: "Record<string, number> (按 type 分组的字段计数)",
        originalLength: "number",
        redactedLength: "number",
        model: "string (LLM 模型名, aggressive 档才有)",
        llmDurationMs: "number (LLM 调用耗时, aggressive 档才有)",
        auditPersisted: "boolean (是否落审计, persist=true 时有值)",
      },
      levels: {
        light: "仅手机号",
        standard: "手机 + 邮箱 + 身份证 + 住址",
        aggressive: "全部 PII + 公司名 + 学校名 (LLM 智能识别)",
      },
      auth: "cookie 鉴权 (advisor+ 即可, 不限 admin)",
      batchEndpoint: "POST /api/resume/redact/batch (最多 10 条)",
      historyEndpoint: "GET /api/resume/redact?candidateId=xxx (返最近 30 条脱敏记录)",
    });
  }

  // 2) 带 candidateId 返历史 (需登录)
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  try {
    const comms = await prisma.communication.findMany({
      where: {
        candidateId,
        type: "resume_redact",
      },
      orderBy: { occurredAt: "desc" },
      take: 30,
    });

    return NextResponse.json({
      ok: true,
      candidateId,
      total: comms.length,
      history: comms.map((c) => {
        let meta: any = {};
        try {
          meta = c.content ? JSON.parse(c.content) : {};
        } catch {
          /* ignore */
        }
        return {
          id: c.id,
          level: meta.level,
          fieldCount: meta.fieldCount,
          redactedLength: meta.redactedLength,
          originalLength: meta.originalLength,
          note: meta.note,
          hiddenFieldsSummary: meta.hiddenFieldsSummary,
          by: c.direction === "system" ? "system" : "user",
          occurredAt: c.occurredAt,
        };
      }),
    });
  } catch (e: any) {
    console.error("[api/resume/redact GET] error:", e);
    return NextResponse.json(
      { ok: false, error: "fetch_failed", message: e?.message || "查询失败" },
      { status: 500 }
    );
  }
}
