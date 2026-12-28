// AI Hunter · 报告模板 API (2026-12-15)
//
// GET  /api/report-templates   列表 (当前工作区 active 模板, 轻量, 不回传 docxBase64)
// POST /api/report-templates   上传 .docx 模板 (解析纯文本 + 占位符 + LLM 结构化解析) 并落库
//
// 鉴权: requireUser

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import mammoth from "mammoth";
import { parseReportTemplate } from "@/lib/report-template-parser";
import {
  listPlaceholdersFromDocxBase64,
  inspectLabelTemplateFromDocxBase64,
  type LabelSlot,
} from "@/lib/docx-export";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// 模板 LLM 解析可能耗时 30-60s
export const maxDuration = 120;

const MAX_DOCX_BYTES = 3 * 1024 * 1024; // 3MB

function isPlainObject(v: unknown): v is Record<string, any> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function parseJsonArray(raw: unknown): any[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** 模板摘要 (列表/创建/更新统一返回, 不含 docxBase64 / docxText) */
function summarizeTemplate(t: any) {
  return {
    id: t.id,
    name: t.name,
    description: t.description ?? null,
    filenamePattern: t.filenamePattern ?? null,
    fields: parseJsonArray(t.parsedFields),
    contentSections: parseJsonArray(t.contentSections),
    placeholders: parseJsonArray(t.placeholders),
    createdAt: t.createdAt,
  };
}

// ============== GET 列表 ==============
export async function GET(req: NextRequest) {
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
  void user;

  try {
    const workspaceId = await resolveDefaultWorkspaceId();
    const templates = await (prisma as any).reportTemplate.findMany({
      where: { workspaceId, status: "active" },
      orderBy: { createdAt: "desc" },
      take: 200,
      select: {
        id: true,
        name: true,
        description: true,
        filenamePattern: true,
        parsedFields: true,
        contentSections: true,
        placeholders: true,
        createdAt: true,
      },
    });

    return NextResponse.json({
      ok: true,
      templates: (templates || []).map(summarizeTemplate),
    });
  } catch (e: any) {
    console.error("[api/report-templates GET] error:", e);
    return NextResponse.json(
      { ok: false, error: "fetch_failed", message: e?.message || "查询失败" },
      { status: 500 },
    );
  }
}

// ============== POST 上传并解析保存 ==============
export async function POST(req: NextRequest) {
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
      { ok: false, error: "invalid_json", message: "请求体不是合法 JSON" },
      { status: 400 },
    );
  }
  if (!isPlainObject(body)) {
    return NextResponse.json(
      { ok: false, error: "invalid_json", message: "请求体必须是 JSON 对象" },
      { status: 400 },
    );
  }

  // 校验 name
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) {
    return NextResponse.json(
      { ok: false, error: "invalid_name", message: "模板名称不能为空" },
      { status: 400 },
    );
  }

  // 校验 docxBase64: zip magic "UEsDB" + 解码后 ≤ 3MB
  const docxBase64 = typeof body.docxBase64 === "string" ? body.docxBase64.trim() : "";
  if (!docxBase64 || !docxBase64.startsWith("UEsDB")) {
    return NextResponse.json(
      { ok: false, error: "invalid_docx", message: "docxBase64 必须是合法的 .docx 文件 base64 (zip 魔数 UEsDB 开头)" },
      { status: 400 },
    );
  }
  const docxBuffer = Buffer.from(docxBase64, "base64");
  if (docxBuffer.length === 0 || docxBuffer.length > MAX_DOCX_BYTES) {
    return NextResponse.json(
      { ok: false, error: "invalid_docx", message: `docx 文件大小不能超过 ${MAX_DOCX_BYTES / 1024 / 1024}MB` },
      { status: 400 },
    );
  }

  const description =
    typeof body.description === "string" && body.description.trim()
      ? body.description.trim()
      : null;

  try {
    // 1. mammoth 抽取纯文本 (失败不阻断, docxText = "")
    let docxText = "";
    try {
      const extracted: any = await mammoth.extractRawText({ buffer: docxBuffer });
      if (extracted && typeof extracted.value === "string") docxText = extracted.value;
    } catch (e: any) {
      console.error("[api/report-templates POST] mammoth 抽取失败:", e?.message || e);
      docxText = "";
    }

    // 2. 占位符列表 (失败不阻断)
    let placeholders: string[] = [];
    try {
      const list = listPlaceholdersFromDocxBase64(docxBase64);
      if (Array.isArray(list)) {
        placeholders = list.filter((x: any) => typeof x === "string" && x.trim().length > 0);
      }
    } catch (e: any) {
      console.error("[api/report-templates POST] 占位符解析失败:", e?.message || e);
      placeholders = [];
    }

    // 2.5 标签空位 (中文标签 + [ xxx ] 空位模板)
    let labelInfo = { slots: [] as LabelSlot[], headings: [] as string[] };
    try {
      labelInfo = inspectLabelTemplateFromDocxBase64(docxBase64);
    } catch (e: any) {
      console.error("[api/report-templates POST] 标签空位解析失败:", e?.message || e);
      labelInfo = { slots: [], headings: [] };
    }
    const isLabelTemplate = placeholders.length === 0 && labelInfo.slots.length > 0;

    // 3. 结构化解析 (调用方已给或 parse !== false 时用 LLM; 失败不抛错)
    const hasParsedFields = body.parsedFields !== undefined && body.parsedFields !== null;
    const hasContentSections = body.contentSections !== undefined && body.contentSections !== null;
    let parsedFields: any = hasParsedFields ? body.parsedFields : null;
    let contentSections: any = hasContentSections ? body.contentSections : null;
    let filenamePattern =
      typeof body.filenamePattern === "string" && body.filenamePattern.trim()
        ? body.filenamePattern.trim()
        : null;
    let parseError: string | null = null;

    if (isLabelTemplate) {
      // 标签模板: 空位/章节可直接确定性提取, 跳过 30-60s 的 LLM 解析
      if (!hasParsedFields) {
        parsedFields = labelInfo.slots.map((slot, idx) => {
          const label = (slot.label || "").trim();
          return {
            key: `label_${idx + 1}`,
            label: label.length >= 2 ? label : (slot.hint || `空位 ${idx + 1}`),
            hint: slot.hint,
            slotId: slot.id,
            order: idx + 1,
            kind: "label_slot",
          };
        });
      }
      if (!hasContentSections && labelInfo.headings.length > 0) {
        contentSections = labelInfo.headings.map((heading) => ({ heading, bodyTemplate: "" }));
      }
    }

    const shouldParse =
      !isLabelTemplate && body.parse !== false && (!hasParsedFields || !hasContentSections);
    if (shouldParse) {
      try {
        const parsed = await parseReportTemplate(docxText);
        const tpl: any = parsed?.template;
        if (tpl) {
          if (!hasParsedFields && Array.isArray(tpl.fields)) parsedFields = tpl.fields;
          if (!hasContentSections && Array.isArray(tpl.contentSections)) {
            contentSections = tpl.contentSections;
          }
          if (!filenamePattern && typeof tpl.filenamePattern === "string" && tpl.filenamePattern.trim()) {
            filenamePattern = tpl.filenamePattern.trim();
          }
        }
      } catch (e: any) {
        console.error("[api/report-templates POST] parseReportTemplate 失败:", e?.message || e);
        parseError = e?.message || "模板解析失败";
      }
    }

    // 4. 落库
    const workspaceId = await resolveDefaultWorkspaceId();
    const template = await (prisma as any).reportTemplate.create({
      data: {
        workspaceId,
        name,
        description,
        docxBase64,
        docxText,
        filenamePattern,
        parsedFields: parsedFields != null ? JSON.stringify(parsedFields) : null,
        contentSections: contentSections != null ? JSON.stringify(contentSections) : null,
        placeholders: JSON.stringify(placeholders),
        ownerId: user.id,
      },
    });

    return NextResponse.json({
      ok: true,
      template: summarizeTemplate(template),
      ...(parseError ? { parseError } : {}),
    });
  } catch (e: any) {
    console.error("[api/report-templates POST] error:", e);
    return NextResponse.json(
      { ok: false, error: "create_failed", message: e?.message || "保存失败" },
      { status: 500 },
    );
  }
}
