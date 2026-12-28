// AI Hunter · 报告同步飞书 API (D1 #18 v1.1 升级 / T2.2 飞书做深)
// POST /api/report/sync
// Body: {
//   candidateId: string (必填),
//   candidateName: string (必填),
//   projectName: string (必填),
//   clientName: string (必填),
//   companyName?: string,
//   position?: string,
//   reportType: "recommend" | "offer" | "resume" | "risk" (必填),
//   reportText: string (必填, 报告内容),
//   reportSummary?: string (报告摘要, 可选, 默认截取 reportText 前 300 字),
//   advisorFeishuId?: string,
// }
// Response: { ok: true, messageId, fieldCount, filename, durationMs, card }
//          | { ok: false, error, message }
//
// 权限: admin only
//
// 流程:
//   1) 鉴权 (admin)
//   2) 解析 body + 入参校验
//   3) 调 feishu-report-sync.ts 的 syncReportToFeishu
//   4) 返 { ok, messageId, fieldCount, filename, card, durationMs }
//
// 与已有 D1 #4 recommend / D1 #6 offer 的关系:
//   - D1 #4 recommend 路由自动调 notifyRecommend 推"推荐"卡片 (不走本 API)
//   - D1 #6 offer 路由自动调 notifyOffer 推"Offer 决策"卡片 (不走本 API)
//   - 本 API 是 **D1 #18 报告模板** 专用入口,推"报告"卡片 (用 parseTemplate 提取字段)
//
// 用途 (维护者敲定 2026-07-17):
//   1) 报告生成端点 (后续 T3.x) 落库后,自动调本 API 推飞书
//   2) 管理员手动触发: "把这份报告同步给维护者飞书"
//   3) 与 D1 #4 #6 互补: D1 #18 模板解析的字段 (candidate_name/project_name/...) 渲染卡片

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
import { syncReportToFeishu, type ReportData } from "@/lib/feishu-report-sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// 90s timeout — parseTemplate 走 LLM (M3 reasoning), 单次 30-60s, 留余量
export const maxDuration = 90;

// ============== 配置 ==============

const MAX_REPORT_CHARS = 16_000; // 跟 report-template-parser 上限对齐

// ============== GET 入口 (API 元信息) ==============

export async function GET() {
  return NextResponse.json({
    ok: true,
    name: "AI Hunter 报告同步飞书",
    version: "0.1.0",
    spec: "D1 #18 v1.1 / T2.2 飞书做深",
    inputSchema: {
      candidateId: "string (必填, 用于'查看完整报告'按钮 URL)",
      candidateName: "string (必填)",
      projectName: "string (必填)",
      clientName: "string (必填)",
      companyName: "string? (可选, 兜底用)",
      position: "string? (可选)",
      reportType: `"recommend" | "offer" | "resume" | "risk" (必填)`,
      reportText: `string (必填, 报告正文, 上限 ${MAX_REPORT_CHARS} 字符)`,
      reportSummary: "string? (可选, 报告摘要, 默认截取 reportText 前 300 字)",
      advisorFeishuId: "string? (可选, 推送给顾问, 兜底 FEISHU_AI_HUNTER_USER_OPEN_ID)",
    },
    outputSchema: {
      ok: "boolean",
      messageId: "string (飞书 message_id, ok=true 时)",
      fieldCount: "number (parseTemplate 提取的字段数)",
      filename: "string (基于模板 filenamePattern 生成的文件名)",
      durationMs: "number (总耗时)",
      card: "object (卡片 JSON, 供调试 / 复用)",
    },
    auth: "HMAC session cookie ai-hunter-session + admin 角色 (生产不接受 x-user-id 头)",
    nextSteps: [
      "D1 #4 recommend 落库后自动调本 API (T3.x 集成)",
      "D1 #6 offer 落库后自动调本 API (T3.x 集成)",
      "报告模板解析 (T3.2 已入库) + 本 API = 完整报告同步链路",
    ],
  });
}

// ============== POST 入口 ==============

