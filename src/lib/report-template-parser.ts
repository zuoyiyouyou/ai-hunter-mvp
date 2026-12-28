// AI Hunter 报告模板解析器 (D1 工具 #18 / T3.2)
// 用途: 猎头公司上传 .docx 报告模板 → LLM 提取占位符字段 + 文件名模式 + 报告章节
//       供 D1 #4 (推荐) / D1 #6 (Offer) 报告生成时自动套用
//
// 关键设计:
//   - 复用 src/lib/llm.ts 的 llmChat (2 key failover + think tag strip)
//   - 复用 safeJsonParse (M3 reasoning 模型 JSON 兜底, 5 轮 fallback)
//   - 温度 0.2 (稳定结构化输出, 不需要创造性)
//   - maxTokens 2500 (M3 是 reasoning model, 至少 2000)
//   - 解析失败时返空 template + console.error (不抛错, 上层 API 层处理)
//
// 输出 ParsedTemplate:
//   fields           字段列表 [{key, label, order}, ...]
//   filenamePattern  文件名模式 (含 {date} 等占位符)
//   contentSections  报告章节 [{heading, bodyTemplate}, ...]
//
// 这一步 (T3.2) 只做"上传解析" + 建表,不集成 D1 #4 #6
// D1 #4 #6 集成在下个任务做

import { MINIMAX_MODEL } from "@/lib/llm-model";
import { llmChat, safeJsonParse, type LLMOptions } from "@/lib/llm";

// ============== 类型定义 ==============

export interface TemplateField {
  /** 字段标识 (英文, 用于代码引用), 如 "candidate_name" */
  key: string;
  /** 显示标签 (中文, 给用户看), 如 "人选姓名" */
  label: string;
  /** 字段顺序 (从 1 开始) */
  order: number;
}

export interface ContentSection {
  /** 章节标题, 如 "一、候选人简介" */
  heading: string;
  /** 正文模板, 包含 {xxx} 占位符 */
  bodyTemplate: string;
}

export interface ParsedTemplate {
  fields: TemplateField[];
  /** 文件名格式, 包含 {candidate_name} {date} 等占位符, 如 "{candidate_name}-{project_name}-{date}.docx" */
  filenamePattern: string;
  /** 报告章节列表 (按顺序) */
  contentSections: ContentSection[];
}

export interface ParseTemplateResult {
  template: ParsedTemplate;
  /** 原文长度 */
  originalLength: number;
  /** LLM 调用耗时 (ms) */
  durationMs: number;
  /** 使用的 LLM 模型 */
  model: string;
}

// ============== 常量 ==============

/** 输入上限 (chars) - 防超长把 LLM 上下文塞爆 */
const MAX_INPUT_CHARS = 16_000;

/** LLM 输出 token 上限 (M3 是 reasoning model, 至少 2000) */
const LLM_MAX_TOKENS = 2500;

/** 兜底: 标准推荐报告模板 (LLM 完全失败时返) */
export function emptyTemplate(): ParsedTemplate {
  return {
    fields: [],
    filenamePattern: "{candidate_name}-{date}.docx",
    contentSections: [],
  };
}

// ============== Prompts ==============

const SYSTEM_PROMPT = `你是文档模板解析专家,服务猎头公司。
你的任务: 解析用户上传的 Word 报告模板,提取结构化字段 + 文件名模式 + 报告章节。

要求:
1. 严格按 JSON Schema 输出, 不要 Markdown 代码块, 不要任何解释文字
2. 字段名 (key) 用英文 snake_case (如 candidate_name)
3. 标签 (label) 用中文, 让用户看懂 (如 "人选姓名")
4. 字段顺序按模板中出现的顺序 (order 从 1 开始)
5. 文件名模式用人选姓名-项目名-客户名-时间 等拼接
6. 报告章节按模板中的实际章节顺序 (如 "一、候选人简介")
7. bodyTemplate 保留占位符原文, 不要替换 (让前端后续填值)`;

