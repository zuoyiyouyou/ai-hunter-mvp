// AI Hunter · P1-2 AI 推荐报告 导出 API
//
// GET /api/fcg-recommend/[id]/export?format=md|txt|docx[&templateId=xxx]
//   → 导出 markdown (默认) / 纯文本 / word (.docx)
//   → docx 带 templateId 时优先套用模板占位符, 否则回退标准 7 段版式
//
// 鉴权: advisor+

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { parseSections, RECOMMENDATION_LABELS, INTERVIEW_STAGE_LABELS } from "@/lib/fcg-recommend";
import {
  buildReportDocx,
  buildPlaceholderValues,
  buildDocxFromTemplate,
  listPlaceholdersFromDocxBase64,
  listLabelSlotsFromDocxBase64,
  listLabelSlotsFromDocxBuffer,
  buildDocxFromLabelTemplate,
  buildDocxFromLabelTemplateBuffer,
} from "@/lib/docx-export";
import { fillLabelTemplate } from "@/lib/label-template-fill";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// 标签模板导出需要一次 LLM 填充内容
export const maxDuration = 180;

function shanghaiDate(input: any): string {
  const d = input instanceof Date ? input : new Date(input);
  if (isNaN(d.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

function buildContentDisposition(id: string, ext: string, displayFilename: string): string {
  const asciiFilename = `report-${String(id).replace(/[^A-Za-z0-9_-]/g, "_")}.${ext}`;
  return `attachment; filename="${asciiFilename}"; filename*=UTF-8''${encodeURIComponent(displayFilename)}`;
}

function buildMarkdown(report: any, sections: any): string {
  const lines: string[] = [];
  const recLabel = RECOMMENDATION_LABELS[report.recommendation as keyof typeof RECOMMENDATION_LABELS] || report.recommendation;
  const overallScore = report.overallScore ?? "?";
  const matchScore = report.matchScore ?? "—";
  const confidence = report.confidence ? (report.confidence * 100).toFixed(0) + "%" : "?";

  // 品牌页眉 (docx 同款两行; txt 会去掉 ** 标记)
  lines.push(`**左宜右有**`);
  lines.push(`AI Hunter · 智能猎头系统`);
  lines.push(``);
  lines.push(`# ${report.title}`);
  lines.push(``);
  lines.push(`> **报告生成时间**: ${new Date(report.createdAt).toLocaleString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" })}`);
  lines.push(`> **LLM 模型**: \`${report.model}\``);
  lines.push(`> **综合评分**: **${overallScore}** / 100 · **匹配度**: **${matchScore}** / 100 · **AI 置信度**: ${confidence}`);
  lines.push(`> **推荐结论**: **${recLabel}** (${report.recommendation})`);
  lines.push(``);
  lines.push(`---`);
  lines.push(``);

  // 一、基本信息
  lines.push(`## 一、基本信息`);
  lines.push(``);
  const b = sections.basicInfo || {};
  lines.push(`| 字段 | 值 |`);
  lines.push(`| --- | --- |`);
  lines.push(`| 姓名 | ${b.name || "—"} |`);
  lines.push(`| 性别 | ${b.gender || "—"} |`);
  lines.push(`| 年龄 | ${b.age ?? "—"} |`);
  lines.push(`| 最高学历 | ${b.education || "—"} |`);
  lines.push(`| 工作年限 | ${b.workYears ?? "—"} 年 |`);
  lines.push(`| 专业 | ${b.major || "—"} |`);
  lines.push(`| 毕业院校 | ${b.school || "—"} |`);
  lines.push(`| 目前所在地 | ${b.location || "—"} |`);
  lines.push(``);

  // 二、自我评价
  lines.push(`## 二、自我评价`);
  lines.push(``);
  lines.push(sections.selfEvaluation || "—");
  lines.push(``);

  // 三、教育背景
  lines.push(`## 三、教育背景`);
  lines.push(``);
  const edu = sections.education || [];
  if (edu.length === 0) {
    lines.push(`—`);
  } else {
    lines.push(`| 时间 | 学校 | 专业 | 学位 |`);
    lines.push(`| --- | --- | --- | --- |`);
    for (const e of edu) {
      lines.push(`| ${e.period || "—"} | ${e.school || "—"} | ${e.major || "—"} | ${e.degree || "—"} |`);
    }
  }
  lines.push(``);

  // 四、薪资状况
  lines.push(`## 四、薪资状况`);
  lines.push(``);
  lines.push(`- **目前薪资**: ${sections.salary?.current || "—"}`);
  lines.push(`- **期望薪资**: ${sections.salary?.expected || "—"}`);
  lines.push(``);

  // 五、工作经历
  lines.push(`## 五、工作经历`);
  lines.push(``);
  const work = sections.workExperience || [];
  if (work.length === 0) {
    lines.push(`—`);
  } else {
    work.forEach((w: any, i: number) => {
      lines.push(`### ${i + 1}. ${w.company || "—"} · ${w.position || "—"}`);
      lines.push(``);
      lines.push(`- **时间**: ${w.period || "—"}`);
      if (w.reportTo) lines.push(`- **汇报对象**: ${w.reportTo}`);
      if (w.subordinates) lines.push(`- **下属**: ${w.subordinates}`);
      if (w.responsibilities?.length) {
        lines.push(`- **主要职责**:`);
        for (const r of w.responsibilities) lines.push(`  - ${r}`);
      }
      if (w.achievements?.length) {
        lines.push(`- **核心业绩**:`);
        for (const a of w.achievements) lines.push(`  - ${a}`);
      }
      if (w.reason) lines.push(`- **离职原因**: ${w.reason}`);
      lines.push(``);
    });
  }

  // 六、主要项目
  lines.push(`## 六、主要项目`);
  lines.push(``);
  const projects = sections.projects || [];
  if (projects.length === 0) {
    lines.push(`—`);
  } else {
    projects.forEach((p: any, i: number) => {
      lines.push(`### ${i + 1}. ${p.name || "—"} (${p.period || "—"})`);
      lines.push(``);
      lines.push(`- **角色**: ${p.role || "—"}`);
      lines.push(`- **描述**: ${p.description || "—"}`);
      lines.push(``);
    });
  }

  // 七、AI 推荐评估
  lines.push(`## 七、AI 推荐评估`);
  lines.push(``);
  const rec = sections.aiRecommendation || {};
  lines.push(`### 优势`);
  for (const s of rec.strengths || []) lines.push(`- ${s}`);
  lines.push(``);
  lines.push(`### 顾虑`);
  for (const c of rec.concerns || []) lines.push(`- ${c}`);
  lines.push(``);
  lines.push(`### 关键观察`);
  for (const k of rec.keyPoints || []) lines.push(`- ${k}`);
  lines.push(``);

  // 八、补充维度 (可选)
  const supplement: string[] = [];
  if (report.profileMatch != null) {
    supplement.push(`- **画像匹配度**: ${report.profileMatch} / 100`);
  }
  if (report.interviewStage) {
    const stageLabel =
      INTERVIEW_STAGE_LABELS[report.interviewStage as keyof typeof INTERVIEW_STAGE_LABELS] ||
      report.interviewStage;
    supplement.push(`- **面试阶段**: ${stageLabel} (${report.interviewStage})`);
  }
  if (report.offerProbability != null) {
    supplement.push(`- **Offer 概率**: ${Math.round(Number(report.offerProbability) * 100)}%`);
  }
  if (report.offerProbabilityReason) {
    supplement.push(`- **Offer 概率理由**: ${report.offerProbabilityReason}`);
  }
  if (supplement.length > 0) {
    lines.push(`## 八、补充维度`);
    lines.push(``);
    lines.push(...supplement);
    lines.push(``);
  }

  lines.push(`---`);
  lines.push(``);
  lines.push(`*本报告由 左宜右有 · AI Hunter 自动生成 · 仅供内部推荐使用 · 转发客户前请二次审核*`);
  lines.push(``);

  return lines.join("\n");
}

export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
  void user;

  const url = new URL(req.url);
  const format = (url.searchParams.get("format") || "md").toLowerCase();
  if (!["md", "txt", "docx"].includes(format)) {
    return NextResponse.json(
      { ok: false, error: "invalid_format", message: "format 必须是 md、txt 或 docx" },
      { status: 400 },
    );
  }
  const templateId = (url.searchParams.get("templateId") || "").trim();

  try {
    const report = await prisma.fcgRecommendReport.findUnique({
      where: { id: params.id },
      include: {
        candidate: { select: { name: true } },
      },
    });
    if (!report) {
      return NextResponse.json({ ok: false, error: "not_found" }, { status: 404 });
    }

    // 2026-12-29: 手动上传的推荐报告没有 7 段 sections, 不走导出; 直接下载报告附件即可
    if ((report as any).source === "manual") {
      return NextResponse.json(
        {
          ok: false,
          error: "manual_report_not_exportable",
          message: "手动上传的推荐报告无需导出，请直接下载报告附件",
        },
        { status: 400 },
      );
    }

    const sections = parseSections(report.sections);
    if (!sections) {
      return NextResponse.json({ ok: false, error: "sections_invalid" }, { status: 500 });
    }

    const candidateName =
      (sections as any).basicInfo?.name || report.candidate?.name || "候选人";
    const reportDate = shanghaiDate(report.createdAt) || new Date().toISOString().slice(0, 10);
    const displayBase = `${report.clientName || "客户"}-${candidateName}-推荐报告-${reportDate}`;

    if (format === "docx") {
      let docx: Buffer | null = null;
      if (templateId) {
        const template = await (prisma as any).reportTemplate.findUnique({
          where: { id: templateId },
        });
        if (!template) {
          return NextResponse.json(
            { ok: false, error: "template_not_found", message: "模板不存在" },
            { status: 404 },
          );
        }
        const templateBase64 = typeof template.docxBase64 === "string" ? template.docxBase64 : "";
        if (templateBase64) {
          try {
            const placeholderKeys = listPlaceholdersFromDocxBase64(templateBase64);
            if (placeholderKeys.length > 0) {
              let buf = buildDocxFromTemplate(templateBase64, buildPlaceholderValues(report, sections));
              // 混合模板: {{key}} 替换后再处理残留的 [ xxx ] 标签空位
              const labelSlots = listLabelSlotsFromDocxBuffer(buf);
              if (labelSlots.length > 0) {
                const fill = await fillLabelTemplate(report, sections, labelSlots);
                if (fill.filledSlots > 0) buf = buildDocxFromLabelTemplateBuffer(buf, fill.values);
              }
              docx = buf;
            } else {
              const labelSlots = listLabelSlotsFromDocxBase64(templateBase64);
              if (labelSlots.length > 0) {
                const fill = await fillLabelTemplate(report, sections, labelSlots);
                console.info(
                  "[api/fcg-recommend/[id]/export] label template fill:",
                  JSON.stringify({
                    templateId,
                    total: fill.totalSlots,
                    filled: fill.filledSlots,
                    overrides: fill.deterministicOverrides,
                    source: fill.source,
                    error: fill.error || "",
                  }),
                );
                if (fill.filledSlots > 0) {
                  docx = buildDocxFromLabelTemplate(templateBase64, fill.values);
                }
              }
            }
          } catch (e: any) {
            console.error(
              "[api/fcg-recommend/[id]/export GET] template apply failed, fallback to standard docx:",
              e?.message || e,
            );
            docx = null;
          }
        }
      }
      if (!docx) docx = buildReportDocx(report, sections);
      return new NextResponse(new Uint8Array(docx), {
        status: 200,
        headers: {
          "Content-Type":
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          "Content-Disposition": buildContentDisposition(params.id, "docx", `${displayBase}.docx`),
        },
      });
    }

    const md = buildMarkdown(report, sections);

    if (format === "md") {
      return new NextResponse(md, {
        status: 200,
        headers: {
          "Content-Type": "text/markdown; charset=utf-8",
          "Content-Disposition": buildContentDisposition(params.id, "md", `${displayBase}.md`),
        },
      });
    } else {
      // txt: 去 markdown 标记的简化版
      const txt = md
        .replace(/^#+\s+/gm, "")
        .replace(/\*\*/g, "")
        .replace(/`/g, "")
        .replace(/^---\n/gm, "=========\n")
        .replace(/^---\s*$/gm, "=========");
      return new NextResponse(txt, {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Disposition": buildContentDisposition(params.id, "txt", `${displayBase}.txt`),
        },
      });
    }
  } catch (e: any) {
    console.error("[api/fcg-recommend/[id]/export GET] error:", e);
    return NextResponse.json({
      ok: false,
      error: "export_failed",
      message: e?.message || "导出失败",
    }, { status: 500 });
  }
}
