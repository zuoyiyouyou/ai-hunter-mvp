// AI Hunter 简历脱敏飞书云文档推送 API v0.4 (2026-08-19 维护者拍板, Phase 3)
//
// POST /api/candidates/[id]/export-feishu
//   body: { format: "md"|"txt", level: "light"|"standard"|"aggressive", folderToken?: string }
//   出参 (JSON):
//     {
//       ok: true,
//       documentId: "doccnXXXXX",
//       docUrl: "https://feishu.cn/docx/doccnXXXXX",
//       candidateName: "...",
//       level: "standard",
//       format: "md",
//       fieldCount: 8,
//       durationMs: 1234,
//       traceId: "..."
//     }
//
// 设计 (维护者 8/19 11:54 拍板, v0.4 Phase 3):
//   - 复用 src/lib/resume-redactor.ts redactResume (v0.2 23 字段 + 5 LLM marker)
//   - 复用 src/lib/feishu-docs.ts createFeishuDoc (本任务新建, 飞书云文档推送)
//   - 复用 src/lib/feishu-notify.ts getTenantAccessToken (D-12 阶段 2 token 缓存复用)
//   - 集成 D-12 阶段 4 trace id (5xx 兜底 + X-Trace-Id 头)
//
// 实战铁律:
//   - withAuth (advisor+ 即可, 跟 v0.3 /export 一致)
//   - 失败不抛, 走 apiError (D-12 阶段 1)
//   - 缺 rawText → 返 404 not_found_error + no_resume
//   - format/level 不合法 → 400 validation_error
//   - maxDuration = 60 (跟 v0.3 /export 一致)
//   - traceId 头透传 (D-12 阶段 4)
//   - 0 emoji (维护者 7/30 拍板)
//
// 关联:
//   - resume-redactor.ts: redactResume 函数 (v0.2 23 字段 + 5 LLM marker)
//   - feishu-docs.ts: createFeishuDoc helper (v0.4 Phase 3 新建)
//   - feishu-notify.ts: getTenantAccessToken (D-12 阶段 2 token 缓存复用)
//   - api-errors.ts: apiError / handleApiError (D-12 阶段 1+4)
//   - with-auth.ts: withAuth (D-12 阶段 2+4)
//   - trace-id.ts: getOrGenTraceId (D-12 阶段 4)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/with-auth";
import { apiError, handleApiError } from "@/lib/api-errors";
import { getOrGenTraceId } from "@/lib/trace-id";
import {
  redactResume,
  VALID_REDACT_LEVELS,
  type RedactLevel,
  type RedactResult,
} from "@/lib/resume-redactor";
import { createFeishuDoc } from "@/lib/feishu-docs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// 60s timeout (跟 v0.3 /export 一致, 兜底给 60s 应对 M3 reasoning 慢, v0.2 23 字段 + LLM)
export const maxDuration = 60;

// ============== 常量 ==============

const VALID_FORMATS = ["md", "txt"] as const;
type ExportFormat = typeof VALID_FORMATS[number];

/** 3 档脱敏档位说明 (跟 resume-redactor.ts 实战一致) */
const REDACT_LEVEL_DESCRIPTIONS: Record<RedactLevel, string> = {
  light: "仅手机号 (1 字段)",
  standard: "手机 + 邮箱 + 身份证 + 住址 (8 字段, v0.2 默认)",
  aggressive: "全部 PII + 公司/学校 + LLM 智能识别 5 类 (23 字段, v0.2 LLM 档)",
};

/** md 头部格式 (飞书 docs block 接受 # heading, 跟 v0.3 /export 一致) */
const MD_HEADER = (params: {
  candidateName: string;
  level: RedactLevel;
  fieldCount: number;
  generatedAt: string;
  traceId: string;
}) => `# ${params.candidateName} · 简历 (脱敏版)

- 脱敏档位: ${params.level} (${REDACT_LEVEL_DESCRIPTIONS[params.level]})
- 脱敏字段数: ${params.fieldCount}
- 生成时间: ${params.generatedAt}
- 跟踪 ID: ${params.traceId} (反馈问题时附上)

`;

/** txt 头部格式 (跟 v0.3 /export 一致) */
const TXT_HEADER = (params: {
  candidateName: string;
  level: RedactLevel;
  fieldCount: number;
  generatedAt: string;
  traceId: string;
}) => `${params.candidateName} 简历 (脱敏版)
=====================================
脱敏档位: ${params.level} (${REDACT_LEVEL_DESCRIPTIONS[params.level]})
脱敏字段数: ${params.fieldCount}
生成时间: ${params.generatedAt}
跟踪 ID: ${params.traceId} (反馈问题时附上)

`;

