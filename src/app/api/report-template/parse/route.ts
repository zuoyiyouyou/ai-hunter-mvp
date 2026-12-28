// AI Hunter 报告模板解析 API (D1 工具 #18 / T3.2)
// POST /api/report-template/parse
// 入参: { text: string, name?: string, description?: string, projectId?: string }
// 出参: { ok: true, template: {fields, filenamePattern, contentSections}, ... } | { error, message }
//
// 用途: 猎头公司上传 .docx 报告模板 → LLM 提取占位符字段 + 文件名模式 + 报告章节
//       供后续 D1 #4 (推荐) / D1 #6 (Offer) 报告生成时自动套用
//
// 鉴权: admin (用 x-user-id: u-9 走 requireAdmin)
//
// 这一步 (T3.2) 只做"上传解析" + 返 parsed template
// 不集成到 D1 #4 #6 (下个任务做)
// 不持久化到 ReportTemplate 表 (前端暂存即可,等集成任务再考虑存 DB)
//
// 关键约束:
//   - text 长度上限 16000 字符 (LLM 上下文保护)
//   - 走 MiniMax-M3 LLM (2 key failover, temperature 0.2)
//   - maxTokens 2500 (M3 reasoning model, 至少 2000)
//   - JSON 解析走 safeJsonParse 多轮 fallback
//   - 失败兜底: 返空 template + ok:true (前端能继续)

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
import { parseReportTemplate, emptyTemplate } from "@/lib/report-template-parser";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// 60s timeout - 模板一般 < 8000 字, 兜底给 60s 应对 M3 reasoning 慢
export const maxDuration = 60;

// ============== 配置 ==============

const MAX_TEXT_CHARS = 16_000;

// ============== 入口 ==============

export async function POST(req: NextRequest) {
  const t0 = Date.now();

  // ===== 1. 鉴权 (admin only) =====
  let user;
  try {
    user = requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // ===== 2. 解析 body =====
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "invalid_json", message: "请求体不是合法 JSON" },
      { status: 400 }
    );
  }

  // ===== 3. 入参校验 =====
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
  if (text.length > MAX_TEXT_CHARS) {
    return NextResponse.json(
      {
        ok: false,
        error: "text_too_long",
        message: `text 不能超过 ${MAX_TEXT_CHARS} 字符 (当前 ${text.length})`,
      },
      { status: 413 }
    );
  }

  // 可选字段
  const name = typeof body?.name === "string" ? body.name.trim() : null;
  const description = typeof body?.description === "string" ? body.description.trim() : null;
  const projectId = typeof body?.projectId === "string" ? body.projectId.trim() : null;

  // ===== 4. 调用解析 =====
  try {
    const result = await parseReportTemplate(text);

    return NextResponse.json({
      ok: true,
      name,
      description,
      projectId,
      template: result.template,
      originalLength: result.originalLength,
      model: result.model,
      durationMs: result.durationMs,
      totalDurationMs: Date.now() - t0,
      by: user.id,
    });
  } catch (err: any) {
    console.error("[api/report-template/parse] error:", err);
    const msg = err?.message || "模板解析失败";

    // LLM 全部 key 失败 → 503
    if (/所有 key 都失败|insufficient|quota|exceeded/i.test(msg)) {
      return NextResponse.json(
        { ok: false, error: "llm_unavailable", message: "AI 服务暂不可用,请稍后再试或联系管理员" },
        { status: 503 }
      );
    }
    // JSON 解析失败 → 502 (但 parseReportTemplate 已兜底, 这种情况基本不会发生)
    if (/JSON|safeJsonParse|所有 fallback/i.test(msg)) {
      return NextResponse.json(
        {
          ok: false,
          error: "llm_invalid_response",
          message: "AI 输出无法解析,请重试",
          template: emptyTemplate(),
          totalDurationMs: Date.now() - t0,
        },
        { status: 502 }
      );
    }
    // 文本过长 → 413
    if (/超过.*字符上限/.test(msg)) {
      return NextResponse.json(
        { ok: false, error: "text_too_long", message: msg },
        { status: 413 }
      );
    }
    // 其他 500
    return NextResponse.json(
      {
        ok: false,
        error: "parse_failed",
        message: msg,
        template: emptyTemplate(),
        totalDurationMs: Date.now() - t0,
      },
      { status: 500 }
    );
  }
}

export async function GET() {
  return NextResponse.json({
    ok: true,
    name: "AI Hunter 报告模板解析",
    version: "0.1.0",
    spec: "D1 #18 / T3.2 - 报告模板上传解析",
    inputSchema: {
      text: `string (模板文本, 必填, 上限 ${MAX_TEXT_CHARS} 字符; 前端可用 mammoth 把 .docx 转 text 后传入)`,
      name: "string? (模板名称, 可选, 供前端暂存展示)",
      description: "string? (模板描述, 可选)",
      projectId: "string? (关联项目 ID, 可选; 用于 D1 #4 #6 集成时按项目选模板)",
    },
    outputSchema: {
      ok: "boolean",
      name: "string | null",
      description: "string | null",
      projectId: "string | null",
      template: {
        fields: "Array<{key, label, order}> (字段列表, key 为英文 snake_case, label 为中文)",
        filenamePattern: "string (文件名模式, 含 {candidate_name} {date} 等占位符)",
        contentSections: "Array<{heading, bodyTemplate}> (报告章节列表, 按顺序)",
      },
      originalLength: "number (模板文本长度)",
      model: "string (LLM 模型名)",
      durationMs: "number (LLM 调用耗时)",
    },
    nextSteps: [
      "前端拿到 template 后, 暂存到 Zustand / localStorage",
      "D1 #4 recommend 生成报告末尾, 用 template 套用 → 返 .docx",
      "D1 #6 offer advisor 生成报告末尾, 用 template 套用 → 返 .docx",
      "后续可持久化到 ReportTemplate 表 (D1 #18 后端已建)",
    ],
    auth: "HMAC session cookie ai-hunter-session + admin 角色 (生产不接受 x-user-id 头)",
  });
}
