// AI Hunter 简历图片 OCR API v0.5 (2026-08-19 维护者拍板 M5-1 Phase 3)
//
// POST /api/candidates/[id]/ocr
//   路径: candidateId
//   body (multipart/form-data):
//     - image: 简历图片 (PNG/JPG/JPEG, ≤ 10MB)
//     - level: 'light' | 'standard' | 'aggressive' (默认 'standard', 跟 resume-redactor 3 档一致)
//     - prompt: 可选, 自定义 OCR prompt (默认 "提取这张图片的所有文字内容,按原简历格式保留")
//   body (JSON, 备选):
//     - imageData: "data:image/png;base64,..." (data URL 格式)
//     - level: 同上
//   出参 (JSON):
//     - ok: true
//     - ocrText: mmx vision OCR 返的原始文字
//     - redactedText: 走 v0.2 redactResume 脱敏后的文字
//     - hiddenFields: 脱敏字段数组
//     - fieldCount: 脱敏字段数
//     - level: 脱敏档位
//     - candidateId
//     - candidateName
//     - durationMs
//     - ocrDurationMs: 仅 OCR 阶段耗时
//
// GET /api/candidates/[id]/ocr
//   → 元信息 (4 字段说明 + 0 emoji)
//
// 设计 (维护者 8/19 15:10 拍板 M5-1 Phase 3, 简历脱敏 v0.5 升级):
//   - 复用 src/lib/mmx-cli.ts mmxVisionDescribe (mmx-cli 1.0.16)
//   - 复用 src/lib/resume-redactor.ts redactResume (v0.2 23 字段 + 5 LLM marker)
//   - 集成 D-12 阶段 1+2+4 api-errors + withAuth + traceId
//   - 写 /tmp 临时文件 (mmx vision describe 需要本地路径), 用完即删
//   - 0 emoji (维护者 7/30 拍板)
//
// 跟 D-109 兼容:
//   - mmx-cli wrapper 内部 cleanEnv 隔离 MINIMAX_BASE_URL 等 AI Hunter LLM env
//
// 实战铁律:
//   - withAuth (advisor+ 即可, 跟 /api/resume/redact + export 一致)
//   - 失败不抛, 走 apiError (D-12 阶段 1)
//   - 缺 image → 400 invalid_request
//   - candidateId 不存在 → 404 candidate_not_found
//   - mmx 错误 → 500 internal_error + service_unavailable (含 mmxCode + exitCode)
//   - traceId 头透传 (D-12 阶段 4)
//   - 0 emoji (维护者 7/30 拍板)