// ============== POST 端点 ==============

export const POST = withAuth(async (req: NextRequest, _user) => {
  // D-12 阶段 4: trace id
  const traceId = getOrGenTraceId(req);

  // 1) 解析 body
  let body: any;
  try {
    body = await req.json();
  } catch {
    return apiError(
      "validation_error",
      "invalid_json",
      "请求体必须是 JSON",
      400,
      undefined,
      traceId
    );
  }
  const levelRaw = body?.level || "standard";
  const formatRaw = body?.format || "md";
  const folderToken = body?.folderToken;
  const candidateId = req.nextUrl.pathname.match(
    /\/api\/candidates\/([^/]+)\/export-feishu/
  )?.[1];

  if (!candidateId) {
    return apiError(
      "validation_error",
      "missing_id",
      "candidateId 必填 (从路径 /api/candidates/[id]/export-feishu 解析)",
      400,
      undefined,
      traceId
    );
  }
  if (!VALID_REDACT_LEVELS.includes(levelRaw)) {
    return apiError(
      "validation_error",
      "invalid_query",
      `level 应为 light/standard/aggressive, 实际 '${levelRaw}'`,
      400,
      { validLevels: VALID_REDACT_LEVELS, field: "level", value: levelRaw },
      traceId
    );
  }
  if (!VALID_FORMATS.includes(formatRaw)) {
    return apiError(
      "validation_error",
      "invalid_query",
      `format 应为 md/txt, 实际 '${formatRaw}'`,
      400,
      { validFormats: VALID_FORMATS, field: "format", value: formatRaw },
      traceId
    );
  }
  const level = levelRaw as RedactLevel;
  const format = formatRaw as ExportFormat;

  // 2) 查候选人 (复用 v0.3 /export 的 select 字段)
  let candidate;
  try {
    candidate = await prisma.candidate.findFirst({
      where: { id: candidateId },
      select: { id: true, name: true, rawResumeText: true },
    });
  } catch (e) {
    return handleApiError(
      e,
      "api/candidates/[id]/export-feishu POST",
      "db_failed",
      traceId
    );
  }
  if (!candidate) {
    return apiError(
      "not_found_error",
      "candidate_not_found",
      `候选人 ${candidateId} 不存在`,
      404,
      undefined,
      traceId
    );
  }
  if (!candidate.rawResumeText || candidate.rawResumeText.trim().length === 0) {
    return apiError(
      "not_found_error",
      "audit_not_found",
      `候选人 ${candidateId} 无简历文本, 请先在 lh 端导入简历`,
      404,
      { candidateId, hasRawText: false },
      traceId
    );
  }

  // 3) redactResume (v0.2 23 字段 + 5 LLM marker)
  let redacted: RedactResult;
  try {
    redacted = await redactResume(candidate.rawResumeText, { level });
  } catch (e) {
    return handleApiError(
      e,
      "api/candidates/[id]/export-feishu POST redactResume",
      "llm_failed",
      traceId
    );
  }

  // 4) 拼 markdown 内容 (md/txt 头部 + body, 跟 v0.3 /export 一致)
  const generatedAt = new Date().toISOString();
  const header = format === "md" ? MD_HEADER : TXT_HEADER;
  const fullContent = header({
    candidateName: candidate.name,
    level,
    fieldCount: redacted.fieldCount,
    generatedAt,
    traceId,
  }) + redacted.redactedText;

  // 5) 推飞书云文档 (走 feishu-docs helper, 复用 token 缓存)
  const docTitle = `${candidate.name} · 简历 (脱敏版 ${level} · ${new Date().toLocaleDateString(
    "zh-CN"
  )})`;
  const docRes = await createFeishuDoc({
    title: docTitle,
    content: fullContent,
    folderToken: folderToken || undefined,
  });
  if (!docRes.ok) {
    return apiError(
      "internal_error",
      "fetch_failed",
      `飞书云文档创建失败: ${docRes.error}`,
      502,
      { detail: docRes.error, upstream: "feishu_docx" },
      traceId
    );
  }

  // 6) 返成功 (走 NextResponse.json + X-Trace-Id 头, 跟 v0.3 /export 一致)
  return NextResponse.json(
    {
      ok: true,
      documentId: docRes.documentId,
      docUrl: docRes.docUrl,
      candidateName: candidate.name,
      level,
      format,
      fieldCount: redacted.fieldCount,
      durationMs: redacted.durationMs || 0,
      traceId,
    },
    {
      headers: {
        "X-Trace-Id": traceId,
      },
    }
  );
});
