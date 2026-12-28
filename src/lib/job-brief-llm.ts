// AI Hunter · 从 JD / 四段岗位摘要 自动提取猎头 SOP 职位分析 (v0.8.50.5)
//
// 用途:
//   1) 顾问在编辑/新建项目页粘贴一段 JD 后, 点「从 JD 一键提取填充」→ extractJobBriefFromJd
//   2) 顾问在主界面填写四段摘要 (岗位职责/岗位要求/人才画像/备注) 后, 点「AI 识别并填入详细字段」
//      → extractJobBriefFromBlocks
//   两者都只是产出草稿填进表单, 顾问审核修改后再保存。
//
// 原则:
//   - 输入没写的字段一律返回空串, 不许编造 (编造出来的硬性条件会直接污染评分)
//   - 只做一次抽取, 最多重试 1 次 (共 2 次); 失败抛出, 由路由返回 502 让前端提示手填
//   - maxTokens 8000: M3.1-Flash 的 reasoning 计入 completion, 预算给小了会只返回 "{}"

import { llmChat, safeJsonParse } from "@/lib/llm";
import {
  emptyJobBrief,
  sanitizeJobBrief,
  JOB_BRIEF_TEXT_KEYS,
  JOB_BRIEF_LABELS,
  COMPETENCY_OPTIONS,
  type JobBrief,
} from "@/lib/job-brief";
import {
  blocksToPromptText,
  sanitizeJobBriefBlocks,
  isBlocksEmpty,
  type JobBriefBlocks,
} from "@/lib/job-brief-blocks";

const SYSTEM_PROMPT = `你是中国头部猎头公司的资深职位分析师, 熟悉 FCG 猎头 SOP 的《客户委托职位说明书》与《职位分析提示表》。
你的任务: 从一段岗位 JD 中提取结构化职位分析。严格输出 JSON, 不要 Markdown 代码块, 不要任何解释文字。
JD 未提及的字段必须填空字符串 "", 禁止推测或编造; 每个字段要具体、可验证, 不要空话套话。`;

const BLOCKS_SYSTEM_PROMPT = `你是中国头部猎头公司的资深职位分析师, 熟悉 FCG 猎头 SOP 的《客户委托职位说明书》与《职位分析提示表》。
你的任务: 把顾问写的四段岗位摘要 (岗位职责 / 岗位要求 / 人才画像 / 备注) 拆解成结构化职位分析。严格输出 JSON, 不要 Markdown 代码块, 不要任何解释文字。
四段里没提到的字段必须填空字符串 "", 禁止推测或编造; 每个字段要具体、可验证, 保留顾问原文里的数字与限定词, 不要空话套话。`;

function schemaBlock(): string {
  const schemaFields = JOB_BRIEF_TEXT_KEYS.map((k) => `  "${k}": "对应「${JOB_BRIEF_LABELS[k]}」"`).join(",\n");
  return `{
${schemaFields},
  "competencies": ["能力素质, 只能从这些里挑: ${COMPETENCY_OPTIONS.join(" / ")}"]
}`;
}

function fieldRequirementLines(sourceDesc: string): string[] {
  return [
    "- headcount: 如 \"1人\"",
    "- responsibilities: 主要工作内容/职责/权限, 每条一行, 用换行分隔, 尽量保留原文",
    "- educationMin: 只填 博士/硕士/本科/大专/不限 之一",
    "- experienceYears: 如 \"5年以上\" 或 \"5-10年\"",
    "- professionalSkills: 专业技能/必备能力, 每条一行, 每条是一个可判断候选人是否具备的短语 (如 \"政府外联接待经验\"、\"制度流程体系搭建\"), 4-8 条",
    "- hardRequirements: 三个硬性要求, 每条一行, 从 " + sourceDesc + " 的学历/经验/资源/地点等硬门槛里提炼, 2-3 条",
    "- redLines: 不录用红线, 每条一行, 没有就留空, 不要编造",
    "- bonusPoints: 加分项, 每条一行",
    "- targetCompanies: 目标公司/标杆企业, 每条一行, 没写公司名时留空, 不要硬编",
    "- searchKeywords: 寻访搜索关键词, 用顿号分隔",
    "- interviewQuestions: 建议面试必问问题, 每条一行, 2-4 条",
    "- salaryDetail: 薪酬结构与福利, 保留原文里的数字",
    "- 其余字段 (部门/汇报对象/下属人数/到岗时间/工作地点/空缺原因/上升通道/专业/年龄/性别/语言/行业背景/资格证书/性格/软性要求/排除项/期望人选/行业分析): 输入提到才填, 没提到留空字符串 \"\"",
  ];
}

function existingBlock(existing?: Partial<JobBrief>): string[] {
  if (!existing) return [];
  const hasAny = Object.entries(existing).some(([k, v]) => {
    if (k === "blocks") return false;
    return Array.isArray(v) ? v.length > 0 : String(v || "").trim().length > 0;
  });
  if (!hasAny) return [];
  // 不把 blocks 原文再塞一遍, 避免 prompt 重复
  const { blocks: _ignored, ...rest } = existing as any;
  return [
    "【顾问已填内容（供参考, 提取时不要与之矛盾）】",
    JSON.stringify(rest, null, 1).slice(0, 2000),
    "",
  ];
}

