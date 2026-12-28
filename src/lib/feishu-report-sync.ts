// AI Hunter · 报告模板同步飞书 (D1 #18 v1.1 升级 / T2.2 飞书做深)
// 规格: 7-ai-tools-spec/18-report-template-parse.md (v1.1)
//
// 背景 (维护者敲定 2026-07-17, T2.2):
//   D1 #18 报告模板解析 (T3.2) 完成后,生成的报告需要自动推到飞书
//   - 走 report-template-parser 的 parseTemplate 提取字段
//   - 构造蓝色报告卡片 (header.blue + 字段列表 + "查看完整报告" 按钮)
//   - 推飞书: sendNotifyCard → FEISHU_AI_HUNTER_USER_OPEN_ID (兜底) / advisorFeishuId
//
// 设计要点:
//   1) **不重复 LLM 调用** — 报告文本是已生成的,直接用 parseTemplate 提取占位符字段
//      (parseTemplate 本身会调 LLM, 跟 generateRecommendations 共用即可)
//   2) **缺 FEISHU_AI_HUNTER_APP_SECRET 不阻塞** — 返 ok:false + 详细 error, 报告本身仍生成
//   3) **卡片结构**: 蓝色 header (template=blue) + 字段列表 (按 fields[].order 排) +
//      报告前 300 字摘要 + "查看完整报告" 按钮 (URL 链接到 /advisor/candidates/{id}/report)
//   4) **接收人**: 默认 FEISHU_AI_HUNTER_USER_OPEN_ID, 可指定 advisorFeishuId
//
// 数据流:
//   report generated →
//     1. 业务路由(报告生成端点) → 调 syncReportToFeishu({...})
//     2. syncReportToFeishu → parseTemplate(reportText) → extractFields → buildReportCard
//     3. sendNotifyCard → 飞书 OpenAPI → 卡片进维护者 / 顾问 私聊
//
// 与 D1 #4 (recommend) / D1 #6 (offer) 的区别:
//   - D1 #4 推的是"推荐"卡片 (用 notifyRecommend, 字段是 recommendations[])
//   - D1 #6 推的是"Offer 决策"卡片 (用 notifyOffer, 字段是 recommendedOffer 等)
//   - 本模块推的是"报告"卡片 (用 parseTemplate 提取的 fields 渲染, 通用模板)
//
// 复用:
//   - feishu-notify.ts: sendNotifyCard (不修改)
//   - report-template-parser.ts: parseTemplate (不修改, 但本模块需要它提取字段)
//   - prisma.ts: 查 candidate.feishuUserId (用于 advisorFeishuId)

import { sendNotifyCard, type FeishuNotifyResult } from "./feishu-notify.ts";
import { parseReportTemplate, generateFilename, emptyTemplate, type ParsedTemplate, type TemplateField } from "./report-template-parser.ts";

// ============== 类型 ==============

/** 报告卡片接收的数据 */
export interface ReportData {
  /** 候选人 ID (用于"查看完整报告"按钮 URL) */
  candidateId: string;
  /** 候选人姓名 */
  candidateName: string;
  /** 项目名 */
  projectName: string;
  /** 客户名 (公司名) */
  clientName: string;
  /** 猎企/公司名 (用于 filename 兜底) */
  companyName?: string;
  /** 岗位名 */
  position?: string;
  /** 报告类型 (推荐 / Offer / 简历 / 风险) */
  reportType: "recommend" | "offer" | "resume" | "risk";
  /** 报告文本 (含占位符或已生成内容, parseTemplate 会自动提取字段) */
  reportText: string;
  /** 已生成的报告正文 (不含占位符, 用于卡片摘要展示) */
  reportSummary?: string;
  /** 顾问的飞书 open_id (可选, 不传则推 FEISHU_AI_HUNTER_USER_OPEN_ID) */
  advisorFeishuId?: string;
  /** 报告生成时间 (用于卡片时间戳) */
  generatedAt?: string;
}

/** 单条报告同步结果 */
export interface SyncReportToFeishuResult {
  ok: boolean;
  /** 飞书 message_id (成功时) */
  messageId?: string;
  /** 卡片 JSON (供 caller 调试 / 复用) */
  card?: Record<string, unknown>;
  /** 提取的字段数 */
  fieldCount?: number;
  /** 生成的文件名(基于模板 filenamePattern) */
  filename?: string;
  /** 错误码 (no_secret / llm_failed / send_failed) */
  error?: string;
  /** 错误描述 */
  errorMessage?: string;
  /** 同步耗时 (ms) */
  durationMs?: number;
}

// ============== 常量 ==============

/** "查看完整报告" 按钮的 URL 前缀 (维护者指定: /advisor/candidates/{id}/report) */
const REPORT_DETAIL_URL_BASE = "/advisor/candidates";

