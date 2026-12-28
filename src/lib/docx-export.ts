// AI Hunter · 推荐报告 docx 导出纯库
//
// 用途:
//   - buildReportDocx: 按标准 7 段(+补充维度)版式生成 .docx
//   - buildPlaceholderValues: 生成模板占位符替换键值
//   - buildDocxFromTemplate: 对上传的 .docx 模板做段落级 {{key}} 占位符替换
//   - listPlaceholdersFromDocxBase64: 列出模板中出现的已知占位符键
//   - replacePlaceholdersInDocumentXml: 纯函数, 便于单测
//
// 约束:
//   - 不 import prisma / llm / 任何业务模块, 仅用 Node 内置模块 (node:zlib)
//   - 自己实现最小 OOXML + zip (deflate/store), 不新增 npm 依赖

import { deflateRawSync, inflateRawSync } from "node:zlib";

// ============== 常量 ==============

const RECOMMENDATION_LABEL_MAP: Record<string, string> = {
  strong_recommend: "强烈推荐",
  recommend: "推荐",
  cautious: "谨慎考虑",
  not_recommend: "不推荐",
};

const STAGE_LABEL_MAP: Record<string, string> = {
  sourced: "已寻访",
  screened: "已沟通",
  interview: "面试中",
  interviewed: "面试中",
  offered: "Offer 阶段",
  hired: "已入职",
  onJob: "在职",
  rejected: "已淘汰",
  closed: "已关闭",
  paused: "已暂停",
  email_draft: "AI 草稿",
  ai_summary: "AI 总结",
};

const KNOWN_PLACEHOLDER_KEYS = [
  "candidate_name",
  "client_name",
  "job_title",
  "report_title",
  "date",
  "overall_score",
  "match_score",
  "recommendation",
  "recommendation_label",
  "confidence",
  "strengths",
  "concerns",
  "key_points",
  "self_evaluation",
  "basic_info",
  "education",
  "salary_current",
  "salary_expected",
  "work_experience",
  "projects",
  "ai_recommendation",
] as const;

const KNOWN_PLACEHOLDER_SET: Set<string> = new Set(KNOWN_PLACEHOLDER_KEYS);

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const FONT_ASCII = "Calibri";
const FONT_EAST_ASIA = "微软雅黑";
const BULLET = "•";

// ============== 通用格式化 ==============

function escapeXml(input: any): string {
  return String(input == null ? "" : input)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function toDate(input: any): Date | null {
  if (input == null || input === "") return null;
  const d = input instanceof Date ? input : new Date(input);
  return isNaN(d.getTime()) ? null : d;
}

/** Asia/Shanghai 的 YYYY-MM-DD */
function formatDateShanghai(input: any): string {
  const d = toDate(input);
  if (!d) return "";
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

/** Asia/Shanghai 的 YYYY-MM-DD HH:mm */
function formatDateTimeShanghai(input: any): string {
  const d = toDate(input);
  if (!d) return "";
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })
      .format(d)
      .replace(/\//g, "-");
  } catch {
    return d.toISOString().slice(0, 16).replace("T", " ");
  }
}

function formatConfidence(v: any): string {
  if (v == null || v === "") return "";
  const n = Number(v);
  if (!isFinite(n)) return "";
  return `${Math.round(n * 100)}%`;
}

function formatProbability(v: any): string {
  if (v == null || v === "") return "";
  const n = Number(v);
  if (!isFinite(n)) return "";
  return `${Math.round(n * 100)}%`;
}

function recommendationLabel(rec: any): string {
  const key = String(rec || "");
  if (key && RECOMMENDATION_LABEL_MAP[key]) return RECOMMENDATION_LABEL_MAP[key];
  return key;
}

function stageLabel(stage: any): string {
  const key = String(stage || "");
  if (!key) return "";
  return STAGE_LABEL_MAP[key] || key;
}

function asStringArray(v: any): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => String(x == null ? "" : x)).filter((s) => s.trim().length > 0);
}

function asArray(v: any): any[] {
  return Array.isArray(v) ? v : [];
}

function dash(v: any): string {
  if (v == null || v === "") return "—";
  return String(v);
}

function hasSupplement(report: any): boolean {
  const r = report || {};
  return (
    r.profileMatch != null ||
    !!r.interviewStage ||
    r.offerProbability != null ||
    !!r.offerProbabilityReason
  );
}

// ============== 占位符取值 ==============