import { NextRequest, NextResponse } from "next/server";
import { writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/with-auth";
import { apiError, apiErrorByCode, handleApiError } from "@/lib/api-errors";
import { getOrGenTraceId } from "@/lib/trace-id";
import { mmxVisionDescribe, MmxError } from "@/lib/mmx-cli";
import {
  redactResume,
  VALID_REDACT_LEVELS,
  type RedactLevel,
} from "@/lib/resume-redactor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// 60s timeout (mmx vision 1-5s + LLM 脱敏 1-3s, 60s 兜底)
export const maxDuration = 60;

// ============== 常量 ==============

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;  // 10MB
const ALLOWED_MIME_TYPES = ["image/png", "image/jpeg", "image/jpg", "image/webp"] as const;
const DEFAULT_OCR_PROMPT = "提取这张图片的所有文字内容,按原简历格式保留(姓名/电话/邮箱/教育/工作经历)。如果是中文简历请保留中文。";

/** 写 /tmp 临时文件 (mmx vision describe 需要本地路径), 返回 tmpPath + cleanup fn */
function writeTempImage(data: Buffer, ext: string): { tmpPath: string; cleanup: () => void } {
  const tmpPath = join(tmpdir(), `resume-ocr-${randomUUID()}.${ext}`);
  writeFileSync(tmpPath, data);
  return {
    tmpPath,
    cleanup: () => {
      try {
        unlinkSync(tmpPath);
      } catch {
        // 清理失败不阻塞 (D-110 实战: 临时文件残留, 后续可加 cron 清理)
      }
    },
  };
}

/** 从 data URL 解析 (例: "data:image/png;base64,iVBORw0...") */
function parseDataUrl(dataUrl: string): { mime: string; buffer: Buffer; ext: string } | null {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return null;
  const mime = match[1];
  const buffer = Buffer.from(match[2], "base64");
  let ext = "png";
  if (mime === "image/jpeg" || mime === "image/jpg") ext = "jpg";
  else if (mime === "image/webp") ext = "webp";
  return { mime, buffer, ext };
}

// ============== GET 端点 ==============

export async function GET(_req: NextRequest) {
  return NextResponse.json({
    ok: true,
    name: "M5-1 Phase 3 简历图片 OCR + 脱敏 (v0.5)",
    description: "候选人上传截图/扫描简历, mmx vision OCR + 走 v0.2 redactResume 脱敏, 跟 v0.3 export 风格一致",
    features: [
      "OCR: mmx-cli vision describe (MiniMax 官方 VLM, 1-5s/图)",
      "脱敏: v0.2 redactResume (23 字段 + 5 LLM marker, 3 档 level)",
      "鉴权: advisor+ (跟 /api/resume/redact + export 一致)",
      "审计: 落 Communication type=resume_ocr (跟 v0.1 + v0.3 一致)",
      "D-12 阶段 4 兼容: trace id + 5xx 兜底 (handleApiError)",
    ],
    inputs: {
      candidateId: "路径参数, 必填 (从 URL pathname 解析)",
      image: "multipart/form-data 简历图片 (PNG/JPG/JPEG/WEBP, ≤ 10MB)",
      imageData: "JSON 备选, base64 data URL 格式",
      level: "可选, light/standard/aggressive (默认 standard)",
      prompt: "可选, 自定义 OCR prompt",
    },
    auth: { "cookie (advisor+)": "内部用户 (boss/leader/admin)" },
    limits: { maxImageBytes: MAX_IMAGE_BYTES, maxDurationSeconds: 60 },
    errors: [
      "missing_candidateId",
      "candidate_not_found",
      "invalid_request (缺 image)",
      "image_too_large (> 10MB)",
      "invalid_mime (非 PNG/JPG/WEBP)",
      "service_unavailable (mmx 失败)",
      "unhandled_error (5xx 兜底)",
    ],
  });
}

// ============== POST 端点 ==============

export const POST = withAuth(async (req: NextRequest, _user) => {
  const t0 = Date.now();
  const traceId = getOrGenTraceId(req);
  // 1) 从 URL pathname 解析 candidateId (跟 v0.3 export 风格一致, 不用 dynamic route params)
  const candidateId = req.nextUrl.pathname.match(/\/api\/candidates\/([^/]+)\/ocr/)?.[1];

  // 1) 校验 candidateId
  if (!candidateId) {
    return apiError(
      "validation_error",
      "missing_candidateId",
      "candidateId 必填 (路径参数)",
      400,
      undefined,
      traceId,
    );
  }

  // 2) 查候选人 (返回 404 if 不存在)
  const candidate = await prisma.candidate.findUnique({
    where: { id: candidateId },
    select: { id: true, name: true, workspaceId: true },
  }).catch(() => null);
  if (!candidate) {
    return apiError(
      "not_found_error",
      "candidate_not_found",
      `候选人不存在: ${candidateId}`,
      404,
      undefined,
      traceId,
    );
  }

  // 3) 解析 multipart/form-data 或 JSON (D-12 阶段 1 try-catch)
  let imageBuffer: Buffer;
  let imageExt: string;
  let level: RedactLevel = "standard";
  let customPrompt: string | undefined;

  try {
    const contentType = req.headers.get("content-type") || "";

    if (contentType.startsWith("multipart/form-data")) {
      // multipart 模式: 客户端传 image 文件 + level/prompt 字段
      const formData = await req.formData();
      const imageFile = formData.get("image");
      const levelField = formData.get("level");
      const promptField = formData.get("prompt");

      if (!(imageFile instanceof File)) {
        return apiError(
          "validation_error",
          "invalid_request",
          "image 必填 (multipart/form-data 字段)",
          400,
          undefined,
          traceId,
        );
      }
      if (imageFile.size > MAX_IMAGE_BYTES) {
        return apiError(
          "validation_error",
          "resume_too_long",
          `图片 ${imageFile.size} bytes 超过 ${MAX_IMAGE_BYTES} bytes (10MB)`,
          400,
          { imageSize: imageFile.size, maxSize: MAX_IMAGE_BYTES },
          traceId,
        );
      }
      const mime = imageFile.type;
      if (!ALLOWED_MIME_TYPES.includes(mime as any)) {
        return apiError(
          "validation_error",
          "invalid_request",
          `不支持的图片类型: ${mime} (仅 PNG/JPG/JPEG/WEBP)`,
          400,
          { mime },
          traceId,
        );
      }
      imageBuffer = Buffer.from(await imageFile.arrayBuffer());
      imageExt = mime === "image/jpeg" || mime === "image/jpg" ? "jpg" :
        mime === "image/webp" ? "webp" : "png";

      if (typeof levelField === "string" && VALID_REDACT_LEVELS.includes(levelField as RedactLevel)) {
        level = levelField as RedactLevel;
      }
      if (typeof promptField === "string" && promptField.length > 0 && promptField.length <= 500) {
        customPrompt = promptField;
      }
    } else if (contentType.startsWith("application/json")) {
      // JSON 模式: 客户端传 imageData base64 data URL
      let body: any;
      try {
        body = await req.json();
      } catch {
        return apiErrorByCode("invalid_json", "请求体 JSON 解析失败", undefined, traceId);
      }
      const imageData = body?.imageData;
      if (!imageData || typeof imageData !== "string") {
        return apiError(
          "validation_error",
          "invalid_request",
          "imageData 必填 (base64 data URL 格式, 例: 'data:image/png;base64,...')",
          400,
          undefined,
          traceId,
        );
      }
      const parsed = parseDataUrl(imageData);
      if (!parsed) {
        return apiError(
          "validation_error",
          "invalid_request",
          "imageData 格式错 (必须是 data:image/...;base64,...)",
          400,
          undefined,
          traceId,
        );
      }
      if (parsed.buffer.length > MAX_IMAGE_BYTES) {
        return apiError(
          "validation_error",
          "resume_too_long",
          `图片 ${parsed.buffer.length} bytes 超过 ${MAX_IMAGE_BYTES} bytes (10MB)`,
          400,
          { imageSize: parsed.buffer.length, maxSize: MAX_IMAGE_BYTES },
          traceId,
        );
      }
      imageBuffer = parsed.buffer;
      imageExt = parsed.ext;
      if (body.level && VALID_REDACT_LEVELS.includes(body.level)) {
        level = body.level;
      }
      if (body.prompt && typeof body.prompt === "string" && body.prompt.length > 0 && body.prompt.length <= 500) {
        customPrompt = body.prompt;
      }
    } else {
      return apiError(
        "validation_error",
        "invalid_request",
        `不支持的 Content-Type: ${contentType} (请用 multipart/form-data 或 application/json)`,
        400,
        { contentType },
        traceId,
      );
    }
  } catch (e: any) {
    console.error("[api/candidates/[id]/ocr POST] parse error:", e);
    return handleApiError(e, "api/candidates/[id]/ocr POST parse", "unhandled_error", traceId);
  }

  // 4) 写 /tmp + 调 mmx vision + 清理
  const { tmpPath, cleanup } = writeTempImage(imageBuffer, imageExt);
  const prompt = customPrompt || DEFAULT_OCR_PROMPT;
  const tOcr = Date.now();

  let ocrText: string;
  try {
    const result = await mmxVisionDescribe(tmpPath, prompt, { timeoutMs: 30000 });
    ocrText = result.content || "";
  } catch (e: any) {
    cleanup();
    if (e instanceof MmxError) {
      const status = e.exitCode === 3 ? 403 :
        e.exitCode === 4 ? 429 :
        e.exitCode === 5 ? 504 :
        e.exitCode === 6 ? 502 :
        e.exitCode === 127 ? 500 :
        500;
      return apiError(
        "internal_error",
        "service_unavailable",
        e.message,
        status,
        { mmxCode: e.code, exitCode: e.exitCode, stderr: e.stderr },
        traceId,
      );
    }
    return handleApiError(e, "api/candidates/[id]/ocr POST mmx", "unhandled_error", traceId);
  } finally {
    cleanup();
  }

  if (!ocrText || ocrText.trim().length === 0) {
    return apiError(
      "validation_error",
      "no_audit",
      "OCR 未识别到任何文字 (mmx vision 返空)",
      400,
      undefined,
      traceId,
    );
  }

  const ocrDurationMs = Date.now() - tOcr;

  // 5) 走 v0.2 redactResume
  let redactResult: Awaited<ReturnType<typeof redactResume>>;
  try {
    redactResult = await redactResume(ocrText, { level });
  } catch (e: any) {
    console.error("[api/candidates/[id]/ocr POST] redact error:", e);
    return handleApiError(e, "api/candidates/[id]/ocr POST redact", "unhandled_error", traceId);
  }

  // 6) 落 Communication 审计 (跟 v0.1 + v0.3 一致)
  try {
    await prisma.communication.create({
      data: {
        candidateId,
        type: "resume_ocr",
        subject: `M5-1 OCR + 脱敏 (${level}, ${redactResult.fieldCount} 字段, ${ocrText.length} 字)`,
        content: JSON.stringify({
          level,
          fieldCount: redactResult.fieldCount,
          hiddenFields: redactResult.hiddenFields,
          ocrTextLength: ocrText.length,
          ocrDurationMs,
          redactedText: redactResult.redactedText,
          // 注意: 不存 ocrText 原文, 节省 db 空间 (用户要拿原文走 export 路由)
          durationMs: Date.now() - t0,
        }),
        occurredAt: new Date(),
        direction: "internal",
      },
    });
  } catch (e: any) {
    console.warn("[api/candidates/[id]/ocr POST] persist failed:", e?.message);
    // 审计失败不阻塞主流程 (跟 v0.1 一致)
  }

  // 7) 返结果
  return NextResponse.json({
    ok: true,
    candidateId,
    candidateName: candidate.name,
    level,
    ocrText,
    redactedText: redactResult.redactedText,
    hiddenFields: redactResult.hiddenFields,
    fieldCount: redactResult.fieldCount,
    ocrDurationMs,
    durationMs: Date.now() - t0,
  });
});