/** 报告摘要最大展示字符数 (避免卡片过长) */
const MAX_SUMMARY_CHARS = 300;

/** 报告卡片标题前缀 */
const REPORT_CARD_TITLE = "📊 候选人报告";

// ============== 工具: 字段值提取 ==============

/**
 * 从 reportText 提取字段值
 * 策略:
 *   1. 若 reportText 中含 {field_key} 占位符 → 用兜底值 (从 ReportData 上下文推)
 *   2. 若 reportText 中含 "字段: 值" 形式 → 用正则提取
 *   3. 否则返 null (卡片用 "-")
 *
 * 输入: template + reportData + reportText
 * 输出: Record<key, value | null>
 */
export function extractFieldValues(
  template: ParsedTemplate,
  data: ReportData,
  reportText: string
): Record<string, string> {
  const values: Record<string, string> = {};

  // 1. 兜底映射: ReportData 字段 → template key
  const fallbackMap: Record<string, string> = {
    candidate_name: data.candidateName,
    project_name: data.projectName,
    client_name: data.clientName,
    company_name: data.companyName || data.clientName,
    position: data.position || "",
    date: new Date().toISOString().slice(0, 10),
  };

  // 2. 尝试从 reportText 提取 "字段: 值" 形式
  for (const field of template.fields) {
    const fb = fallbackMap[field.key];
    // a) 优先从 reportText 正则提取
    const pattern = new RegExp(
      `${field.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*[::]\\s*([^\\n\\r]+)`,
      "i"
    );
    const m = reportText.match(pattern);
    if (m && m[1]) {
      values[field.key] = m[1].trim();
      continue;
    }
    // b) 兜底用 ReportData
    values[field.key] = fb || "";
  }

  return values;
}

// ============== 工具: 卡片构造 ==============

/**
 * 构造报告卡片 JSON
 * 结构 (维护者敲定):
 *   - header.template = "blue"
 *   - header.title = "📊 候选人报告 - {candidateName}"
 *   - 元素 1: 候选人/项目/客户/公司/职位/日期 (按 template.fields 顺序)
 *   - 元素 2: 报告摘要 (前 300 字)
 *   - 元素 3: 行动按钮 "查看完整报告" (URL → /advisor/candidates/{id}/report)
 *   - 元素 4: 底部 note (AI Hunter 自动推送)
 */
export function buildReportCard(
  data: ReportData,
  template: ParsedTemplate,
  fieldValues: Record<string, string>
): Record<string, unknown> {
  // 字段列表 (按 order 排, 取前 8 个避免卡片过长)
  const sortedFields = [...template.fields]
    .sort((a, b) => a.order - b.order)
    .slice(0, 8);
  const fieldLines = sortedFields
    .map((f) => `- **${f.label}** · ${fieldValues[f.key] || "-"}`)
    .join("\n");

  // 报告摘要
  const summary = (data.reportSummary || data.reportText || "")
    .slice(0, MAX_SUMMARY_CHARS)
    .trim();
  const summaryText = summary + (summary.length === MAX_SUMMARY_CHARS ? "..." : "");

  // 报告类型中文
  const reportTypeLabel: Record<ReportData["reportType"], string> = {
    recommend: "推荐报告",
    offer: "Offer 决策报告",
    resume: "简历评估报告",
    risk: "风险评估报告",
  };

  // 报告详情 URL
  const detailUrl = `${REPORT_DETAIL_URL_BASE}/${data.candidateId}/report`;
  const generatedAt = data.generatedAt || new Date().toISOString();

  return {
    config: { wide_screen_mode: true },
    header: {
      template: "blue",
      title: {
        tag: "plain_text",
        content: `${REPORT_CARD_TITLE} · ${data.candidateName}`,
      },
    },
    elements: [
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content:
            `**报告类型** · ${reportTypeLabel[data.reportType]}\n` +
            `**候选人** · ${data.candidateName}\n` +
            `**项目** · ${data.projectName}\n` +
            `**客户** · ${data.clientName}\n` +
            `**生成时间** · ${generatedAt}`,
        },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `**📋 关键字段**\n${fieldLines || "(无)"}`,
        },
      },
      ...(summaryText ? [
        { tag: "hr" },
        {
          tag: "div",
          text: {
            tag: "lark_md",
            content: `**📄 报告摘要**\n${summaryText}`,
          },
        },
      ] : []),
      { tag: "hr" },
      {
        tag: "action",
        actions: [
          {
            tag: "button",
            text: { tag: "plain_text", content: "查看完整报告" },
            type: "primary",
            url: detailUrl,
          },
        ],
      },
      { tag: "hr" },
      {
        tag: "note",
        elements: [
          {
            tag: "plain_text",
            content: "AI Hunter · D1 #18 报告同步 · T2.2 飞书做深",
          },
        ],
      },
    ],
  };
}

