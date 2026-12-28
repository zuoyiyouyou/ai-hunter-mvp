"use client";

// AI Hunter · 推荐报告导出条 (2026-12-15)
//
// 职责: 导出 Word (可带模板) / md / txt, 以及跳转打印 / 存 PDF 页面。
// 模板列表首次挂载时从 GET /api/report-templates 拉取 (需登录 cookie);
// 接口失败或无模板时静默退回「标准版式」, 不阻塞导出。
//
// 导出契约:
//   GET /api/fcg-recommend/[id]/export?format=docx[&templateId=<模板id>]
//   不带 templateId 即标准 Word 版式。

import { useEffect, useState } from "react";
import { Select } from "@/components/ds";

export type ReportExportBarProps = {
  reportId: string;
};

type ReportTemplate = {
  id: string;
  name: string;
};

export function ReportExportBar({ reportId }: ReportExportBarProps) {
  const [templates, setTemplates] = useState<ReportTemplate[]>([]);
  const [templateId, setTemplateId] = useState("");

  useEffect(() => {
    let cancelled = false;
    fetch("/api/report-templates", { credentials: "same-origin" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data?.ok || !Array.isArray(data.templates)) return;
        const list: ReportTemplate[] = data.templates
          .filter(
            (t: any) =>
              t && typeof t.id === "string" && typeof t.name === "string",
          )
          .map((t: any) => ({ id: t.id as string, name: t.name as string }));
        setTemplates(list);
      })
      .catch(() => {
        // 模板接口不可用时只保留「标准版式」, 不做任何报错提示
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const templateOptions = [
    { value: "", label: "标准版式" },
    ...templates.map((t) => ({ value: t.id, label: t.name })),
  ];

  const encodedId = encodeURIComponent(reportId);
  const docxHref = `/api/fcg-recommend/${encodedId}/export?format=docx${
    templateId ? `&templateId=${encodeURIComponent(templateId)}` : ""
  }`;
  const mdHref = `/api/fcg-recommend/${encodedId}/export?format=md`;
  const txtHref = `/api/fcg-recommend/${encodedId}/export?format=txt`;
  const printHref = `/fcg-recommend/${encodedId}/print`;

  return (
    <div className="ai-row uim-reb-row">
      <div className="uim-reb-selectwrap">
        <Select
          aria-label="导出模板"
          options={templateOptions}
          value={templateId}
          onChange={(e) => setTemplateId(e.target.value)}
          className="uim-reb-select"
        />
      </div>
      <a
        href={docxHref}
        className="ds-btn ds-btn--primary ds-btn--sm"
        title={
          templateId
            ? "使用模板导出时会自动填充模板占位符/标签空位，约需 10-30 秒"
            : undefined
        }
      >
        导出 Word
      </a>
      <a href={mdHref} className="ds-btn ds-btn--default ds-btn--sm">
        导出 md
      </a>
      <a href={txtHref} className="ds-btn ds-btn--default ds-btn--sm">
        导出 txt
      </a>
      <a
        href={printHref}
        target="_blank"
        rel="noopener noreferrer"
        className="ds-btn ds-btn--default ds-btn--sm"
        title="打开打印页面，可在浏览器里存为 PDF"
      >
        打印 / 存 PDF
      </a>
    </div>
  );
}