function buildUserPrompt(templateText: string): string {
  return `请解析这个 Word 报告模板,提取结构化信息。

【模板内容 (最多 12000 字)】
\`\`\`
${templateText.slice(0, 12000)}
\`\`\`

【输出 JSON Schema - 严格遵守】
{
  "fields": [
    {"key": "candidate_name", "label": "人选姓名", "order": 1},
    {"key": "project_name", "label": "项目名称", "order": 2},
    {"key": "client_name", "label": "客户名称", "order": 3},
    {"key": "company_name", "label": "猎企名称", "order": 4},
    {"key": "position", "label": "岗位名称", "order": 5},
    {"key": "date", "label": "报告日期", "order": 6}
  ],
  "filenamePattern": "{candidate_name}-{project_name}-{client_name}-{date}.docx",
  "contentSections": [
    {
      "heading": "一、候选人简介",
      "bodyTemplate": "{candidate_name} 拥有 X 年工作经验..."
    },
    {
      "heading": "二、核心技能",
      "bodyTemplate": "技术栈: ..."
    }
  ]
}

【提取规则】
1. **fields**:
   - 扫描模板中所有 {xxx} 或 {{xxx}} 格式的占位符
   - key 用英文 snake_case (candidate_name, project_name, client_name, company_name, position, date, recommend_reason, salary, contact_info 等)
   - label 推断中文 (人选姓名/项目名称/客户名称/猎企名称/岗位名称/报告日期/推荐理由/薪酬范围/联系方式)
   - order 按模板中出现的顺序编号 (1, 2, 3, ...)
   - 如果模板没有显式占位符但有字段名 (如 "候选人姓名: ____"), 也要提取
   - 同一占位符出现多次只算一个 field

2. **filenamePattern**:
   - 推断合理的文件名模式, 常用: {candidate_name}-{project_name}-{client_name}-{date}.docx
   - 必含 {date} (报告日期)
   - 文件名要适合 Windows/Mac 文件系统 (避免特殊字符)

3. **contentSections**:
   - 提取报告的章节结构 (按模板中的 "一、" "二、" 或 "##" 标题)
   - heading 保留原文 (如 "一、候选人简介" / "二、推荐理由")
   - bodyTemplate 保留占位符原文 (如 "{candidate_name} 拥有 X 年经验...")

4. **没识别到的字段**: 宁可少识别, 也不要瞎编

5. **紧凑 JSON, 不要换行/注释**`;
}

// ============== 健壮 LLM 包装 (跟 job-profile.ts 一致) ==============

async function llmChatWithRetry(
  systemPrompt: string,
  userPrompt: string,
  opts: LLMOptions = {}
): Promise<string> {
  const MAX_ATTEMPTS = 2;
  let lastError: any;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    // 第二次加严格提示, 逼 LLM 返纯 JSON
    const prompt = attempt === 1
      ? userPrompt
      : userPrompt + `\n\n【重要】请严格只输出 JSON, 不要用 \`\`\` 包裹, 不要任何解释文字, 不要省略字段。`;
    try {
      const raw = await llmChat(systemPrompt, prompt, {
        jsonMode: true,
        maxTokens: 2500 + attempt * 500,
        ...opts,
      });
      // 预检解析 - 失败下一轮 retry
      safeJsonParse(raw);
      return raw;
    } catch (e: any) {
      lastError = e;
      console.warn(`[template-parser] attempt ${attempt} 失败: ${e?.message?.slice(0, 100)}`);
      if (attempt === MAX_ATTEMPTS) throw e;
    }
  }
  throw lastError;
}

// ============== 工具: 字段清洗 + 校验 ==============

const KEY_RE = /^[a-z][a-z0-9_]*$/;

/**
 * 兜底填充 + 字段校验 (跟 T2.5 sanitizeProfile 同模式)
 */
function sanitizeTemplate(raw: any): ParsedTemplate {
  // fields
  const fields: TemplateField[] = [];
  if (Array.isArray(raw?.fields)) {
    for (const f of raw.fields) {
      if (!f || typeof f !== "object") continue;
      const key = typeof f.key === "string" ? f.key.trim() : "";
      const label = typeof f.label === "string" ? f.label.trim() : "";
      // key 必须匹配 snake_case
      if (!key || !KEY_RE.test(key)) continue;
      // label 至少 1 字
      if (!label) continue;
      // order: 默认给递增序号
      const order = typeof f.order === "number" && Number.isFinite(f.order) && f.order > 0
        ? Math.floor(f.order)
        : fields.length + 1;
      // 去重 (同一 key 只保留第一个)
      if (fields.some((x) => x.key === key)) continue;
      fields.push({ key, label, order });
    }
  }
  // 重新规整 order (从 1 开始连续)
  fields.forEach((f, i) => (f.order = i + 1));

  // filenamePattern
  let filenamePattern = typeof raw?.filenamePattern === "string" ? raw.filenamePattern.trim() : "";
  if (!filenamePattern) {
    filenamePattern = "{candidate_name}-{date}.docx";
  }
  // 必含 {date} 占位符
  if (!filenamePattern.includes("{date}")) {
    // 自动补 {date} 在 .docx 前
    filenamePattern = filenamePattern.replace(/\.docx$/i, "-{date}.docx");
  }

  // contentSections
  const contentSections: ContentSection[] = [];
  if (Array.isArray(raw?.contentSections)) {
    for (const s of raw.contentSections) {
      if (!s || typeof s !== "object") continue;
      const heading = typeof s.heading === "string" ? s.heading.trim() : "";
      const bodyTemplate = typeof s.bodyTemplate === "string" ? s.bodyTemplate.trim() : "";
      if (!heading) continue;
      contentSections.push({ heading, bodyTemplate });
    }
  }

  return { fields, filenamePattern, contentSections };
}

