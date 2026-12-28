// AI Hunter 简历脱敏导出 API v0.3 (2026-08-19 维护者拍板)
//
// GET /api/candidates/[id]/export?format=md&level=standard
//   路径: candidateId
//   query:
//     - format: 'md' | 'txt' (默认 'md', markdown 格式)
//     - level:  'light' | 'standard' | 'aggressive' (默认 'standard', 跟 resume-redactor.ts 3 档一致)
//   出参:
//     - Content-Type: text/markdown 或 text/plain
//     - Content-Disposition: attachment; filename="候选人-xxx-简历.md"
//     - Body: 头部元信息 (脱敏档位 + 字段数 + 时间) + 脱敏后的简历
//
// 设计 (维护者 8/19 11:54 拍板, D-12 阶段 4 之后):
//   - 复用 src/lib/resume-redactor.ts redactResume (v0.2 已加 23 字段 + 5 LLM marker)
//   - 集成 D-12 阶段 4 trace id (5xx 兜底 + X-Trace-Id 头)
//   - 集成 D-12 阶段 1+2 api-errors + withAuth (4 大类错误 + 鉴权统一)
//   - 输出文件: 头 3 行 (候选人/档位/字段数) + 空行 + body
//
// 实战铁律:
//   - withAuth (advisor+ 即可, 跟 /api/resume/redact 一致)
//   - 失败不抛, 走 apiError (D-12 阶段 1)
//   - 缺 rawText → 返 404 not_found_error + no_resume
//   - format 不合法 → 400 validation_error
//   - traceId 头透传 (D-12 阶段 4)
//   - 0 emoji (维护者 7/30 拍板)
//
// 关联:
//   - resume-redactor.ts: redactResume 函数 (v0.2 23 字段 + 5 LLM marker)
//   - api-errors.ts: apiError / handleApiError (D-12 阶段 1+4)
//   - with-auth.ts: withAuth (D-12 阶段 2+4)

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

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// 60s timeout (跟 /api/resume/redact 一致, 兜底给 60s 应对 M3 reasoning 慢, v0.2 23 字段 + LLM)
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

/** md/txt 头部格式 (导出文件第 1-3 行 + 空行 + body) */
const MD_HEADER = (params: {
  candidateName: string;
  level: RedactLevel;
  fieldCount: number;
  durationMs: number;
  generatedAt: string;
  traceId: string;
}) => `# ${params.candidateName} · 简历 (脱敏版)

- 脱敏档位: ${params.level} (${REDACT_LEVEL_DESCRIPTIONS[params.level]})
- 脱敏字段数: ${params.fieldCount}
- 生成时间: ${params.generatedAt} (耗时 ${params.durationMs}ms)
- 跟踪 ID: ${params.traceId} (反馈问题时附上)

`;

const TXT_HEADER = (params: {
  candidateName: string;
  level: RedactLevel;
  fieldCount: number;
  durationMs: number;
  generatedAt: string;
  traceId: string;
}) => `${params.candidateName} 简历 (脱敏版)
=====================================
脱敏档位: ${params.level} (${REDACT_LEVEL_DESCRIPTIONS[params.level]})
脱敏字段数: ${params.fieldCount}
生成时间: ${params.generatedAt} (耗时 ${params.durationMs}ms)
跟踪 ID: ${params.traceId} (反馈问题时附上)

`;

// ============== GET 端点 ==============

export const GET = withAuth(async (req: NextRequest, _user) => {
  // D-12 阶段 4: trace id
  const traceId = getOrGenTraceId(req);

  // 1) 解析 query
  const url = new URL(req.url);
  const formatRaw = url.searchParams.get("format") || "md";
  const levelRaw = url.searchParams.get("level") || "standard";
  const candidateId = req.nextUrl.pathname.match(/\/api\/candidates\/([^/]+)\/export/)?.[1];

  if (!candidateId) {
    return apiError(
      "validation_error",
      "missing_id",
      "candidateId 必填 (从路径 /api/candidates/[id]/export 解析)",
      400,
      undefined,
      traceId
    );
  }
  // format 校验
  if (!VALID_FORMATS.includes(formatRaw as ExportFormat)) {
    return apiError(
      "validation_error",
      "invalid_query",
      `format 应为 'md' 或 'txt', 实际 '${formatRaw}'`,
      400,
      { validFormats: VALID_FORMATS },
      traceId
    );
  }
  const format = formatRaw as ExportFormat;
  // level 校验
  if (!VALID_REDACT_LEVELS.includes(levelRaw as RedactLevel)) {
    return apiError(
      "validation_error",
      "invalid_query",
      `level 应为 light/standard/aggressive, 实际 '${levelRaw}'`,
      400,
      { validLevels: VALID_REDACT_LEVELS },
      traceId
    );
  }
  const level = levelRaw as RedactLevel;

  // 2) 拉候选人 + rawText
  let candidate;
  try {
    candidate = await prisma.candidate.findFirst({
      where: { id: candidateId },
      select: { id: true, name: true, rawResumeText: true, currentCompany: true, currentPosition: true },
    });
  } catch (e: any) {
    return handleApiError(e, "api/candidates/[id]/export GET", "db_failed", traceId);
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
      "no_audit",  // 复用 no_audit sub_code (跟 /api/resume/redact 一致)
      `候选人 ${candidateId} 没有 rawResumeText 简历, 请先在 lh 端导入简历`,
      404,
      { candidateId, hasRawText: false },
      traceId
    );
  }

  // 3) 调 redactResume (v0.2 23 字段 + 5 LLM marker)
  let result: RedactResult;
  try {
    result = await redactResume(candidate.rawResumeText, { level });
  } catch (e: any) {
    return handleApiError(e, "api/candidates/[id]/export GET redactResume", "unhandled_error", traceId);
  }

  // 4) 拼装输出 (md/txt 头部 + body)
  const generatedAt = new Date().toISOString();
  const headerParams = {
    candidateName: candidate.name,
    level: result.level,
    fieldCount: result.fieldCount,
    durationMs: result.durationMs,
    generatedAt,
    traceId,
  };
  const header = format === "md" ? MD_HEADER(headerParams) : TXT_HEADER(headerParams);
  const body = header + result.redactedText;

  // 5) 返 NextResponse with Content-Disposition (浏览器下载)
  const contentType = format === "md" ? "text/markdown; charset=utf-8" : "text/plain; charset=utf-8";
  const safeName = candidate.name.replace(/[^\w\u4e00-\u9fa5-]/g, "_");
  const filename = `${safeName}-简历-${level}.${format}`;
  // 2026-12-15 修: 响应头只能放 ASCII/ByteString, 中文文件名直接抛
  //   "Cannot convert argument to a ByteString" ⇒ 导出永远 500。
  //   照仓库既有写法 (mapping/export, 附件下载): ASCII 兜底名 + RFC 5987 filename* 传中文。
  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Content-Disposition": `attachment; filename="resume-${encodeURIComponent(candidate.id)}.${format}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      // D-12 阶段 4: trace id 头透传
      "X-Trace-Id": traceId,
      // v0.3 实战: 脱敏字段数 + 档位 + 生成时间 头 (前端可展示)
      "X-Redact-Level": level,
      "X-Redact-Field-Count": String(result.fieldCount),
      "X-Redact-Duration-Ms": String(result.durationMs),
    },
  });
});