/** 生成占位符替换键值 (键集合与 KNOWN_PLACEHOLDER_KEYS 完全一致) */
export function buildPlaceholderValues(report: any, sections: any): Record<string, string> {
  const r = report || {};
  const s = sections || {};
  const b = s.basicInfo || {};
  const rec = s.aiRecommendation || {};
  const salary = s.salary || {};

  const candidateName = b.name || r.candidate?.name || r.candidateName || "—";
  const overallScore = r.overallScore != null ? String(r.overallScore) : "";
  const matchScore = r.matchScore != null ? String(r.matchScore) : "";
  const confidence = formatConfidence(r.confidence);
  const recKey = r.recommendation ? String(r.recommendation) : "";
  const recLabel = recommendationLabel(recKey);

  const strengthsList = asStringArray(rec.strengths);
  const concernsList = asStringArray(rec.concerns);
  const keyPointsList = asStringArray(rec.keyPoints);

  const basicInfoLines = [
    `姓名：${b.name || "—"}`,
    `性别：${b.gender || "—"}`,
    `年龄：${b.age != null && b.age !== "" ? b.age : "—"}`,
    `最高学历：${b.education || "—"}`,
    `工作年限：${b.workYears != null && b.workYears !== "" ? `${b.workYears} 年` : "—"}`,
    `专业：${b.major || "—"}`,
    `毕业院校：${b.school || "—"}`,
    `目前所在地：${b.location || "—"}`,
  ];

  const educationList = asArray(s.education);
  const educationText =
    educationList.length > 0
      ? educationList
          .map((e: any) =>
            [e?.period, e?.school, e?.major, e?.degree]
              .map((x) => String(x == null ? "" : x))
              .filter((x) => x.length > 0)
              .join(" "),
          )
          .filter((line) => line.trim().length > 0)
          .join("\n")
      : "—";

  const workList = asArray(s.workExperience);
  const workBlocks: string[] = [];
  workList.forEach((w: any, i: number) => {
    const block: string[] = [];
    block.push(`${i + 1}. ${w?.company || "—"} · ${w?.position || "—"}`);
    block.push(`时间：${w?.period || "—"}`);
    if (w?.reportTo) block.push(`汇报对象：${w.reportTo}`);
    if (w?.subordinates) block.push(`下属：${w.subordinates}`);
    const resp = asStringArray(w?.responsibilities);
    if (resp.length > 0) {
      block.push("主要职责：");
      for (const item of resp) block.push(`${BULLET} ${item}`);
    }
    const ach = asStringArray(w?.achievements);
    if (ach.length > 0) {
      block.push("核心业绩：");
      for (const item of ach) block.push(`${BULLET} ${item}`);
    }
    if (w?.reason) block.push(`离职原因：${w.reason}`);
    workBlocks.push(block.join("\n"));
  });
  const workExperienceText = workBlocks.length > 0 ? workBlocks.join("\n\n") : "—";

  const projectList = asArray(s.projects);
  const projectBlocks: string[] = [];
  projectList.forEach((p: any, i: number) => {
    const block: string[] = [];
    const period = p?.period ? `（${p.period}）` : "";
    block.push(`${i + 1}. ${p?.name || "—"}${period}`);
    block.push(`角色：${p?.role || "—"}`);
    block.push(`描述：${p?.description || "—"}`);
    projectBlocks.push(block.join("\n"));
  });
  const projectsText = projectBlocks.length > 0 ? projectBlocks.join("\n\n") : "—";

  const aiLines: string[] = [];
  aiLines.push(`推荐结论：${recLabel || "—"}${recKey ? ` (${recKey})` : ""}`);
  aiLines.push(`综合评分：${overallScore || "—"} / 100`);
  if (matchScore !== "") aiLines.push(`匹配度：${matchScore} / 100`);
  if (confidence) aiLines.push(`AI 置信度：${confidence}`);
  aiLines.push("优势：");
  if (strengthsList.length > 0) {
    for (const item of strengthsList) aiLines.push(`${BULLET} ${item}`);
  } else {
    aiLines.push("—");
  }
  aiLines.push("顾虑：");
  if (concernsList.length > 0) {
    for (const item of concernsList) aiLines.push(`${BULLET} ${item}`);
  } else {
    aiLines.push("—");
  }
  aiLines.push("关键观察：");
  if (keyPointsList.length > 0) {
    for (const item of keyPointsList) aiLines.push(`${BULLET} ${item}`);
  } else {
    aiLines.push("—");
  }

  return {
    candidate_name: String(candidateName),
    client_name: String(r.clientName || ""),
    job_title: String(r.jobTitle || ""),
    report_title: String(r.title || ""),
    date: formatDateShanghai(r.createdAt),
    overall_score: overallScore,
    match_score: matchScore,
    recommendation: recKey,
    recommendation_label: recLabel,
    confidence,
    strengths: strengthsList.map((x) => `${BULLET} ${x}`).join("\n"),
    concerns: concernsList.map((x) => `${BULLET} ${x}`).join("\n"),
    key_points: keyPointsList.map((x) => `${BULLET} ${x}`).join("\n"),
    self_evaluation: String(s.selfEvaluation || ""),
    basic_info: basicInfoLines.join("\n"),
    education: educationText,
    salary_current: String(salary.current || ""),
    salary_expected: String(salary.expected || ""),
    work_experience: workExperienceText,
    projects: projectsText,
    ai_recommendation: aiLines.join("\n"),
  };
}

// ============== 标准 docx 版式 (OOXML) ==============

interface RunOpts {
  bold?: boolean;
  size?: number;
}

function buildRunProps(opts: RunOpts = {}): string {
  const bits: string[] = [];
  bits.push(
    `<w:rFonts w:ascii="${FONT_ASCII}" w:hAnsi="${FONT_ASCII}" w:eastAsia="${FONT_EAST_ASIA}" w:cs="${FONT_ASCII}"/>`,
  );
  if (opts.bold) bits.push("<w:b/><w:bCs/>");
  if (opts.size) bits.push(`<w:sz w:val="${opts.size}"/><w:szCs w:val="${opts.size}"/>`);
  return `<w:rPr>${bits.join("")}</w:rPr>`;
}

function xmlRun(text: any, opts: RunOpts = {}): string {
  const value = String(text == null ? "" : text);
  const lines = value.split(/\r?\n/);
  const inner: string[] = [];
  lines.forEach((line, idx) => {
    if (idx > 0) inner.push("<w:br/>");
    inner.push(`<w:t xml:space="preserve">${escapeXml(line)}</w:t>`);
  });
  if (inner.length === 0) inner.push('<w:t xml:space="preserve"></w:t>');
  return `<w:r>${buildRunProps(opts)}${inner.join("")}</w:r>`;
}

interface ParaOpts extends RunOpts {
  style?: string;
  align?: "left" | "center" | "right";
  before?: number;
  after?: number;
  indentLeft?: number;
}

function xmlParagraph(text: any, opts: ParaOpts = {}): string {
  const pPrBits: string[] = [];
  if (opts.style) pPrBits.push(`<w:pStyle w:val="${opts.style}"/>`);
  pPrBits.push(
    `<w:spacing w:before="${opts.before ?? 0}" w:after="${opts.after ?? 80}" w:line="320" w:lineRule="auto"/>`,
  );
  if (opts.indentLeft) pPrBits.push(`<w:ind w:left="${opts.indentLeft}"/>`);
  if (opts.align) pPrBits.push(`<w:jc w:val="${opts.align}"/>`);
  return `<w:p><w:pPr>${pPrBits.join("")}</w:pPr>${xmlRun(text, opts)}</w:p>`;
}