// ============== 主入口: syncReportToFeishu ==============

/**
 * 同步报告到飞书
 *
 * 流程:
 *   1) parseTemplate(reportText) — 提取占位符字段 (走 LLM, 已有 failover)
 *   2) extractFieldValues — 从 reportText 提取字段值
 *   3) generateFilename — 基于 template.filenamePattern + 字段值生成文件名
 *   4) buildReportCard — 构造蓝色卡片
 *   5) sendNotifyCard — 推飞书 (走 feishu-notify.ts)
 *
 * @param data 报告数据
 * @returns 同步结果 (含 ok / messageId / card / fieldCount / filename / error)
 */
export async function syncReportToFeishu(
  data: ReportData
): Promise<SyncReportToFeishuResult> {
  const t0 = Date.now();

  // 1. 入参校验
  if (!data || typeof data !== "object") {
    return {
      ok: false,
      error: "invalid_data",
      errorMessage: "ReportData 必填",
      durationMs: Date.now() - t0,
    };
  }
  if (!data.candidateName || !data.projectName) {
    return {
      ok: false,
      error: "missing_candidate_or_project",
      errorMessage: "candidateName / projectName 必填",
      durationMs: Date.now() - t0,
    };
  }
  if (!data.reportText || typeof data.reportText !== "string") {
    return {
      ok: false,
      error: "missing_report_text",
      errorMessage: "reportText 必填 (报告内容)",
      durationMs: Date.now() - t0,
    };
  }

  // 2. parseTemplate — 提取字段 (走 LLM, 失败兜底 emptyTemplate)
  let parseResult;
  try {
    parseResult = await parseReportTemplate(data.reportText);
  } catch (e: any) {
    // parseTemplate 内部已兜底,这里只是双保险
    console.warn(`[feishu-report-sync] parseTemplate throw: ${e?.message?.slice(0, 200)}`);
    parseResult = {
      template: emptyTemplate(),
      originalLength: data.reportText.length,
      durationMs: 0,
      model: "fallback",
    };
  }
  const template = parseResult.template;

  // 3. 提取字段值
  const fieldValues = extractFieldValues(template, data, data.reportText);

  // 4. 生成文件名 (基于 template.filenamePattern)
  let filename = "";
  try {
    filename = generateFilename(template, fieldValues);
  } catch {
    filename = `${data.candidateName}-${new Date().toISOString().slice(0, 10)}.docx`;
  }

  // 5. 构造卡片
  const card = buildReportCard(data, template, fieldValues);

  // 6. 推飞书
  let result: FeishuNotifyResult;
  try {
    result = await sendNotifyCard(card, data.advisorFeishuId);
  } catch (e: any) {
    return {
      ok: false,
      error: "send_failed",
      errorMessage: e?.message?.slice(0, 200) || "sendNotifyCard 异常",
      card,
      fieldCount: template.fields.length,
      filename,
      durationMs: Date.now() - t0,
    };
  }

  if (!result.ok) {
    return {
      ok: false,
      error: "send_failed",
      errorMessage: result.error || "飞书推送失败",
      card,
      fieldCount: template.fields.length,
      filename,
      durationMs: Date.now() - t0,
    };
  }

  return {
    ok: true,
    messageId: result.messageId,
    card,
    fieldCount: template.fields.length,
    filename,
    durationMs: Date.now() - t0,
  };
}

// ============== 工具: ReportData 工厂 ==============

/**
 * 从候选人和项目构建 ReportData (供 D1 #4 recommend / D1 #6 offer 集成用)
 * 简化调用方代码,统一格式
 */
export function buildReportDataFromContext(ctx: {
  candidateId: string;
  candidateName: string;
  projectName: string;
  clientName: string;
  companyName?: string;
  position?: string;
  reportType: ReportData["reportType"];
  reportText: string;
  reportSummary?: string;
  advisorFeishuId?: string;
}): ReportData {
  return {
    candidateId: ctx.candidateId,
    candidateName: ctx.candidateName,
    projectName: ctx.projectName,
    clientName: ctx.clientName,
    companyName: ctx.companyName,
    position: ctx.position,
    reportType: ctx.reportType,
    reportText: ctx.reportText,
    reportSummary: ctx.reportSummary,
    advisorFeishuId: ctx.advisorFeishuId,
    generatedAt: new Date().toISOString(),
  };
}

// ============== 导出模板字段列表 (供测试用) ==============

/** 测试用: 构造简单模板 (不走 LLM) */
export function buildSimpleTemplate(fields: Array<{ key: string; label: string; order: number }>): ParsedTemplate {
  return {
    fields: fields.map((f): TemplateField => ({
      key: f.key,
      label: f.label,
      order: f.order,
    })),
    filenamePattern: "{candidate_name}-{date}.docx",
    contentSections: [],
  };
}