export function buildPrompt(input: { jdText: string; projectTitle?: string; clientName?: string; existing?: Partial<JobBrief> }): string {
  const lines: string[] = [];
  lines.push(`请把下面这份 JD 拆解为猎头 SOP 职位分析 JSON。`);
  if (input.clientName) lines.push(`客户公司: ${input.clientName}`);
  if (input.projectTitle) lines.push(`岗位名称: ${input.projectTitle}`);
  lines.push("");
  lines.push("【JD 原文】");
  lines.push(String(input.jdText || "").slice(0, 8000));
  lines.push("");
  lines.push(...existingBlock(input.existing));
  lines.push("【输出 JSON Schema】");
  lines.push(schemaBlock());
  lines.push("");
  lines.push("【字段要求】");
  lines.push(...fieldRequirementLines("JD"));
  lines.push("");
  lines.push("只输出一个 JSON 对象。");

  return lines.join("\n");
}

export interface BuildBlocksPromptInput {
  blocks: JobBriefBlocks;
  projectTitle?: string;
  clientName?: string;
  existing?: Partial<JobBrief>;
}

/** 四段岗位摘要 → 结构化职位分析的 prompt 构造器 (纯函数, 单测可断言) */
export function buildBlocksPrompt(input: BuildBlocksPromptInput): string {
  const lines: string[] = [];
  lines.push(`请把下面这份岗位摘要 (顾问填写的四段文本) 拆解为猎头 SOP 职位分析 JSON。`);
  if (input.clientName) lines.push(`客户公司: ${input.clientName}`);
  if (input.projectTitle) lines.push(`岗位名称: ${input.projectTitle}`);
  lines.push("");
  lines.push("【顾问填写的岗位摘要】");
  lines.push(blocksToPromptText(input.blocks));
  lines.push("");
  lines.push(...existingBlock(input.existing));
  lines.push("【输出 JSON Schema】");
  lines.push(schemaBlock());
  lines.push("");
  lines.push("【字段要求】");
  lines.push("- 只提取四段摘要里明确提到的信息; 没提到的字段一律留空字符串 \"\", 禁止推测编造");
  lines.push(...fieldRequirementLines("四段摘要"));
  lines.push("");
  lines.push("只输出一个 JSON 对象。");

  return lines.join("\n");
}

/** 只做形状兜底: 模型多返回的 key 丢弃, 缺的 key 用空串补上 */
function shape(raw: any): JobBrief {
  const base = emptyJobBrief();
  if (!raw || typeof raw !== "object") return base;
  const out: any = { ...base };
  for (const k of JOB_BRIEF_TEXT_KEYS) {
    const v = (raw as any)[k];
    out[k] = typeof v === "string" ? v.trim() : "";
  }
  const comps = Array.isArray((raw as any).competencies) ? (raw as any).competencies : [];
  out.competencies = comps
    .map((x: any) => String(x || "").trim())
    .filter((x: string) => COMPETENCY_OPTIONS.includes(x));
  return sanitizeJobBrief(out);
}

export interface ExtractJobBriefInput {
  jdText: string;
  projectTitle?: string;
  clientName?: string;
  existing?: Partial<JobBrief>;
}

export async function extractJobBriefFromJd(input: ExtractJobBriefInput): Promise<JobBrief> {
  const prompt = buildPrompt(input);
  let lastErr: any;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const raw = await llmChat(SYSTEM_PROMPT, prompt, {
        jsonMode: true,
        temperature: 0.2,
        maxTokens: 8000,
        timeout: 90000,
      });
      const parsed = safeJsonParse<any>(raw);
      if (!parsed || typeof parsed !== "object") throw new Error("模型返回不是 JSON 对象");
      return shape(parsed);
    } catch (e: any) {
      lastErr = e;
      console.warn(`[job-brief-llm] 第 ${attempt} 次提取失败: ${e?.message?.slice(0, 120)}`);
    }
  }
  throw new Error(`职位分析提取失败: ${(lastErr?.message || String(lastErr)).slice(0, 200)}`);
}

export interface ExtractJobBriefFromBlocksOpts {
  projectTitle?: string;
  clientName?: string;
  existing?: Partial<JobBrief>;
}

/**
 * 四段岗位摘要 → 结构化 jobBrief。
 * shape() 产出的 JobBrief 不带 blocks, 这里由调用方把顾问原文附回 brief.blocks 再返回。
 */
export async function extractJobBriefFromBlocks(
  blocks: JobBriefBlocks,
  opts?: ExtractJobBriefFromBlocksOpts
): Promise<JobBrief> {
  const prompt = buildBlocksPrompt({
    blocks,
    projectTitle: opts?.projectTitle,
    clientName: opts?.clientName,
    existing: opts?.existing,
  });
  let lastErr: any;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const raw = await llmChat(BLOCKS_SYSTEM_PROMPT, prompt, {
        jsonMode: true,
        temperature: 0.2,
        maxTokens: 8000,
        timeout: 90000,
      });
      const parsed = safeJsonParse<any>(raw);
      if (!parsed || typeof parsed !== "object") throw new Error("模型返回不是 JSON 对象");
      const brief = shape(parsed);
      const cleanBlocks = sanitizeJobBriefBlocks(blocks);
      if (!isBlocksEmpty(cleanBlocks)) brief.blocks = cleanBlocks;
      return brief;
    } catch (e: any) {
      lastErr = e;
      console.warn(`[job-brief-llm/blocks] 第 ${attempt} 次提取失败: ${e?.message?.slice(0, 120)}`);
    }
  }
  throw new Error(`职位分析提取失败: ${(lastErr?.message || String(lastErr)).slice(0, 200)}`);
}