function xmlHeading1(text: string): string {
  return xmlParagraph(text, { style: "Heading1", bold: true, size: 30, before: 280, after: 120 });
}

function xmlHeading2(text: string): string {
  return xmlParagraph(text, { style: "Heading2", bold: true, size: 26, before: 200, after: 80 });
}

function xmlBullet(text: string): string {
  return xmlParagraph(`${BULLET} ${text}`, { indentLeft: 360, after: 40 });
}

function xmlEmptyParagraph(): string {
  return '<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr></w:p>';
}

const CELL_BORDER_XML =
  '<w:tcBorders>' +
  ["top", "left", "bottom", "right"]
    .map((k) => `<w:${k} w:val="single" w:sz="4" w:space="0" w:color="999999"/>`)
    .join("") +
  "</w:tcBorders>";

function xmlTableCell(text: any, width: number, bold = false): string {
  return (
    `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${CELL_BORDER_XML}<w:vAlign w:val="center"/></w:tcPr>` +
    xmlParagraph(text, { bold, size: 22, after: 0 }) +
    "</w:tc>"
  );
}

interface TableCellSpec {
  text: string;
  bold?: boolean;
}

function xmlTable(widths: number[], rows: TableCellSpec[][]): string {
  const total = widths.reduce((a, b) => a + b, 0);
  const tableBorders =
    "<w:tblBorders>" +
    ["top", "left", "bottom", "right", "insideH", "insideV"]
      .map((k) => `<w:${k} w:val="single" w:sz="4" w:space="0" w:color="999999"/>`)
      .join("") +
    "</w:tblBorders>";
  const grid = widths.map((w) => `<w:gridCol w:w="${w}"/>`).join("");
  const trs = rows
    .map((cells) => {
      const tcs = cells
        .map((c, i) => xmlTableCell(c.text, widths[i] || 2000, !!c.bold))
        .join("");
      return `<w:tr>${tcs}</w:tr>`;
    })
    .join("");
  return (
    `<w:tbl><w:tblPr><w:tblW w:w="${total}" w:type="dxa"/>${tableBorders}<w:tblLayout w:type="fixed"/></w:tblPr>` +
    `<w:tblGrid>${grid}</w:tblGrid>${trs}</w:tbl>`
  );
}

const STYLES_XML = `${XML_DECL}
<w:styles xmlns:w="${W_NS}">
<w:docDefaults>
<w:rPrDefault><w:rPr><w:rFonts w:ascii="${FONT_ASCII}" w:hAnsi="${FONT_ASCII}" w:eastAsia="${FONT_EAST_ASIA}" w:cs="${FONT_ASCII}"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:rPrDefault>
<w:pPrDefault><w:pPr><w:spacing w:after="80" w:line="320" w:lineRule="auto"/></w:pPr></w:pPrDefault>
</w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="280" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="30"/><w:szCs w:val="30"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="80"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr></w:style>
</w:styles>`;

const CONTENT_TYPES_XML = `${XML_DECL}
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`;

const ROOT_RELS_XML = `${XML_DECL}
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

const DOCUMENT_RELS_XML = `${XML_DECL}
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

const PAGE_SECTION_XML =
  '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>';

