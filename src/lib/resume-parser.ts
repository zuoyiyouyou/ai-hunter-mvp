// AI Hunter 简历解析 (D1 工具 #2) - 30 字段结构化输出
// 输入: { source: "pdf" | "docx" | "html" | "platform" | "manual", content, sourceUrl? }
// 输出: SQLite 兼容的 30 字段 JSON
// 关键约束:
//   - redFlagSignals 必填 (即使是空数组)
//   - rawResumeText 必须保留 (用于全文检索)
//   - 多值用逗号分隔 (skills / languages / certifications)
//   - 结构化数据用 JSON.stringify 编码到 String 字段
//
// 设计:
//   - 复用 src/lib/llm.ts 的 llmChat (2 key failover + think tag strip)
//   - parseResumeTriple: 3 次 LLM 调用 (不同 temperature), 合并取最完整结果
//   - 文件类型预处理: PDF → pdf-parse, DOCX → mammoth, HTML → regex strip
//   - 容错: 极简简历 (3 字段) 也必须返回 30 字段 schema, 缺的填 null

import { MINIMAX_MODEL } from "@/lib/llm-model";
import { llmChat, getUsageSnapshot } from "@/lib/llm";
import {
  RESUME_PARSE_MAX_TOKENS,
  RESUME_PARSE_THINK_MAX_TOKENS,
  REASONING_EXHAUSTED_REASON,
  isReasoningExhausted,
  clipResumeText,
} from "@/lib/resume-parse-budget";
import {
  isUsableParseResult,
  reconcileCurrentRole,
  nameFromFileName,
  isPlaceholderName,
  locationFromResumeText,
  techStackFromResume,
} from "@/lib/resume-postprocess";
import { assessResumeText, formatQualityStats } from "@/lib/resume-text-quality";
import { withLlmCache } from "@/lib/llm-cache";

// ============== LLM 结果缓存 (2026-12-10) ==============
//
// ⚠️ 改 prompt / 换模型 / 改 28 字段 schema 时**必须 bump 这个版本号**,
//   否则会命中旧缓存, 出现"改了没生效"的错觉。
export const RESUME_PARSE_CACHE_VERSION = "v1";

/** 简历解析结果缓存 7 天 (同一份文本的解析结果是确定的) */
export const RESUME_PARSE_CACHE_TTL_MS = Number(
  process.env.RESUME_PARSE_CACHE_TTL_MS || 7 * 24 * 60 * 60 * 1000,
);

// ============== 类型定义 ==============

export type ResumeSource = "pdf" | "docx" | "html" | "platform" | "manual";

export interface ResumeParseInput {
  source: ResumeSource;
  /** 已提取的文本 (manual/platform 模式直接传), 或 base64-encoded 二进制 (pdf/docx) */
  content: string;
  /** PDF/DOCX 时传 base64; 文本模式忽略 */
  contentBase64?: string;
  /** 简历来源 URL (LinkedIn / Boss直聘 / 个人站) */
  sourceUrl?: string;
  /**
   * 原始文件名 (可选)。
   *
   * 用途: 姓名兜底。有些 PDF 是双栏排版, 姓名在页眉或图形区域, pdf-parse 抽不到 ——
   * 批次 3 的孙源, 3466 字文本里一次都没出现"孙源"; 而 candidate-importer 遇到空姓名
   * 会直接 skip, 这个人就彻底不入库。猎头场景文件名几乎总带姓名, 是现成的补救来源。
   */
  sourceFileName?: string;
  /**
   * 跳过 LLM 结果缓存 (2026-12-10)。
   *
   * 显式「重新解析」时传 true —— 否则命中缓存会变成空操作。
   */
  noCache?: boolean;
}

export interface ResumeParseResult {
  // ===== 基础信息 (6) =====
  name: string | null;
  email: string | null;
  phone: string | null;
  gender: string | null;
  age: number | null;
  location: string | null;

  // ===== 职业 (4) =====
  currentCompany: string | null;
  currentPosition: string | null;
  currentLevel: string | null;
  totalWorkYears: number | null;

  // ===== 期望 (2) =====
  expectedSalary: number | null;   // 万
  expectedLocations: string;       // 逗号分隔

  // ===== 结构化 JSON 字段 (5) - SQLite 兼容 =====
  workExperiences: string;         // JSON 数组
  projectExperiences: string;      // JSON 数组
  education: string;               // JSON 数组
  careerTimeline: string;          // JSON 数组
  careerGaps: string;              // JSON 数组

  // ===== 多值字段 (4) - 逗号分隔 =====
  skills: string;
  /**
   * 技术栈 (2026-11-29 第八轮新增)。
   *
   * 与 skills 的区别: skills 是"会的"(含软技能、方法论), techStack 只放**技术类**元素
   * (语言/框架/中间件/工具/平台)。分开的理由:
   *   - 人才画像的"技能覆盖"要拿技术栈去比赛道词表, 混进"沟通协调""项目管理"会稀释覆盖率
   *   - 岗位适配的必备项匹配要区分"写过某个技术"和"具备某项能力"
   *
   * 原来 Candidate.techStack 这一列一直存在, 但没有任何一处往里写 —— 解析 prompt 里没有
   * 这个字段, 导入器也不写, 于是全库 34 人只有 3 人有值 (还是历史测试数据)。
   * 消费方 (技术深度/技能增长) 却一直在读它, 读到空就当"没有技术栈"。
   */
  techStack: string;
  languages: string;
  certifications: string;