// ============== 主入口 ==============

/**
 * 解析报告模板
 * @param text 模板纯文本 (.docx 提取后) (≤ 16000 字符)
 * @returns 解析结果 (含 template + 元数据)
 * @throws 当 text 超过上限时; LLM 失败时返 emptyTemplate (不抛错)
 */
export async function parseReportTemplate(text: string): Promise<ParseTemplateResult> {
  const t0 = Date.now();

  // ===== 1. 入参校验 =====
  if (typeof text !== "string") {
    throw new Error("parseReportTemplate: text 必须是字符串");
  }
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    // 空字符串: 直接返空 template, 不调 LLM (节省 token)
    return {
      template: emptyTemplate(),
      originalLength: 0,
      durationMs: 0,
      model: "none",
    };
  }
  if (text.length > MAX_INPUT_CHARS) {
    throw new Error(
      `parseReportTemplate: text 超过 ${MAX_INPUT_CHARS} 字符上限 (实际 ${text.length})`
    );
  }

  // ===== 2. LLM 主调用 (带 retry) =====
  let raw: string;
  try {
    raw = await llmChatWithRetry(
      SYSTEM_PROMPT,
      buildUserPrompt(text),
      { temperature: 0.2, jsonMode: true, maxTokens: LLM_MAX_TOKENS }
    );
  } catch (e: any) {
    console.error(`[template-parser] LLM 调用失败, 返空 template: ${e?.message?.slice(0, 200)}`);
    return {
      template: emptyTemplate(),
      originalLength: text.length,
      durationMs: Date.now() - t0,
      model: MINIMAX_MODEL,
    };
  }

  // ===== 3. 解析 JSON (safeJsonParse 已 5+ 轮 fallback) =====
  let parsed: any;
  try {
    parsed = safeJsonParse<any>(raw);
  } catch (e: any) {
    console.error(`[template-parser] JSON parse failed, 返空 template: ${e?.message?.slice(0, 200)}`);
    return {
      template: emptyTemplate(),
      originalLength: text.length,
      durationMs: Date.now() - t0,
      model: MINIMAX_MODEL,
    };
  }

  // ===== 4. 字段清洗 + 校验 =====
  const template = sanitizeTemplate(parsed);

  return {
    template,
    originalLength: text.length,
    durationMs: Date.now() - t0,
    model: MINIMAX_MODEL,
  };
}

// ============== 工具: 根据模板生成文件名 ==============

/**
 * 根据模板的 filenamePattern + 字段值, 生成实际文件名
 * 特殊处理: {date} 自动填今日 (YYYYMMDD)
 */
export function generateFilename(
  template: ParsedTemplate,
  fieldValues: Record<string, string>
): string {
  let pattern = template.filenamePattern;
  for (const [key, value] of Object.entries(fieldValues)) {
    // 转义 regex 特殊字符
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    pattern = pattern.replace(new RegExp(`\\{${escaped}\\}`, "g"), value || "");
  }
  // {date} 默认今日 YYYYMMDD
  if (pattern.includes("{date}")) {
    const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    pattern = pattern.replace(/\{date\}/g, date);
  }
  // 兜底: 未替换的 {xxx} 用 underscore 替换
  pattern = pattern.replace(/\{[a-z_]+\}/g, "unknown");
  // 文件名安全: 移除 Windows/Mac 非法字符
  pattern = pattern.replace(/[\\/:*?"<>|]/g, "_");
  return pattern;
}