function buildDocumentBody(report: any, sections: any): string {
  const r = report || {};
  const s = sections || {};
  const b = s.basicInfo || {};
  const rec = s.aiRecommendation || {};
  const parts: string[] = [];

  // 品牌页眉 (左宜右有 + 产品副标)
  parts.push(
    xmlParagraph("左宜右有", {
      align: "center",
      bold: true,
      size: 26,
      before: 0,
      after: 20,
    }),
  );
  parts.push(
    xmlParagraph("AI Hunter · 智能猎头系统", {
      align: "center",
      size: 20,
      before: 0,
      after: 200,
    }),
  );

  // 标题
  parts.push(
    xmlParagraph(r.title || "候选人推荐报告", {
      align: "center",
      bold: true,
      size: 36,
      before: 0,
      after: 200,
    }),
  );

  // 元信息
  const recKey = r.recommendation ? String(r.recommendation) : "";
  const recLabel = recommendationLabel(recKey) || "—";
  const overallScore = r.overallScore != null ? String(r.overallScore) : "—";
  const matchScore = r.matchScore != null ? String(r.matchScore) : "—";
  const confidence = formatConfidence(r.confidence) || "—";
  parts.push(xmlParagraph(`报告生成时间：${formatDateTimeShanghai(r.createdAt) || "—"}`, { after: 40 }));
  if (r.model) parts.push(xmlParagraph(`LLM 模型：${r.model}`, { after: 40 }));
  parts.push(
    xmlParagraph(
      `综合评分：${overallScore} / 100 · 匹配度：${matchScore} / 100 · AI 置信度：${confidence}`,
      { after: 40 },
    ),
  );
  parts.push(
    xmlParagraph(`推荐结论：${recLabel}${recKey ? ` (${recKey})` : ""}`, { after: 120 }),
  );

  // 一、基本信息
  parts.push(xmlHeading1("一、基本信息"));
  const basicRows: TableCellSpec[][] = [
    [
      { text: "姓名", bold: true },
      { text: dash(b.name) },
    ],
    [
      { text: "性别", bold: true },
      { text: dash(b.gender) },
    ],
    [
      { text: "年龄", bold: true },
      { text: dash(b.age) },
    ],
    [
      { text: "最高学历", bold: true },
      { text: dash(b.education) },
    ],
    [
      { text: "工作年限", bold: true },
      { text: b.workYears != null && b.workYears !== "" ? `${b.workYears} 年` : "—" },
    ],
    [
      { text: "专业", bold: true },
      { text: dash(b.major) },
    ],
    [
      { text: "毕业院校", bold: true },
      { text: dash(b.school) },
    ],
    [
      { text: "目前所在地", bold: true },
      { text: dash(b.location) },
    ],
  ];
  parts.push(xmlTable([2400, 6600], basicRows));
  parts.push(xmlEmptyParagraph());

  // 二、自我评价
  parts.push(xmlHeading1("二、自我评价"));
  parts.push(xmlParagraph(s.selfEvaluation || "—"));

  // 三、教育背景
  parts.push(xmlHeading1("三、教育背景"));
  const eduList = asArray(s.education);
  if (eduList.length === 0) {
    parts.push(xmlParagraph("—"));
  } else {
    const eduRows: TableCellSpec[][] = [
      [
        { text: "时间", bold: true },
        { text: "学校", bold: true },
        { text: "专业", bold: true },
        { text: "学位", bold: true },
      ],
    ];
    for (const e of eduList) {
      eduRows.push([
        { text: dash(e?.period) },
        { text: dash(e?.school) },
        { text: dash(e?.major) },
        { text: dash(e?.degree) },
      ]);
    }
    parts.push(xmlTable([2000, 2700, 2500, 1800], eduRows));
    parts.push(xmlEmptyParagraph());
  }

  // 四、薪资状况
  parts.push(xmlHeading1("四、薪资状况"));
  parts.push(xmlBullet(`目前薪资：${dash(s.salary?.current)}`));
  parts.push(xmlBullet(`期望薪资：${dash(s.salary?.expected)}`));

  // 五、工作经历
  parts.push(xmlHeading1("五、工作经历"));
  const workList = asArray(s.workExperience);
  if (workList.length === 0) {
    parts.push(xmlParagraph("—"));
  } else {
    workList.forEach((w: any, i: number) => {
      parts.push(xmlHeading2(`${i + 1}. ${w?.company || "—"} · ${w?.position || "—"}`));
      parts.push(xmlParagraph(`时间：${dash(w?.period)}`, { after: 40 }));
      if (w?.reportTo) parts.push(xmlParagraph(`汇报对象：${w.reportTo}`, { after: 40 }));
      if (w?.subordinates) parts.push(xmlParagraph(`下属：${w.subordinates}`, { after: 40 }));
      const resp = asStringArray(w?.responsibilities);
      if (resp.length > 0) {
        parts.push(xmlParagraph("主要职责：", { bold: true, after: 40 }));
        for (const item of resp) parts.push(xmlBullet(item));
      }
      const ach = asStringArray(w?.achievements);
      if (ach.length > 0) {
        parts.push(xmlParagraph("核心业绩：", { bold: true, after: 40 }));
        for (const item of ach) parts.push(xmlBullet(item));
      }
      if (w?.reason) parts.push(xmlParagraph(`离职原因：${w.reason}`, { after: 120 }));
    });
  }

  // 六、主要项目
  parts.push(xmlHeading1("六、主要项目"));
  const projectList = asArray(s.projects);
  if (projectList.length === 0) {
    parts.push(xmlParagraph("—"));
  } else {
    projectList.forEach((p: any, i: number) => {
      const period = p?.period ? `（${p.period}）` : "";
      parts.push(xmlHeading2(`${i + 1}. ${p?.name || "—"}${period}`));
      parts.push(xmlParagraph(`角色：${dash(p?.role)}`, { after: 40 }));
      parts.push(xmlParagraph(`描述：${dash(p?.description)}`, { after: 120 }));
    });
  }

  // 七、AI 推荐评估
  parts.push(xmlHeading1("七、AI 推荐评估"));
  const strengthsList = asStringArray(rec.strengths);
  const concernsList = asStringArray(rec.concerns);
  const keyPointsList = asStringArray(rec.keyPoints);

  parts.push(xmlHeading2("优势"));
  if (strengthsList.length === 0) parts.push(xmlParagraph("—"));
  for (const item of strengthsList) parts.push(xmlBullet(item));

  parts.push(xmlHeading2("顾虑"));
  if (concernsList.length === 0) parts.push(xmlParagraph("—"));
  for (const item of concernsList) parts.push(xmlBullet(item));

  parts.push(xmlHeading2("关键观察"));
  if (keyPointsList.length === 0) parts.push(xmlParagraph("—"));
  for (const item of keyPointsList) parts.push(xmlBullet(item));

  // 八、补充维度 (可选)
  if (hasSupplement(r)) {
    parts.push(xmlHeading1("八、补充维度"));
    if (r.profileMatch != null) {
      parts.push(xmlBullet(`画像匹配度：${r.profileMatch} / 100`));
    }
    if (r.interviewStage) {
      parts.push(xmlBullet(`面试阶段：${stageLabel(r.interviewStage)} (${r.interviewStage})`));
    }
    if (r.offerProbability != null) {
      parts.push(xmlBullet(`Offer 概率：${formatProbability(r.offerProbability) || "—"}`));
    }
    if (r.offerProbabilityReason) {
      parts.push(xmlBullet(`Offer 概率理由：${r.offerProbabilityReason}`));
    }
  }

  // 末尾提示
  parts.push(
    xmlParagraph("本报告由 左宜右有 · AI Hunter 自动生成 · 转发客户前请二次审核", {
      align: "center",
      size: 20,
      before: 240,
      after: 0,
    }),
  );

  return `${XML_DECL}
<w:document xmlns:w="${W_NS}"><w:body>${parts.join("")}${PAGE_SECTION_XML}</w:body></w:document>`;
}

// ============== zip 读写 (最小实现) ==============

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface ZipReadEntry {
  name: string;
  method: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  raw: Buffer;
}