  // ===== 评估字段 (7) - JSON 字符串 =====
  managementExp: string;           // JSON 对象 {total_years, max_team_size, currently_managing}
  industryExp: string;             // JSON 对象 {互联网: 8, 金融: 2}
  companyTierHistory: string;      // JSON 数组
  businessFocus: string;           // JSON 数组
  softSkillsSignals: string;       // JSON 数组
  potentialSignals: string;        // JSON 数组
  redFlagSignals: string;          // JSON 数组 (必填, 至少 [])

  // ===== 原始 (2) =====
  rawResumeText: string;
  sourceUrl: string | null;

  // ===== LLM 元数据 (3) =====
  parseModel: string;
  parseTokens: number;
  parseTime: number;
}

// LLM 内部返回的 JSON shape (中转用)
interface LlmResumeJson {
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  gender?: string | null;
  age?: number | null;
  location?: string | null;
  current_company?: string | null;
  current_position?: string | null;
  current_level?: string | null;
  total_work_years?: number | null;
  expected_salary_wan?: number | null;
  expected_locations?: string[] | null;
  work_experiences?: any[] | null;
  project_experiences?: any[] | null;
  education?: any[] | null;
  career_timeline?: any[] | null;
  career_gaps?: any[] | null;
  skills?: string[] | null;
  /** 技术栈 (2026-11-29 引入; 只放技术类元素, 与 skills 分开) */
  tech_stack?: string[] | null;
  languages?: string[] | null;
  certifications?: string[] | null;
  management_experience?: any | null;
  industry_experience?: Record<string, number> | string[] | null;
  company_tier_history?: string[] | null;
  business_focus?: string[] | null;
  soft_skills_signals?: string[] | null;
  potential_signals?: string[] | null;
  red_flag_signals?: string[] | null;
}

// ============== 常量 ==============

const SYSTEM_PROMPT = `你是一位顶级猎头公司的简历分析专家,擅长从原始简历中精准提取结构化信息。
- 必须严格按 JSON Schema 输出,不要输出 JSON 之外的任何文字
- 提取不到填 null,绝对不要编造
- red_flag_signals 是必填字段,无风险时输出空数组 []
- 所有数组字段(经历/项目/技能等)输出时直接给数组,我会做二次编码
- 日期格式: YYYY-MM 或 YYYY-MM-DD, 推断不出的填 null
- 薪资: 期望薪资单位是"万/年", 范围给下限
- 工作年限: 算小数, 1年6个月 = 1.5`;

const USER_PROMPT_TEMPLATE = (resumeText: string) => `
请分析以下简历,提取结构化信息。

## 简历内容 (已去噪; 超过 12000 字时保留开头与结尾, 中间有省略标记)
\`\`\`
${clipResumeText(resumeText)}
\`\`\`

## 输出 JSON Schema (严格对齐,字段名用下划线)
{
  "name": "姓名 (string|null)",
  "email": "邮箱 (string|null)",
  "phone": "电话 (string|null)",
  "gender": "男|女|null",
  "age": 30,
  "location": "当前城市 (string|null)",
  "current_company": "现公司 (string|null)",
  "current_position": "现职位 (string|null)",
  "current_level": "职级 P6|P7|null",
  "total_work_years": 5.5,
  "expected_salary_wan": 50,
  "expected_locations": ["城市1"],
  "work_experiences": [
    {"company": "公司名", "position": "职位", "start_date": "2020-01", "end_date": "present", "duration_months": 41, "description": "职责", "achievements": ["成果1"], "team_size_managed": 3}
  ],
  "project_experiences": [
    {"name": "项目名", "role": "角色", "start_date": "2020-01", "end_date": "2022-09", "tech_stack": ["技术1"], "team_size": 5, "description": "项目描述", "achievements": ["业绩1"]}
  ],
  "education": [
    {"school": "学校", "school_tier": "985|211|普通|海外|null", "degree": "本科", "major": "专业", "graduation_year": 2020}
  ],
  "career_timeline": [
    {"date": "2020-01", "event": "事件", "type": "join|promotion|leave|education"}
  ],
  "career_gaps": [
    {"start": "2020-06", "end": "2020-09", "duration_months": 3, "reason": "待推断"}
  ],
  "skills": ["技术1", "技术2"],
  "tech_stack": ["编程语言/框架/中间件/工具", "只放技术, 不放沟通协调这类软技能"],
  "languages": ["英语商务流利"],
  "certifications": ["PMP"],
  "management_experience": {"total_years": 2, "max_team_size": 8, "currently_managing": true},
  "industry_experience": {"互联网": 8},
  "company_tier_history": ["大厂"],
  "business_focus": ["toC"],
  "soft_skills_signals": ["逻辑清晰(具体体现)"],
  "potential_signals": ["3年连升2级"],
  "red_flag_signals": ["频繁跳槽(平均 < 1 年)"]
}

## 关键提醒
1. 紧凑 JSON,不要注释/换行; 数组/对象不要嵌套过深
2. red_flag_signals 即使无风险也输出 []
3. expected_salary_wan 是数字
4. 数组字段保持数组
5. 提取不到填 null,不要瞎猜`;