export async function POST(req: NextRequest) {
  const t0 = Date.now();

  // 1. 鉴权 (admin only)
  try {
    requireAdmin(req);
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
  if (!body || typeof body !== "object") {
    return NextResponse.json(
      { ok: false, error: "invalid_body", message: "请求体必须为 JSON 对象" },
      { status: 400 }
    );
  }

  const candidateId = String(body.candidateId || "").trim();
  const candidateName = String(body.candidateName || "").trim();
  const projectName = String(body.projectName || "").trim();
  const clientName = String(body.clientName || "").trim();
  const reportType = String(body.reportType || "").trim();
  const reportText = String(body.reportText || "");

  if (!candidateId) {
    return NextResponse.json(
      { ok: false, error: "missing_candidate_id", message: "candidateId 必填" },
      { status: 400 }
    );
  }
  if (!candidateName) {
    return NextResponse.json(
      { ok: false, error: "missing_candidate_name", message: "candidateName 必填" },
      { status: 400 }
    );
  }
  if (!projectName) {
    return NextResponse.json(
      { ok: false, error: "missing_project_name", message: "projectName 必填" },
      { status: 400 }
    );
  }
  if (!clientName) {
    return NextResponse.json(
      { ok: false, error: "missing_client_name", message: "clientName 必填" },
      { status: 400 }
    );
  }
  if (!reportType) {
    return NextResponse.json(
      { ok: false, error: "missing_report_type", message: "reportType 必填 (recommend/offer/resume/risk)" },
      { status: 400 }
    );
  }
  if (!["recommend", "offer", "resume", "risk"].includes(reportType)) {
    return NextResponse.json(
      { ok: false, error: "invalid_report_type", message: `reportType 必须是 recommend/offer/resume/risk, 实际 ${reportType}` },
      { status: 400 }
    );
  }
  if (!reportText.trim()) {
    return NextResponse.json(
      { ok: false, error: "missing_report_text", message: "reportText 必填" },
      { status: 400 }
    );
  }
  if (reportText.length > MAX_REPORT_CHARS) {
    return NextResponse.json(
      {
        ok: false,
        error: "report_text_too_long",
        message: `reportText 不能超过 ${MAX_REPORT_CHARS} 字符 (实际 ${reportText.length})`,
      },
      { status: 413 }
    );
  }

  // 4. 构造 ReportData
  const reportData: ReportData = {
    candidateId,
    candidateName,
    projectName,
    clientName,
    companyName: typeof body.companyName === "string" ? body.companyName.trim() : undefined,
    position: typeof body.position === "string" ? body.position.trim() : undefined,
    reportType: reportType as ReportData["reportType"],
    reportText,
    reportSummary: typeof body.reportSummary === "string" ? body.reportSummary : undefined,
    advisorFeishuId: typeof body.advisorFeishuId === "string" ? body.advisorFeishuId : undefined,
  };

  // 5. 调 syncReportToFeishu
  try {
    const result = await syncReportToFeishu(reportData);

    if (!result.ok) {
      // 飞书推送失败: 返 502 / 503 (不阻塞, 但提示原因)
      const status =
        result.error === "send_failed" ? 502 :
        result.error === "no_secret" ? 503 :
        500;
      return NextResponse.json(
        {
          ok: false,
          error: result.error,
          message: result.errorMessage,
          fieldCount: result.fieldCount,
          filename: result.filename,
          totalDurationMs: Date.now() - t0,
        },
        { status }
      );
    }

    return NextResponse.json({
      ok: true,
      messageId: result.messageId,
      fieldCount: result.fieldCount,
      filename: result.filename,
      durationMs: result.durationMs,
      totalDurationMs: Date.now() - t0,
      card: result.card,
    });
  } catch (e: any) {
    console.error("[api/report/sync] 异常:", e);
    return NextResponse.json(
      {
        ok: false,
        error: "internal_error",
        message: e?.message?.slice(0, 300) || "未知错误",
        totalDurationMs: Date.now() - t0,
      },
      { status: 500 }
    );
  }
}