interface ZipWriteEntry {
  name: string;
  method: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  payload: Buffer;
}

function readZip(buf: Buffer): ZipReadEntry[] {
  if (!buf || buf.length < 22) throw new Error("invalid zip: too small");
  let eocd = -1;
  const min = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("invalid zip: EOCD not found");
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw new Error("invalid zip: zip64 not supported");
  }
  if (cdOffset + cdSize > buf.length) throw new Error("invalid zip: central directory out of range");

  const entries: ZipReadEntry[] = [];
  let pos = cdOffset;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error("invalid zip: central directory corrupted");
    }
    const method = buf.readUInt16LE(pos + 10);
    const crc = buf.readUInt32LE(pos + 16);
    const compressedSize = buf.readUInt32LE(pos + 20);
    const uncompressedSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.toString("utf8", pos + 46, pos + 46 + nameLen);

    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`invalid zip: local header corrupted for ${name}`);
    }
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    if (dataStart + compressedSize > buf.length) {
      throw new Error(`invalid zip: entry data out of range for ${name}`);
    }
    const raw = Buffer.from(buf.subarray(dataStart, dataStart + compressedSize));
    entries.push({ name, method, crc, compressedSize, uncompressedSize, raw });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function readZipEntryData(entry: ZipReadEntry): Buffer {
  if (entry.method === 0) return Buffer.from(entry.raw);
  if (entry.method === 8) return Buffer.from(inflateRawSync(entry.raw));
  throw new Error(`unsupported zip compression method: ${entry.method}`);
}

function makeZipEntry(name: string, data: Buffer): ZipWriteEntry {
  const compressed = deflateRawSync(data);
  return {
    name,
    method: 8,
    crc: crc32(data),
    compressedSize: compressed.length,
    uncompressedSize: data.length,
    payload: compressed,
  };
}

function dosDateTime(d: Date): { time: number; date: number } {
  const year = Math.max(1980, d.getFullYear());
  const date = ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  return { time, date };
}