// ============== 文件预处理 ==============

/**
 * 从 PDF 二进制提取纯文本
 */
export async function extractPdfText(buffer: Buffer): Promise<string> {
  // pdf-parse 2.x 是 ESM 模式, 默认导出在 .default
  const pdfParseModule: any = await import("pdf-parse");
  const pdfParse = pdfParseModule.default || pdfParseModule;
  const result = await pdfParse(buffer);
  return (result.text || "").trim();
}

/**
 * 从 DOCX 二进制提取纯文本 (mammoth)
 */
export async function extractDocxText(buffer: Buffer): Promise<string> {
  const mammoth = await import("mammoth");
  const result = await mammoth.extractRawText({ buffer });
  return (result.value || "").trim();
}

/**
 * 从 HTML 提取纯文本 (去 script/style/标签, 保留换行)
 */
export function extractHtmlText(html: string): string {
  let text = html;
  // 去 <script> / <style>
  text = text.replace(/<script[\s\S]*?<\/script>/gi, " ");
  text = text.replace(/<style[\s\S]*?<\/style>/gi, " ");
  // 块级标签前换行
  text = text.replace(/<\/?(p|div|br|li|h[1-6]|tr)[^>]*>/gi, "\n");
  // 去所有标签
  text = text.replace(/<[^>]+>/g, " ");
  // HTML entity decode (基础)
  text = text
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
  // 多空白行合并
  text = text.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n");
  return text.trim();
}

/**
 * 智能预处理: 根据 source 提取纯文本
 */
export async function preprocessToText(input: ResumeParseInput): Promise<string> {
  const { source, content, contentBase64 } = input;
  switch (source) {
    case "pdf": {
      if (!contentBase64) {
        throw new Error("PDF source 需要 contentBase64 字段");
      }
      const buf = Buffer.from(contentBase64, "base64");
      return extractPdfText(buf);
    }
    case "docx": {
      if (!contentBase64) {
        throw new Error("DOCX source 需要 contentBase64 字段");
      }
      const buf = Buffer.from(contentBase64, "base64");
      return extractDocxText(buf);
    }
    case "html": {
      // content 可以是 HTML, 也可以是已经处理好的文本
      // 启发式: 包含 <html 或 <div 视作 HTML
      //
      // ⚠️ 2026-12-14: 批量导入传的是 { source:"html", content:"", contentBase64:<base64> },
      //   这里原来只读 content ⇒ 永远拿到空串 ⇒ HTML 文件一律报"文件里没抽到文字"
      //   (实测: 生产批量导入 .html → chars=0 → error)。
      //   单份录入 (/api/resume/extract) 走的是另一条路, 直接把 buffer 转字符串, 所以没暴露。
      //   修法: content 为空时从 contentBase64 解。
      const raw = content || (contentBase64 ? Buffer.from(contentBase64, "base64").toString("utf8") : "");
      if (/<(html|div|p|br)[\s>]/i.test(raw)) {
        return extractHtmlText(raw);
      }
      return raw;
    }
    case "manual":
    case "platform":
    default:
      // 文本直传
      return content;
  }
}

// ============== LLM 解析 (Triple = 3 次不同 temperature 调用) ==============

/**
 * 单次 LLM 解析尝试 (带超时, 防止 M3 慢响应拖死整个流程)
 * 返回原始 JSON, 失败/字段不足返回 null
 */
async function parseOneShot(
  resumeText: string,
  temperature: number,
  timeoutMs: number = 90_000,
  mode: "fast" | "think" = "fast"
): Promise<{ data: LlmResumeJson | null; tokens: number; empty?: "reasoning_exhausted" }> {
  // 重要: structuredClone 深拷贝, 否则 before/after 共享内层对象, diff 永远 = 0
  const before = structuredClone(getUsageSnapshot());
  let timer: NodeJS.Timeout | undefined;
  try {
    const llmPromise = llmChat(SYSTEM_PROMPT, USER_PROMPT_TEMPLATE(resumeText), {
      temperature,
      jsonMode: true,
      // 两段式 (2026-11-28): 默认快模式关推理。
      // 推理会先把输出预算吃干 —— 实测 9261 字简历在 16000 预算下 reasoning 吃掉绝大部分,
      // 正文 JSON 只吐 788 字符就被截断; 关掉推理后 reasoning_tokens=0, JSON 完整且 5-15s 出结果。
      // 深思模式只在快模式拿不到合法 JSON 时兜底, 预算给到 24000。
      thinking: mode === "fast" ? "disabled" : "auto",
      maxTokens:
        mode === "fast" ? RESUME_PARSE_MAX_TOKENS : RESUME_PARSE_THINK_MAX_TOKENS,
    });
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`LLM call timeout after ${timeoutMs}ms (temp=${temperature})`)),
        timeoutMs
      );
    });
    const raw = await Promise.race([llmPromise, timeoutPromise]);

    // 空正文要单独识别: 这不是"模型答错", 是推理把输出预算吃干了。
    // 混在 safeJsonParse failed 里就看不出来, 也没法在统计里发现。
    if (isReasoningExhausted(raw)) {
      console.warn(
        `[resume-parser] 空正文 (mode=${mode}, temp=${temperature}, maxTokens=${mode === "fast" ? RESUME_PARSE_MAX_TOKENS : RESUME_PARSE_THINK_MAX_TOKENS}, 简历 ${resumeText.length} 字):` +
          ` 疑似推理占满输出预算, 该次解析被丢弃`
      );
      return { data: null, tokens: 0, empty: "reasoning_exhausted" };
    }

    // 关键: M3 在长输入时偶尔返回 ```json...``` 包裹 (llm.ts 的 stripMarkdownCodeBlock
    // 只处理首尾完整匹配, 末尾有杂文本时失败). 在这里做更宽松的解析.
    const data = safeJsonParse(raw) as LlmResumeJson | null;
    if (!data) {
      console.warn(`[resume-parser] safeJsonParse failed for temp=${temperature}, raw length=${raw.length}`);
      return { data: null, tokens: 0 };
    }
    // 排障用: 置 RESUME_PARSE_DUMP_RAW=<目录> 时把模型原始返回落盘。
    // 加这个是因为"某个字段总是抽不出来"这类问题无法靠日志判断 —— 需要看模型到底返回了什么,
    // 而 llm.ts 会把 <think> 剥掉, 拿不到现场。
    if (process.env.RESUME_PARSE_DUMP_RAW) {
      try {
        const dir = process.env.RESUME_PARSE_DUMP_RAW;
        const { mkdirSync, writeFileSync } = await import("node:fs");
        mkdirSync(dir, { recursive: true });
        writeFileSync(
          `${dir}/${mode}-t${temperature}-${Date.now()}.json`,
          typeof raw === "string" ? raw : JSON.stringify(raw),
          "utf8"
        );
      } catch {
        /* 排障钩子失败不能影响主流程 */
      }
    }
    // 可用性判定 (2026-11-28 放宽):
    // 原判定是"name/email/phone 三项全空 → 丢掉整份结果"。孙源那份 3466 字,
    // 模型返回 filled=18、六个结构化证据字段全有值, 只因姓名没抽出来就被整份丢弃,
    // 候选人以空 schema 入库 —— 一个字段的空缺不该让一个人彻底消失。
    // 现在只有"身份三项空 且 结构化证据也不足 3 项"才判无效 (那才是真的答非所问)。
    const usability = isUsableParseResult(data as unknown as Record<string, unknown>);
    if (!usability.usable) {
      console.warn(
        `[resume-parser] 返回既无身份信息也无足够结构, 视为无效 (mode=${mode}, temp=${temperature}, 简历 ${resumeText.length} 字): ` +
          `reason=${usability.reason} evidence=${usability.evidence} filled=${countFields(data)}`
      );
      return { data: null, tokens: 0 };
    }
    if (!usability.hasIdentity) {
      // 收下但留痕: 姓名缺失要能被统计出来, 否则"入库了但没有名字"没人发现
      console.warn(
        `[resume-parser] 姓名/邮箱/手机均缺失, 但结构化证据 ${usability.evidence} 项可用, 保留结果 (mode=${mode}, temp=${temperature})`
      );
    }
    const after = structuredClone(getUsageSnapshot());
    const tokens =
      (after.primary.promptTokens - before.primary.promptTokens) +
      (after.primary.completionTokens - before.primary.completionTokens) +
      (after.secondary.promptTokens - before.secondary.promptTokens) +
      (after.secondary.completionTokens - before.secondary.completionTokens);
    return { data, tokens: Math.max(0, tokens) };
  } catch (e) {
    console.warn(`[resume-parser] parseOneShot failed (temp=${temperature}):`, (e as Error).message);
    return { data: null, tokens: 0 };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 宽松 JSON 解析: 处理 M3 常见的 ```json...``` 包裹 + think 标签 + 末尾杂文本
 * 不能修改 llm.ts, 在这里做兜底
 */
function safeJsonParse(raw: string): any | null {
  if (!raw) return null;
  const candidates: string[] = [];

  // 1. 原始
  candidates.push(raw.trim());

  // 2. 去 think 标签
  candidates.push(raw.replace(/<think>[\s\S]*?<\/think>/g, "").trim());

  // 3. 提取第一个 ```json ... ``` 块 (M3 常见, 即使有杂文本也能提取)
  const fenceMatch = raw.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (fenceMatch) candidates.push(fenceMatch[1].trim());

  // 4. 找第一个 { 到匹配的 } (嵌套括号匹配)
  const firstBrace = raw.indexOf("{");
  if (firstBrace >= 0) {
    let depth = 0;
    let inString = false;
    let escape = false;
    for (let i = firstBrace; i < raw.length; i++) {
      const c = raw[i];
      if (escape) { escape = false; continue; }
      if (c === "\\") { escape = true; continue; }
      if (c === '"' && !escape) { inString = !inString; continue; }
      if (inString) continue;
      if (c === "{") depth++;
      else if (c === "}") {
        depth--;
        if (depth === 0) {
          candidates.push(raw.substring(firstBrace, i + 1));
          break;
        }
      }
    }
  }

  // 尝试所有候选
  for (const c of candidates) {
    if (!c) continue;
    try {
      return JSON.parse(c);
    } catch {
      // 继续尝试下一个
    }
  }
  return null;
}

/**
 * 合并多个 LLM 解析结果: 字段级 union (取最完整的)
 * 数组字段: 优先 longer
 * 标量字段: 优先非空
 */
function mergeResults(results: LlmResumeJson[]): LlmResumeJson {
  if (results.length === 0) return {};
  if (results.length === 1) return results[0];
  // 选字段填充度最高的作为 base
  const sorted = [...results].sort((a, b) => countFields(b) - countFields(a));
  const base: any = { ...sorted[0] };
  for (const r of results) {
    for (const k of Object.keys(r) as (keyof LlmResumeJson)[]) {
      const v = r[k];
      if (v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0)) {
        continue; // 空值不覆盖
      }
      if (Array.isArray(v) && Array.isArray(base[k])) {
        // 数组: 取更长的
        if (v.length > base[k].length) {
          base[k] = v;
        }
      } else {
        // 标量: 优先非空
        if (base[k] === null || base[k] === undefined || base[k] === "" || (Array.isArray(base[k]) && base[k].length === 0)) {
          base[k] = v;
        }
      }
    }
  }
  return base;
}