function writeZip(entries: ZipWriteEntry[]): Buffer {
  const { time, date } = dosDateTime(new Date());
  const FLAG_UTF8 = 0x0800;
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, "utf8");

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(FLAG_UTF8, 6);
    local.writeUInt16LE(e.method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(e.crc >>> 0, 14);
    local.writeUInt32LE(e.compressedSize >>> 0, 18);
    local.writeUInt32LE(e.uncompressedSize >>> 0, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, e.payload);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(FLAG_UTF8, 8);
    central.writeUInt16LE(e.method, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(e.crc >>> 0, 16);
    central.writeUInt32LE(e.compressedSize >>> 0, 20);
    central.writeUInt32LE(e.uncompressedSize >>> 0, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);

    offset += 30 + nameBuf.length + e.payload.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

// ============== 标准 7 段 docx 生成 ==============

/** 按标准 7 段版式生成 .docx (纯 Buffer, 不依赖任何外部库) */
export function buildReportDocx(report: any, sections: any): Buffer {
  const documentXml = buildDocumentBody(report, sections);
  const entries: ZipWriteEntry[] = [
    makeZipEntry("[Content_Types].xml", Buffer.from(CONTENT_TYPES_XML, "utf8")),
    makeZipEntry("_rels/.rels", Buffer.from(ROOT_RELS_XML, "utf8")),
    makeZipEntry("word/document.xml", Buffer.from(documentXml, "utf8")),
    makeZipEntry("word/styles.xml", Buffer.from(STYLES_XML, "utf8")),
    makeZipEntry("word/_rels/document.xml.rels", Buffer.from(DOCUMENT_RELS_XML, "utf8")),
  ];
  return writeZip(entries);
}

// ============== 模板占位符替换 ==============

const PARAGRAPH_RE = /<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g;
const TEXT_RUN_RE = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g;
const PLACEHOLDER_RE = /\{\{([A-Za-z0-9_]+)\}\}/g;

function transformParagraph(para: string, values: Record<string, string>): string {
  if (!para.includes("{{") || !para.includes("}}")) return para;

  const tMatches = [...para.matchAll(TEXT_RUN_RE)];
  if (tMatches.length === 0) return para;

  const concat = tMatches.map((m) => m[1]).join("");
  if (!/\{\{[A-Za-z0-9_]+\}\}/.test(concat)) return para;

  let replacedAny = false;
  const replaced = concat.replace(PLACEHOLDER_RE, (full, key: string) => {
    if (Object.prototype.hasOwnProperty.call(values, key)) {
      replacedAny = true;
      return escapeXml(values[key]);
    }
    return full;
  });
  if (!replacedAny) return para;

  // 1) 清空除第一个 <w:t> 以外的所有 <w:t> 文本 (从后往前, 保持前部偏移不变)
  let work = para;
  for (let i = tMatches.length - 1; i >= 1; i--) {
    const m = tMatches[i];
    const start = m.index as number;
    const innerStart = start + m[0].indexOf(">") + 1;
    const innerEnd = start + m[0].lastIndexOf("</w:t>");
    work = work.slice(0, innerStart) + work.slice(innerEnd);
  }

  // 2) 在第一个 <w:t> 所在 run 位置写入替换结果; 多行值拆成多个 run + <w:br/>
  const firstRe = /<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/;
  const first = firstRe.exec(work);
  if (!first) return work;
  const firstStart = first.index;
  const firstEnd = firstStart + first[0].length;

  const before = work.slice(0, firstStart);
  const runOpenRe = /<w:r(?:\s[^>]*)?>/g;
  let runOpen: RegExpExecArray | null = null;
  for (const m of before.matchAll(runOpenRe)) {
    runOpen = m as unknown as RegExpExecArray;
  }
  const afterRunOpen = runOpen ? before.slice((runOpen.index as number) + runOpen[0].length) : "";
  const insideRun = !!runOpen && !afterRunOpen.includes("</w:r>");

  const parts = replaced.split(/\r?\n/);

  if (insideRun && runOpen) {
    const runOpenEnd = (runOpen.index as number) + runOpen[0].length;
    const runCloseIdx = work.indexOf("</w:r>", firstEnd);
    if (runCloseIdx !== -1) {
      const runContent = work.slice(runOpenEnd, runCloseIdx);
      const relFirstTStart = firstStart - runOpenEnd;
      const relFirstTEnd = firstEnd - runOpenEnd;
      const beforeT = runContent.slice(0, relFirstTStart);
      const afterT = runContent.slice(relFirstTEnd);

      const rPrMatch = beforeT.match(/<w:rPr(?:\s[^>]*)?>[\s\S]*?<\/w:rPr>|<w:rPr\/>/);
      const rPr = rPrMatch ? rPrMatch[0] : "";

      const newRuns = parts
        .map(
          (part, idx) =>
            `<w:r>${rPr}${idx > 0 ? "<w:br/>" : ""}<w:t xml:space="preserve">${part}</w:t></w:r>`,
        )
        .join("");

      const cleanedAfter = afterT.replace(/<w:t(?:\s[^>]*)?><\/w:t>/g, "");
      const tailRun = cleanedAfter.trim().length > 0 ? `<w:r>${rPr}${cleanedAfter}</w:r>` : "";

      return (
        work.slice(0, runOpen.index as number) +
        newRuns +
        tailRun +
        work.slice(runCloseIdx + "</w:r>".length)
      );
    }
  }

  // 兜底: 未找到包裹 run 时, 直接写回第一个 <w:t> 内容 (换行降级为空格)
  const innerStart = firstStart + first[0].indexOf(">") + 1;
  const innerEnd = firstStart + first[0].lastIndexOf("</w:t>");
  return work.slice(0, innerStart) + parts.join(" ") + work.slice(innerEnd);
}

/**
 * 纯函数: 对 document.xml (或 header/footer.xml) 做段落级 {{key}} 占位符替换。
 * - 先把同一 <w:p> 内所有 <w:t> 文本拼起来匹配, 再写回第一个 <w:t> (其余 <w:t> 清空)
 * - 保留原段落/字体格式 (复用首个 run 的 rPr)
 * - 替换值做 XML 转义; 多行值用 <w:br/> 拆成多个 run
 * - 找不到占位符的段落原样保留
 */
export function replacePlaceholdersInDocumentXml(
  xml: string,
  values: Record<string, string>,
): string {
  const source = String(xml == null ? "" : xml);
  if (!source.includes("{{")) return source;
  return source.replace(PARAGRAPH_RE, (para) => transformParagraph(para, values || {}));
}

function extractParagraphTexts(xml: string): string[] {
  const out: string[] = [];
  for (const pm of xml.matchAll(PARAGRAPH_RE)) {
    const texts: string[] = [];
    for (const tm of pm[0].matchAll(TEXT_RUN_RE)) texts.push(tm[1]);
    if (texts.length > 0) out.push(texts.join(""));
  }
  return out;
}

function isTemplateXmlPart(name: string): boolean {
  return /^word\/(document|header[^/]*|footer[^/]*)\.xml$/i.test(name);
}

/** 打开 base64 的 .docx, 替换 document/header/footer 中的占位符, 其余条目原样保留 */
export function buildDocxFromTemplate(
  templateBase64: string,
  values: Record<string, string>,
): Buffer {
  const buf = Buffer.from(String(templateBase64 || ""), "base64");
  const entries = readZip(buf);
  const out: ZipWriteEntry[] = [];
  for (const entry of entries) {
    if (isTemplateXmlPart(entry.name)) {
      try {
        const data = readZipEntryData(entry);
        const xml = data.toString("utf8");
        const next = replacePlaceholdersInDocumentXml(xml, values || {});
        if (next !== xml) {
          out.push(makeZipEntry(entry.name, Buffer.from(next, "utf8")));
          continue;
        }
      } catch {
        // 该部件无法解析时保持原样
      }
    }
    out.push({
      name: entry.name,
      method: entry.method,
      crc: entry.crc,
      compressedSize: entry.compressedSize,
      uncompressedSize: entry.uncompressedSize,
      payload: Buffer.from(entry.raw),
    });
  }
  return writeZip(out);
}

/** 返回模板 document.xml 中出现的已知 {{key}} 占位符键 (去重排序) */
export function listPlaceholdersFromDocxBase64(templateBase64: string): string[] {
  let xml = "";
  try {
    const buf = Buffer.from(String(templateBase64 || ""), "base64");
    const entries = readZip(buf);
    const doc = entries.find((e) => e.name === "word/document.xml");
    if (!doc) return [];
    xml = readZipEntryData(doc).toString("utf8");
  } catch {
    return [];
  }
  const keys = new Set<string>();
  for (const text of extractParagraphTexts(xml)) {
    for (const m of text.matchAll(PLACEHOLDER_RE)) {
      const key = m[1];
      if (KNOWN_PLACEHOLDER_SET.has(key)) keys.add(key);
    }
  }
  return [...keys].sort();
}

// ============== 标签模板 ([ xxx ] 空位) ==============
//
// 支持「中文标签 + [ xxx ] 空位」式 Word 模板 (如 推荐企业：[ xxx ])：
//   - extractLabelTemplateInfoFromDocumentXml: 解析段落里的 [ ... ] 空位 (含标签/提示/所在章节)
//   - replaceLabelSlotsInDocumentXml: 按空位 id 写回填充值 (跨 <w:t> 保留其余文本与格式)
//   - inspectLabelTemplateFromDocxBase64 / buildDocxFromLabelTemplate: base64 .docx 读写
//
// 空位 id 形如 p{段落序号}_该段内第几个空位 (从 0 开始), 解析与替换同口径。

export interface LabelSlot {
  /** 稳定 id: p{paragraphIndex}_{indexInParagraph} */
  id: string;
  /** 段落序号 (document.xml 内第几个 <w:p>, 从 0 开始) */
  paragraphIndex: number;
  /** 该段落内第几个空位 (从 0 开始) */
  indexInParagraph: number;
  /** 空位前的标签文本 (去空白/标点), 空时用空位后的紧跟文字 */
  label: string;
  /** 空位里的原文 (如 "xxx" / "统本/统专/专升本" / AI 提示词) */
  hint: string;
  /** 所在段落完整文本 (空位保留原样) */
  paragraph: string;
  /** 最近的上文标题 (如 "工作经历：") */
  section: string;
}

export interface LabelTemplateInfo {
  slots: LabelSlot[];
  headings: string[];
}

const LABEL_SLOT_RE = /\[([^\[\]\r\n]{0,120})\]/g;

function stripLabelPunctuation(raw: string): string {
  return String(raw || "")
    .replace(/[（）()【】\[\]]/g, "")
    .replace(/\s+/g, "")
    .replace(/^[：:，,、.。；;\-]+/, "")
    .replace(/[：:，,、.。；;\-]+$/, "")
    .trim();
}

function headingOfParagraphText(text: string): string {
  const t = String(text || "").trim();
  if (!t || t.length > 20) return "";
  if (/\[[^\[\]]*\]/.test(t)) return "";
  if (/^[^：:]{2,20}[：:]$/.test(t)) return t;
  if (/^[\u4e00-\u9fa5]{2,8}$/.test(t)) return t;
  return "";
}

function parseParagraphLabelSlots(
  text: string,
  paragraphIndex: number,
  section: string,
): LabelSlot[] {
  if (!text || !text.includes("[")) return [];
  const matches = [...text.matchAll(LABEL_SLOT_RE)];
  if (matches.length === 0) return [];
  const slots: LabelSlot[] = [];
  matches.forEach((m, idx) => {
    const start = m.index as number;
    const end = start + m[0].length;
    const prevEnd =
      idx === 0 ? 0 : (matches[idx - 1].index as number) + matches[idx - 1][0].length;
    const rawPrefix = text.slice(prevEnd, start);
    let label = stripLabelPunctuation(rawPrefix);
    if (!label) {
      const nextStart = idx + 1 < matches.length ? (matches[idx + 1].index as number) : text.length;
      const rawSuffix = text.slice(end, nextStart);
      const firstToken = rawSuffix.trim().split(/\s+/)[0] || "";
      label = stripLabelPunctuation(firstToken);
    }
    slots.push({
      id: `p${paragraphIndex}_${idx}`,
      paragraphIndex,
      indexInParagraph: idx,
      label,
      hint: (m[1] || "").trim(),
      paragraph: text,
      section,
    });
  });
  return slots;
}

/** 纯函数: 从 word/document.xml 解析标签空位与标题 */
export function extractLabelTemplateInfoFromDocumentXml(xml: string): LabelTemplateInfo {
  const source = String(xml == null ? "" : xml);
  const slots: LabelSlot[] = [];
  const headings: string[] = [];
  let paraIndex = 0;
  let section = "";
  for (const pm of source.matchAll(PARAGRAPH_RE)) {
    const texts: string[] = [];
    for (const tm of pm[0].matchAll(TEXT_RUN_RE)) texts.push(tm[1]);
    const text = texts.join("");
    const heading = headingOfParagraphText(text);
    if (heading) {
      section = heading;
      if (!headings.includes(heading)) headings.push(heading);
    }
    const found = parseParagraphLabelSlots(text, paraIndex, section);
    if (found.length > 0) slots.push(...found);
    paraIndex++;
  }
  return { slots, headings };
}

/** 纯函数: 只取标签空位 */
export function extractLabelSlotsFromDocumentXml(xml: string): LabelSlot[] {
  return extractLabelTemplateInfoFromDocumentXml(xml).slots;
}

function encodeSlotText(text: string): string {
  return String(text)
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => escapeXml(line))
    .join('</w:t><w:br/><w:t xml:space="preserve">');
}

function replaceLabelSlotsInParagraph(
  paraXml: string,
  paraIndex: number,
  values: Record<string, string>,
): string {
  if (!paraXml.includes("[")) return paraXml;
  const tMatches = [...paraXml.matchAll(TEXT_RUN_RE)];
  if (tMatches.length === 0) return paraXml;

  interface NodeInfo {
    fullStart: number;
    openTagEnd: number;
    innerEnd: number;
    fullEnd: number;
    text: string;
  }
  const nodes: NodeInfo[] = tMatches.map((m) => {
    const full = m[0];
    const start = m.index as number;
    const openTagEnd = start + full.indexOf(">") + 1;
    const innerEnd = start + full.lastIndexOf("</w:t>");
    return {
      fullStart: start,
      openTagEnd,
      innerEnd,
      fullEnd: innerEnd + "</w:t>".length,
      text: m[1],
    };
  });

  let concat = "";
  const offsets: number[] = [];
  for (const n of nodes) {
    offsets.push(concat.length);
    concat += n.text;
  }
  offsets.push(concat.length);

  const slotMatches = [...concat.matchAll(LABEL_SLOT_RE)];
  if (slotMatches.length === 0) return paraXml;

  const edits: { start: number; end: number; value: string }[] = [];
  slotMatches.forEach((m, idx) => {
    const id = `p${paraIndex}_${idx}`;
    const v = values ? values[id] : undefined;
    if (typeof v !== "string") return;
    let val = v.replace(/\r\n?/g, "\n");
    if (!val.trim()) return;
    const start = m.index as number;
    const end = start + m[0].length;
    // 后缀去重: 值末尾已含紧跟空位的固定后缀 (如 "-至今" / "大学" / "有限公司") 时,
    // 去掉值里的重复后缀, 避免出现 "2023-至今-至今" / "清华大学大学"
    const nextStart =
      idx + 1 < slotMatches.length ? (slotMatches[idx + 1].index as number) : concat.length;
    const afterTrim = concat.slice(end, nextStart).replace(/^[\s\u3000]+/, "");
    const tokenMatch = afterTrim.match(/^([^\s\u3000]+)/);
    const token = tokenMatch ? tokenMatch[1] : "";
    if (
      token.length >= 2 &&
      token.length <= 8 &&
      /^[-A-Za-z0-9\u4e00-\u9fa5]+$/.test(token) &&
      val.endsWith(token) &&
      val.length > token.length
    ) {
      val = val.slice(0, val.length - token.length).trimEnd();
    }
    if (!val.trim()) return;
    edits.push({ start, end, value: val });
  });
  if (edits.length === 0) return paraXml;

  const newInners: (string | null)[] = nodes.map(() => null);
  nodes.forEach((node, i) => {
    const nodeStart = offsets[i];
    const nodeEnd = offsets[i + 1];
    const overlapping = edits.filter((e) => e.start < nodeEnd && e.end > nodeStart);
    if (overlapping.length === 0) return;
    let out = "";
    let cursor = nodeStart;
    for (const e of overlapping) {
      const segStart = Math.max(e.start, nodeStart);
      const segEnd = Math.min(e.end, nodeEnd);
      if (segStart > cursor) out += concat.slice(cursor, segStart);
      if (e.start >= nodeStart && e.start < nodeEnd) out += encodeSlotText(e.value);
      cursor = segEnd;
    }
    if (cursor < nodeEnd) out += concat.slice(cursor, nodeEnd);
    newInners[i] = out;
  });

  let work = paraXml;
  for (let i = nodes.length - 1; i >= 0; i--) {
    const inner = newInners[i];
    if (inner === null) continue;
    const node = nodes[i];
    const openRaw = paraXml.slice(node.fullStart, node.openTagEnd);
    const openNew = /xml:space\s*=/.test(openRaw)
      ? openRaw
      : openRaw.replace(/<w:t(?=[\s>])/, '<w:t xml:space="preserve"');
    work = work.slice(0, node.fullStart) + openNew + inner + "</w:t>" + work.slice(node.fullEnd);
  }
  return work;
}

/**
 * 纯函数: 按空位 id 把 values 写入 document.xml 的标签空位。
 * - 跨 <w:t>/run 的空位只替换空位文本本身, 其余文本与格式保留
 * - 多行值用 </w:t><w:br/><w:t xml:space="preserve"> 拆分
 * - values 未给出或为空串的空位保持原样
 */
export function replaceLabelSlotsInDocumentXml(
  xml: string,
  values: Record<string, string>,
): string {
  const source = String(xml == null ? "" : xml);
  if (!source.includes("[")) return source;
  let paraIndex = 0;
  return source.replace(PARAGRAPH_RE, (para) => {
    const next = replaceLabelSlotsInParagraph(para, paraIndex, values || {});
    paraIndex++;
    return next;
  });
}

function inspectLabelTemplateFromBuffer(buf: Buffer): LabelTemplateInfo {
  try {
    const entries = readZip(buf);
    const doc = entries.find((e) => e.name === "word/document.xml");
    if (!doc) return { slots: [], headings: [] };
    const xml = readZipEntryData(doc).toString("utf8");
    return extractLabelTemplateInfoFromDocumentXml(xml);
  } catch {
    return { slots: [], headings: [] };
  }
}

/** 读取 base64 .docx 的标签空位与标题 (解析失败返回空) */
export function inspectLabelTemplateFromDocxBase64(templateBase64: string): LabelTemplateInfo {
  try {
    return inspectLabelTemplateFromBuffer(Buffer.from(String(templateBase64 || ""), "base64"));
  } catch {
    return { slots: [], headings: [] };
  }
}

export function inspectLabelTemplateFromDocxBuffer(buf: Buffer): LabelTemplateInfo {
  return inspectLabelTemplateFromBuffer(buf);
}

export function listLabelSlotsFromDocxBase64(templateBase64: string): LabelSlot[] {
  return inspectLabelTemplateFromDocxBase64(templateBase64).slots;
}

export function listLabelSlotsFromDocxBuffer(buf: Buffer): LabelSlot[] {
  return inspectLabelTemplateFromDocxBuffer(buf).slots;
}

/** 替换 docx Buffer (仅 word/document.xml) 中的标签空位, 其余条目原样保留 */
export function buildDocxFromLabelTemplateBuffer(
  templateBuf: Buffer,
  values: Record<string, string>,
): Buffer {
  const entries = readZip(templateBuf);
  const out: ZipWriteEntry[] = [];
  for (const entry of entries) {
    if (entry.name === "word/document.xml") {
      try {
        const data = readZipEntryData(entry);
        const xml = data.toString("utf8");
        const next = replaceLabelSlotsInDocumentXml(xml, values || {});
        if (next !== xml) {
          out.push(makeZipEntry(entry.name, Buffer.from(next, "utf8")));
          continue;
        }
      } catch {
        // 解析失败时保持原样
      }
    }
    out.push({
      name: entry.name,
      method: entry.method,
      crc: entry.crc,
      compressedSize: entry.compressedSize,
      uncompressedSize: entry.uncompressedSize,
      payload: Buffer.from(entry.raw),
    });
  }
  return writeZip(out);
}

/** 打开 base64 的 .docx, 按标签空位 id 填值, 其余条目原样保留 */
export function buildDocxFromLabelTemplate(
  templateBase64: string,
  values: Record<string, string>,
): Buffer {
  return buildDocxFromLabelTemplateBuffer(
    Buffer.from(String(templateBase64 || ""), "base64"),
    values,
  );
}