function countFields(obj: any): number {
  if (!obj) return 0;
  let n = 0;
  for (const v of Object.values(obj)) {
    if (v !== null && v !== undefined && v !== "") {
      if (Array.isArray(v) ? v.length > 0 : true) n++;
    }
  }
  return n;
}

/**
 * Triple 解析: 3 次不同 temperature 调用, 合并取最完整
 * 策略: 短输入 (≤1000 字) 走 3 次以求质量, 中等 (1000-2500 字) 走 1 次保速度
 *       任何一次成功后字段数 ≥ 10 立即 break
 */
export async function parseResumeTriple(
  resumeText: string,
  sourceUrl: string | null = null,
  sourceFileName: string | null = null
): Promise<ResumeParseResult> {
  const start = Date.now();
  const len = resumeText.length;
  const isShort = len <= 1000;
  const isMedium = len <= 2500;
  // 温度可被环境变量覆盖 (2026-11-28)。
  //
  // 为什么要有这个开关: 抽取结果在单次调用之间不稳定 —— 同一份简历(06_刘纯明)
  // 两次跑出 education=[], 第三次才抽到学历; 44_王磊刚 一次 0 个项目、一次 8 个。
  // 这不是"能力不够", 是采样波动。要量化这种波动就必须能把温度钉死做对照,
  // 否则每次实验的差异分不清是改动效果还是采样噪声。
  // 设了 RESUME_PARSE_TEMP 时只跑一次 (不做多温度重试), 保证实验干净。
  const envTempRaw = process.env.RESUME_PARSE_TEMP;
  const envTemp = envTempRaw === undefined ? null : Number(envTempRaw);
  const temps =
    envTemp !== null && Number.isFinite(envTemp)
      ? [envTemp]
      : isShort
        ? [0.2, 0.35, 0.5]
        : isMedium
          ? [0.3]
          : [0.3];
  // 2026-12-08 修正: perCallTimeout 从 60s 提到 180s
  //
  // 为什么必须改 (生产事故实测):
  //   M3.1-Flash 的实测生成速率 = 91~125 tok/s
  //   而完整 schema (28 个字段) 的 JSON 输出**必然打满 max_tokens**
  //   (实测 completion=8000, finish_reason=length)
  //   ⇒ 单次调用的最短耗时 = 8000/125 = 64s ~ 8000/91 = 88s
  //   ⇒ 原来的 60s 超时**比最短耗时还短** ⇒ 每次必然超时
  //
  // 事故表现 (2026-12-08 生产实测):
  //   - 每次解析恰好 240.010 秒 = 4 × 60.005s (快模式 3 次 + 深思兜底 1 次)
  //   - nginx proxy_read_timeout 60s ⇒ 用户拿到 504, 后端还在继续烧
  //   - LLMUsage 里 tok=9377 说明 LLM 其实在 60~88s 时**已经成功了**,
  //     只是被 60s 的等待窗口砍掉 ⇒ 白烧 4 × 8000 = 32000 token, 结果全是 null
  //
  // 改成 180s 后: 单次调用有足够时间跑完 (最坏 88s), 不会白跑。
  const perCallTimeout = 180_000;
  const results: LlmResumeJson[] = [];
  let totalTokens = 0;
  let sawEmptyCompletion = false;

  for (const t of temps) {
    const { data, tokens, empty } = await parseOneShot(resumeText, t, perCallTimeout, "fast");
    if (empty) sawEmptyCompletion = true;
    if (data) {
      results.push(data);
      totalTokens += tokens;
    }
    // 只要有一次成功且字段 ≥ 10, 提前结束 (省钱)
    if (results.length > 0 && countFields(results[0]) >= 10) {
      break;
    }
  }

  // 兜底 1: 快模式拿不到合法 JSON 时, 开推理重来一次 (预算 24000)。
  //
  // 为什么需要这层: 关掉推理虽然解决了"预算被吃干", 但也可能让某些排版混乱的简历
  // 抽不全(比如信息散落在表格里)。这层是保险, 不是主路径 —— 主路径必须快。
  if (results.length === 0) {
    console.warn(`[resume-parser] 快模式失败, 切深思模式重试一次 (${len} 字, 预算 ${RESUME_PARSE_THINK_MAX_TOKENS})`);
    const { data, tokens } = await parseOneShot(resumeText, 0.2, perCallTimeout, "think");
    if (data) {
      results.push(data);
      totalTokens += tokens;
    }
  }

  // 兜底 2: 仍然失败且简历很长时, 截断到 6000 字再试。
  //
  // 取舍: 截断会丢字段, 但"丢一部分"好过"整份简历空入库"。入库的 rawResumeText
  // 仍然是**完整原文**(encodeTo30Fields 拿的是外面传进来的 resumeText), 只是这次
  // 抽取看的是前半部分。长简历恰恰是信息最多、最不能丢的那批人。
  if (results.length === 0 && len > 6000) {
    console.warn(`[resume-parser] 深思模式仍失败, 截断到 6000 字最后试一次 (原长 ${len} 字)`);
    const { data, tokens } = await parseOneShot(resumeText.slice(0, 6000), 0.2, perCallTimeout, "fast");
    if (data) {
      results.push(data);
      totalTokens += tokens;
    }
  }

  // 至少要有一次成功; 否则走兜底 (空 schema, 仅填 rawResumeText)
  if (results.length === 0) {
    return buildEmptyResult(
      resumeText,
      sourceUrl,
      start,
      totalTokens,
      sawEmptyCompletion ? REASONING_EXHAUSTED_REASON : "all_attempts_failed"
    );
  }

  const merged = mergeResults(results);
  return encodeTo30Fields(merged, resumeText, sourceUrl, start, totalTokens, sourceFileName);
}

// ============== 30 字段编码 (SQLite 兼容) ==============

function encodeTo30Fields(
  data: LlmResumeJson,
  rawResumeText: string,
  sourceUrl: string | null,
  start: number,
  tokens: number,
  sourceFileName: string | null = null
): ResumeParseResult {
  const safeStr = (v: any): string | null => {
    if (v === null || v === undefined) return null;
    const s = String(v).trim();
    return s === "" ? null : s;
  };
  const safeNum = (v: any): number | null => {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const safeArr = (v: any): any[] => {
    if (!v) return [];
    return Array.isArray(v) ? v : [v];
  };
  const safeObj = (v: any): any => {
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    return v;
  };

  // 现公司/现职位回填, 见下方 currentCompany 处的注释
  const reconciled = reconcileCurrentRole(
    safeStr(data.current_company),
    safeStr(data.current_position),
    safeArr(data.work_experiences) as Array<{ company?: unknown; position?: unknown }>
  );
  if (reconciled.filledCompany || reconciled.filledPosition) {
    console.warn(
      `[resume-parser] 现公司/现职位由工作经历回填: company=${reconciled.filledCompany} position=${reconciled.filledPosition}`
    );
  }

  // 姓名兜底: 模型没抽到时用文件名猜 (见 ResumeParseInput.sourceFileName 的注释)
  // 另外要挡掉"尊称当姓名": 模型偶尔会返回「于先生」这种值。它比 null 更糟 ——
  // null 还能走文件名兜底, 「于先生」会被当成真名入库, 之后对不上人。
  const rawName = safeStr(data.name);
  const nameFromLlm = rawName && !isPlaceholderName(rawName) ? rawName : null;
  if (rawName && !nameFromLlm) {
    console.warn(`[resume-parser] 模型返回的姓名是尊称而非人名, 已丢弃: ${JSON.stringify(rawName)}`);
  }
  const nameFromFile = nameFromLlm ? null : nameFromFileName(sourceFileName);
  if (!nameFromLlm && nameFromFile) {
    console.warn(
      `[resume-parser] 姓名由文件名兜底: ${JSON.stringify(nameFromFile)} (原始文件名 ${JSON.stringify(sourceFileName)})`
    );
  }

  // 城市兜底 (2026-11-29): 模型常把 location 留空, 而原文里「期望城市: 深圳」写得很清楚。
  // 只认标签, 不扫全文 —— 全文扫会把「深圳市某某科技有限公司」当成本人所在地。
  const locationFromLlm = safeStr(data.location);
  const locationFallback = locationFromLlm ? null : locationFromResumeText(rawResumeText);
  if (!locationFromLlm && locationFallback) {
    console.warn(`[resume-parser] 城市由原文标签兜底: ${JSON.stringify(locationFallback)}`);
  }

  // 技术栈 (2026-11-29 第八轮): 模型给了就用模型的, 没给就按词表从"自述技能 + 原文"认一遍。
  // 不做的话这一列永远是空, 而技术深度/技能增长的兜底分支一直在等它。
  const techFromLlm = safeArr(data.tech_stack)
    .map((x) => String(x ?? "").trim())
    .filter(Boolean);
  const techStack = techFromLlm.length
    ? techFromLlm.slice(0, 40).join(",")
    : techStackFromResume(safeArr(data.skills).join(","), rawResumeText);
  if (!techFromLlm.length && techStack) {
    console.warn(`[resume-parser] 技术栈由词表兜底: ${techStack.split(",").length} 项`);
  }

  return {
    // 基础
    name: nameFromLlm || nameFromFile,
    email: safeStr(data.email),
    phone: safeStr(data.phone),
    gender: safeStr(data.gender),
    age: safeNum(data.age),
    location: locationFromLlm || locationFallback,

    // 职业
    //
    // 现公司/现职位做一次机械回填 (2026-11-28): 模型常常把 work_experiences 抽得很完整,
    // 却不填这两个"汇总字段"。批次 3 实测 currentCompany 判错 6/46, 其中 **5 份是 null**,
    // 而这 5 份的 work_experiences[0].company 全对 —— 这种纯推导不该指望模型每次都写。
    // 只在原值为空时回填, 不覆盖已有值: 判错的那 1 份是"把项目名当公司",
    // 而"工行"vs"中国工商银行"这类简写与"填错"用同一套规则区分不了, 硬覆盖必然误伤。
    currentCompany: reconciled.currentCompany,
    currentPosition: reconciled.currentPosition,
    currentLevel: safeStr(data.current_level),
    totalWorkYears: safeNum(data.total_work_years),

    // 期望
    expectedSalary: safeNum(data.expected_salary_wan),
    expectedLocations: safeArr(data.expected_locations).join(","),

    // 结构化 JSON
    workExperiences: JSON.stringify(safeArr(data.work_experiences)),
    projectExperiences: JSON.stringify(safeArr(data.project_experiences)),
    education: JSON.stringify(safeArr(data.education)),
    careerTimeline: JSON.stringify(safeArr(data.career_timeline)),
    careerGaps: JSON.stringify(safeArr(data.career_gaps)),

    // 多值
    skills: safeArr(data.skills).join(","),
    techStack,
    languages: safeArr(data.languages).join(","),
    certifications: safeArr(data.certifications).join(","),

    // 评估
    managementExp: JSON.stringify(safeObj(data.management_experience) ?? {}),
    industryExp: JSON.stringify(safeObj(data.industry_experience) ?? {}),
    companyTierHistory: JSON.stringify(safeArr(data.company_tier_history)),
    businessFocus: JSON.stringify(safeArr(data.business_focus)),
    softSkillsSignals: JSON.stringify(safeArr(data.soft_skills_signals)),
    potentialSignals: JSON.stringify(safeArr(data.potential_signals)),
    // 关键: redFlagSignals 必填, 至少 []
    redFlagSignals: JSON.stringify(safeArr(data.red_flag_signals)),

    // 原始
    rawResumeText: rawResumeText.slice(0, 50000), // 上限 50k
    sourceUrl,

    // LLM 元数据
    parseModel: MINIMAX_MODEL,
    parseTokens: tokens,
    parseTime: Date.now() - start,
  };
}

function buildEmptyResult(
  rawResumeText: string,
  sourceUrl: string | null,
  start: number,
  tokens: number,
  reason: string
): ResumeParseResult {
  // 这条日志是 P0 修复的一部分: 原来 reason 传到这儿就丢了(参数名还是 _reason),
  // 结果"简历解析失败"完全没有痕迹, 只在数据库里看到一条空候选人。
  // 空 schema 是设计上的兜底, 但**必须留下原因**, 否则没人知道丢了什么、丢了多少。
  console.error(
    `[resume-parser] 解析降级为空 schema: reason=${reason}, 简历 ${rawResumeText.length} 字, 耗时 ${Date.now() - start}ms`
  );
  // 兜底: LLM 全失败时, 仍返回完整 30 字段 schema
  return {
    name: null, email: null, phone: null, gender: null, age: null, location: null,
    currentCompany: null, currentPosition: null, currentLevel: null, totalWorkYears: null,
    expectedSalary: null, expectedLocations: "",
    workExperiences: "[]", projectExperiences: "[]", education: "[]", careerTimeline: "[]", careerGaps: "[]",
    skills: "", techStack: techStackFromResume("", rawResumeText), languages: "", certifications: "",
    managementExp: "{}", industryExp: "{}", companyTierHistory: "[]", businessFocus: "[]",
    softSkillsSignals: "[]", potentialSignals: "[]", redFlagSignals: "[]",
    rawResumeText: rawResumeText.slice(0, 50000),
    sourceUrl,
    parseModel: MINIMAX_MODEL,
    parseTokens: tokens,
    parseTime: Date.now() - start,
  };
}

// ============== 主入口 ==============

/**
 * 一站式入口: 输入 {source, content, ...} → 30 字段结果
 */
export async function parseResumeFromInput(input: ResumeParseInput): Promise<ResumeParseResult> {
  const start = Date.now();
  const text = await preprocessToText(input);
  if (!text || text.length < 5) {
    // 内容太短, 走兜底
    return buildEmptyResult(text || "", input.sourceUrl ?? null, start, 0, "empty_content");
  }

  // 可读性闸门 (2026-11-28): 有些 PDF 抽出来的不是文字而是字形索引 —— 批次 3 的张晓波
  // 整份 3013 字里没有一个汉字, 却带着 421 个控制字符和 `0123456789:;<=>?@ABCDEFGHIJKLMN`
  // 这种码点连续递增的串。这种输入送模型只会白烧 2 次调用(含深思兜底)再拿到空 schema。
  // 与其让用户以为"AI 没解析出来", 不如直接判定文件问题并说清原因。
  const quality = assessResumeText(text);
  if (!quality.ok) {
    console.error(
      `[resume-parser] 文本不可读, 跳过模型调用: issue=${quality.issue} ${formatQualityStats(quality)}`
    );
    return buildEmptyResult(text, input.sourceUrl ?? null, start, 0, quality.issue || "unreadable_text");
  }

  // ============== LLM 结果缓存 (2026-12-10) ==============
  //
  // 为什么缓存: 同一份简历被反复解析是真实高频场景 (顾问重复上传、批量导入里
  //   同一份简历重试、用户手滑点两次「重新解析」)。每次都是完整跑一遍
  //   M3.1-Flash 的 28 字段 schema —— 实测 ~75s + 约 32000 token。
  //   命中缓存后 ~10ms, 且不烧额度 (Token Plan 额度池本来就撞过 3 次 429)。
  //
  // ⚠️ RESUME_PARSE_CACHE_VERSION: **改 prompt / 换模型 / 改 schema 时必须 bump**,
  //   否则会命中旧缓存, 出现"改了没生效"的错觉。
  const cached = await withLlmCache({
    namespace: "resume-parse",
    version: RESUME_PARSE_CACHE_VERSION,
    // 模型名进 key —— 接第二个供给源后, 不同模型的结果不能互相命中
    model: MINIMAX_MODEL,
    keyParts: [text, input.sourceUrl ?? null, input.sourceFileName ?? null],
    ttlMs: RESUME_PARSE_CACHE_TTL_MS,
    noCache: input.noCache === true,
    produce: () => parseResumeTriple(text, input.sourceUrl ?? null, input.sourceFileName ?? null),
  });
  if (cached.cached) {
    console.log(
      `[resume-parser] 缓存命中: ${text.length} 字符, 耗时 ${cached.elapsedMs}ms (省一次 LLM 调用)`,
    );
  }
  return cached.value;
}

// ============== 校验工具 (给 API 和测试用) ==============

/** 校验: 30 字段是否齐全, 关键字段是否合规 */
export function validate30Fields(r: ResumeParseResult): {
  ok: boolean;
  missing: string[];
  warnings: string[];
  filledCount: number;
} {
  const required = [
    "name", "email", "phone", "gender", "age", "location",
    "currentCompany", "currentPosition", "currentLevel", "totalWorkYears",
    "expectedSalary", "expectedLocations",
    "workExperiences", "projectExperiences", "education", "careerTimeline", "careerGaps",
    "skills", "techStack", "languages", "certifications",
    "managementExp", "industryExp", "companyTierHistory", "businessFocus",
    "softSkillsSignals", "potentialSignals", "redFlagSignals",
    "rawResumeText", "sourceUrl",
    "parseModel", "parseTokens", "parseTime",
  ];
  const missing: string[] = [];
  const warnings: string[] = [];
  let filledCount = 0;

  for (const k of required) {
    const v = (r as any)[k];
    if (v === undefined) {
      missing.push(k);
    } else if (v === null || v === "" || v === "[]" || v === "{}") {
      // 空值正常, 不计 missing
    } else {
      filledCount++;
    }
  }

  // 关键约束
  if (!("redFlagSignals" in r)) {
    missing.push("redFlagSignals (key not present)");
  } else if (r.redFlagSignals === undefined) {
    missing.push("redFlagSignals (undefined)");
  }
  if (!r.rawResumeText) {
    warnings.push("rawResumeText 为空 (会失去全文检索能力)");
  }
  if (filledCount < 5) {
    warnings.push(`仅填了 ${filledCount} 字段, 简历质量可能很低`);
  }

  return {
    ok: missing.length === 0,
    missing,
    warnings,
    filledCount,
  };
}
