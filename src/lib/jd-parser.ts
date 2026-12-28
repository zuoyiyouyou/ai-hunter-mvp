// AI Hunter · 工具 #1: JD 解析 + 画像 + 搜索关键词 (3 合 1)
// 规格: 7-ai-tools-spec/v1.0-spec.md L78-100
//
// 流程:
//   1) parseJobDescription(jdText)        → 结构化 JD (title/skills/experience/...)
//   2) extractTalentProfile(text)         → 画像 (hard_constraints/experience/traits/...)
//   3) 自定义 prompt: 搜索关键词 (internal boolean + external title/skills/...)
//
// 输入 schema:
//   { jdText: string, clientName?: string, profileRaw?: string, profilePresetId?: string }
// 预设 ID 走 src/lib/profile-presets.ts 里的 9 个模板
//
// 输出 schema 严格对齐 spec §工具 #1 (project + profile + searchKeywords)

import {
  llmChat,
  parseJobDescription,
  extractTalentProfile,
  safeJsonParse,
  SYSTEM_PROMPT_JD as _SP_JD,
  SYSTEM_PROMPT_EXTRACT_PROFILE as _SP_PROFILE,
} from "@/lib/llm";
import { PROFILE_PRESETS, getPresetRawText } from "@/lib/profile-presets";
import { profileJob, type JobProfile } from "@/lib/job-profile";

// ============== 类型定义 (对齐 spec) ==============

export type Urgency = "low" | "medium" | "high" | "critical";

export interface ProjectMeta {
  title: string;
  clientId?: string;
  clientName?: string;
  urgency: Urgency;
  estimatedDays: number;
  feePercent?: number; // 默认 22
}

export interface ProfileDimension {
  name: string;
  weight: number; // 0-1, 总和 = 1
  required: boolean;
  description: string;
  keywords: string[];
}

export interface TalentProfile {
  dimensions: ProfileDimension[];
  mustHave: string[];
  niceToHave: string[];
  exclude: string[];
  // 扩展字段 (来自 extractTalentProfile,前端可能用到)
  level?: string;
  summary?: string;
  keySignals?: string[];
  redFlags?: string[];
  rawText?: string; // 顾问输入的原文 / 预设 rawText
  presetId?: string;
}

export interface SearchKeywords {
  internal: {
    boolean: string;
    tags: string[];
  };
  external: {
    title: string[];
    skills: string[];
    industries: string[];
    companies: string[];
  };
  platforms: {
    liepin: string;
    boss: string;
    linkedin: string;
    job51: string;
  };
}

export interface ParseJdInput {
  jdText: string;
  clientName?: string;
  profileRaw?: string;
  profilePresetId?: string;
}

export interface ParseJdOutput {
  project: ProjectMeta;
  profile: TalentProfile;
  searchKeywords: SearchKeywords;
  /**
   * v2.0 升级: 7 大维度岗位画像 (源自 Domi "岗位画像分析" 技能)
   * 与 profile (TalentProfile/人才画像维度) 不同 — 这是 JD 本身的画像:
   *   核心技能 / 加分项 / 减分项 / 经验要求 / 软技能 / 薪酬区间 / 行业趋势
   * LLM 失败时返空 profile (兜底, 不抛错)
   */
  jobProfile?: JobProfile;
  // 调试/审计用: 原始 LLM 输出 (前端可不展示)
  debug?: {
    jdParsed?: any;
    profileParsed?: any;
    keywordsParsed?: any;
    promptProfileUsed: string;
  };
}

// ============== 入参校验 ==============

export class JdParserError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status: number = 400) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = "JdParserError";
  }
}

export function validateInput(input: any): ParseJdInput {
  if (!input || typeof input !== "object") {
    throw new JdParserError("invalid_input", "请求体必须为 JSON 对象");
  }
  const jdText = String(input.jdText || "").trim();
  if (!jdText) {
    throw new JdParserError("missing_jd_text", "jdText 必填且不能为空", 400);
  }
  if (jdText.length > 8000) {
    throw new JdParserError("jd_too_long", "jdText 不能超过 8000 字", 400);
  }
  const profileRaw = input.profileRaw ? String(input.profileRaw).trim() : undefined;
  const profilePresetId = input.profilePresetId ? String(input.profilePresetId).trim() : undefined;
  if (profileRaw && profilePresetId) {
    throw new JdParserError(
      "conflicting_profile_inputs",
      "profileRaw 与 profilePresetId 不能同时传入",
      400
    );
  }
  if (profilePresetId) {
    const preset = PROFILE_PRESETS.find((p) => p.id === profilePresetId);
    if (!preset) {
      throw new JdParserError(
        "invalid_preset_id",
        `profilePresetId 不合法,有效值: ${PROFILE_PRESETS.map((p) => p.id).join(", ")}`,
        400
      );
    }
  }
  return {
    jdText,
    clientName: input.clientName ? String(input.clientName).trim() : undefined,
    profileRaw,
    profilePresetId,
  };
}

// ============== 工具函数 ==============

/** URL 编码,中文/特殊字符安全 */
function enc(s: string): string {
  return encodeURIComponent(s);
}

/** 取前 N 个,过滤空,去重 */
function pickArray(arr: any, n: number = 5): string[] {
  if (!Array.isArray(arr)) return [];
  return Array.from(
    new Set(
      arr
        .map((x) => (typeof x === "string" ? x.trim() : ""))
        .filter((s) => s.length > 0)
    )
  ).slice(0, n);
}

/** 安全转 number,失败 fallback */
function toNum(v: any, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

// ============== 健壮 LLM 包装 (降级到 safeJsonParse) ==============
//
// M3 reasoning 模型输出偶尔会被 <think>...</think> + ``` 包裹
// parseJobDescription / extractTalentProfile 内部用 JSON.parse(await llmChat(...))
// 在 stripMarkdownCodeBlock 严格锚定不匹配时会崩
// 这里用 try-catch 包装,失败时直接调 llmChat + safeJsonParse 兜底
// (不修改 llm.ts 已有函数, 仅加新包装)

const JD_USER_PROMPT = (jdText: string) => `
请分析以下岗位JD,提取关键信息并以JSON格式返回。

JD内容:
${jdText}

请提取以下信息并以JSON格式返回:
{
  "title": "岗位名称",
  "skills_required": ["技能1", "技能2"],
  "skills_required_detail": {"技能1": {"level": "required|preferred", "category": "hard|soft"}},
  "experience_years_min": 3,
  "experience_years_max": 5,
  "experience_level": "junior|mid|senior|lead|principal",
  "education_required": "本科|硕士|博士|不限",
  "major_required": ["计算机科学"],
  "tech_stack": {"编程语言": ["Python"], "框架": ["Django"]},
  "implicit_requirements": ["技术热情", "学习能力"],
  "key_responsibilities": ["责任1", "责任2"]
}`;

const PROFILE_USER_PROMPT = (description: string) => `
【人才画像自然语言描述】
${description}

【输出 JSON Schema】
{
  "hard_constraints": {
    "gender": "男|女|不限",
    "age_min": null,
    "age_max": 35,
    "education": ["985", "211", "本科", "硕士", "博士"],
    "salary_max_wan": 50,
    "location": ["北京"]
  },
  "experience": {
    "min_years": null,
    "max_years": null,
    "min_management_years": 1,
    "max_management_years": 2,
    "min_team_size": 5,
    "max_team_size": 10,
    "industries": ["电商"],
    "company_tier": "大厂|中型|独角兽|外企",
    "business_focus": ["toC", "前端", "订单履约", "用户增长"],
    "required_positions": ["产品经理", "产品组长"]
  },
  "traits": {
    "thinking": ["逻辑清晰", "数据驱动"],
    "communication": ["协调能力"],
    "execution": ["解决复杂事务"]
  },
  "level": "高级产品经理|产品组长|P6|P7",
  "key_signals": [
    "5-10 人团队管理经验",
    "大厂电商背景",
    "toC 业务增长方向"
  ],
  "red_flags": [
    "频繁跳槽(平均 < 1 年)"
  ],
  "summary": "一句话总结这个人才画像的精髓"
}`;

async function parseJdSafe(jdText: string): Promise<any> {
  try {
    return await parseJobDescription(jdText);
  } catch (e: any) {
    console.warn(`[jd-parser] parseJobDescription 失败, 降级到 safeJsonParse: ${e?.message?.slice(0, 100)}`);
    const raw = await llmChatWithRetry(_SP_JD, JD_USER_PROMPT(jdText));
    return safeJsonParse(raw);
  }
}

async function extractProfileSafe(description: string): Promise<any> {
  try {
    return await extractTalentProfile(description);
  } catch (e: any) {
    console.warn(`[jd-parser] extractTalentProfile 失败, 降级到 safeJsonParse: ${e?.message?.slice(0, 100)}`);
    const raw = await llmChatWithRetry(_SP_PROFILE, PROFILE_USER_PROMPT(description));
    return safeJsonParse(raw);
  }
}

/**
 * LLM 调用 + safeJsonParse 自动 retry
 * 解决: M3 reasoning 模型偶尔输出被 max_tokens 截断的 JSON (没闭合)
 * 重试策略: safeJsonParse 失败时, 在 userPrompt 末尾追加"严格 JSON"提示, 重调 1 次
 * 总尝试次数: 1 (首次) + 1 (retry) = 2 次
 */
async function llmChatWithRetry(systemPrompt: string, userPrompt: string): Promise<string> {
  const MAX_ATTEMPTS = 2;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const prompt = attempt === 1
      ? userPrompt
      : userPrompt + `\n\n【重要】请严格只输出 JSON, 不要用 \`\`\` 包裹, 不要任何解释文字, 不要省略字段。`;
    const raw = await llmChat(systemPrompt, prompt, { jsonMode: true, maxTokens: 4000 + attempt * 2000 });
    // 先尝试解析; 失败则下一轮 retry
    try {
      safeJsonParse(raw);
      return raw; // 成功
    } catch (e: any) {
      console.warn(`[jd-parser] llmChatWithRetry attempt ${attempt} safeJsonParse 失败: ${e?.message?.slice(0, 100)}`);
      if (attempt === MAX_ATTEMPTS) {
        // 最后一次, 抛错让上层处理
        throw e;
      }
    }
  }
  // 不会到这里
  throw new Error("llmChatWithRetry: unreachable");
}

// ============== Step 1: parseJobDescription -> project 元数据 ==============

/** 由结构化 JD 推断 urgency + estimatedDays + title (覆盖) */
export const SYSTEM_PROMPT_PROJECT_META = `你是资深猎头项目经理。请严格按 JSON Schema 输出,不要有 JSON 外的任何文字。`;

async function inferProjectMeta(
  jdParsed: any,
  jdText: string,
  clientName?: string
): Promise<ProjectMeta> {
  const userPrompt = `
根据以下【已解析的 JD】推断项目元数据。

JD (parsed):
${JSON.stringify(jdParsed, null, 2)}

JD (raw, 截前 2000 字):
${jdText.slice(0, 2000)}

${clientName ? `客户名: ${clientName}` : "客户名: 未指定 (LLM 自行从 JD 中识别,如能识别)"}

输出 JSON Schema:
{
  "title": "客户名 · 岗位名 (如: 字节跳动 · 高级架构师; 客户名无法识别时省略前缀)",
  "urgency": "low|medium|high|critical",
  "urgency_reason": "推断依据 (一句话)",
  "estimatedDays": 30,
  "feePercent": 22
}

urgency 判定规则:
- critical: 急招,JD 含"急"/"ASAP"/"3 周内到岗"/"紧急"
- high: 1 个月内到岗 / 高优先级项目
- medium: 1-3 个月 (默认)
- low: 3 个月以上 / 储备岗

estimatedDays 规则:
- 全行业平均招聘周期 30-45 天
- 高级岗位 (架构师/总监/VP) +20 天
- 校招/初级岗位 -15 天
- critical urgency 减半

feePercent 默认 22 (行业平均),可根据 JD 难度上下浮动 18-25。`;

  const out = safeJsonParse(
    await llmChatWithRetry(SYSTEM_PROMPT_PROJECT_META, userPrompt)
  );

  // 强制 enum + 范围
  const urgency: Urgency = ["low", "medium", "high", "critical"].includes(out.urgency)
    ? out.urgency
    : "medium";
  const estimatedDays = Math.max(7, Math.min(180, toNum(out.estimatedDays, 30)));
  const feePercent = Math.max(15, Math.min(30, toNum(out.feePercent, 22)));

  return {
    title: String(out.title || "").trim() || `${clientName || "客户"} · 招聘需求`,
    clientName,
    urgency,
    estimatedDays,
    feePercent,
  };
}

// ============== Step 2: extractTalentProfile -> profile 维度 ==============

/**
 * 把 extractTalentProfile 的输出 (hard_constraints/experience/traits/...)
 * 映射成 spec 要求的 dimensions/mustHave/niceToHave/exclude 结构
 *
 * 映射规则:
 * - hard_constraints.*            → 1 个 required=true 的 dimension (硬性)
 * - experience.industries/required_positions → 1 个 required=true dimension (经验)
 * - traits.thinking/communication/execution → 1 个 required=false dimension (软技能)
 * - key_signals                   → mustHave (必备)
 * - traits.* (软)                  → niceToHave (加分)
 * - red_flags                     → exclude (排除)
 * - level/summary                  → 顶层
 */
function mapProfileToSpec(profileParsed: any, rawText: string, presetId?: string): TalentProfile {
  // ---- dimensions ----
  const dimensions: ProfileDimension[] = [];
  const hc = profileParsed?.hard_constraints || {};
  const exp = profileParsed?.experience || {};
  const tr = profileParsed?.traits || {};

  // 维度 1: 硬性约束
  const hardKeywords: string[] = [];
  if (hc.gender && hc.gender !== "不限") hardKeywords.push(`性别:${hc.gender}`);
  if (hc.age_min || hc.age_max) {
    const a: string[] = [];
    if (hc.age_min) a.push(`${hc.age_min}+`);
    if (hc.age_max) a.push(`≤${hc.age_max}`);
    hardKeywords.push(`年龄${a.join(" ")}`);
  }
  if (Array.isArray(hc.education) && hc.education.length) {
    hardKeywords.push(`学历:${hc.education.join("/")}`);
  }
  if (hc.salary_max_wan) hardKeywords.push(`年包≤${hc.salary_max_wan}W`);
  if (Array.isArray(hc.location) && hc.location.length) {
    hardKeywords.push(`地点:${hc.location.join("/")}`);
  }
  if (hardKeywords.length > 0) {
    dimensions.push({
      name: "硬性约束",
      weight: 0.35,
      required: true,
      description: "候选人必须满足的条件,任一不符直接淘汰",
      keywords: hardKeywords,
    });
  }

  // 维度 2: 经验背景
  const expKeywords: string[] = [];
  if (exp.min_years) expKeywords.push(`${exp.min_years}+年经验`);
  if (exp.min_management_years) expKeywords.push(`${exp.min_management_years}+年管理`);
  if (exp.min_team_size) expKeywords.push(`带过${exp.min_team_size}+人团队`);
  if (Array.isArray(exp.industries) && exp.industries.length) {
    expKeywords.push(`行业:${exp.industries.join("/")}`);
  }
  if (exp.company_tier) expKeywords.push(`公司:${exp.company_tier}`);
  if (Array.isArray(exp.required_positions) && exp.required_positions.length) {
    expKeywords.push(`岗位:${exp.required_positions.join("/")}`);
  }
  if (Array.isArray(exp.business_focus) && exp.business_focus.length) {
    expKeywords.push(`业务:${exp.business_focus.join("/")}`);
  }
  if (expKeywords.length > 0) {
    dimensions.push({
      name: "经验背景",
      weight: 0.35,
      required: true,
      description: "行业/公司/业务方向/管理经验是否匹配",
      keywords: expKeywords,
    });
  }

  // 维度 3: 软技能 / 特质
  const softKeywords: string[] = [];
  ["thinking", "communication", "execution"].forEach((k) => {
    if (Array.isArray(tr[k])) softKeywords.push(...tr[k]);
  });
  if (softKeywords.length > 0) {
    dimensions.push({
      name: "软技能与特质",
      weight: 0.2,
      required: false,
      description: "逻辑、沟通、执行等软性素质",
      keywords: Array.from(new Set(softKeywords)).slice(0, 6),
    });
  }

  // 维度 4: 关键信号 (key_signals 来自 LLM)
  if (Array.isArray(profileParsed?.key_signals) && profileParsed.key_signals.length) {
    dimensions.push({
      name: "关键信号",
      weight: 0.1,
      required: false,
      description: "加分项 - 简历中能识别的亮点信号",
      keywords: profileParsed.key_signals.slice(0, 5),
    });
  }

  // 权重归一化 (即使 0 也保留)
  const total = dimensions.reduce((s, d) => s + d.weight, 0);
  if (total > 0) {
    dimensions.forEach((d) => (d.weight = Number((d.weight / total).toFixed(2))));
  }

  // ---- mustHave / niceToHave / exclude ----
  const mustHave = pickArray(profileParsed?.key_signals, 8);
  const niceToHave = [
    ...(Array.isArray(tr?.thinking) ? tr.thinking : []),
    ...(Array.isArray(tr?.communication) ? tr.communication : []),
    ...(Array.isArray(tr?.execution) ? tr.execution : []),
  ];
  const exclude = pickArray(profileParsed?.red_flags, 6);

  return {
    dimensions,
    mustHave,
    niceToHave: Array.from(new Set(niceToHave)).slice(0, 8),
    exclude,
    level: profileParsed?.level,
    summary: profileParsed?.summary,
    keySignals: pickArray(profileParsed?.key_signals, 10),
    redFlags: pickArray(profileParsed?.red_flags, 6),
    rawText,
    presetId,
  };
}

// ============== Step 3: 搜索关键词生成 ==============

export const SYSTEM_PROMPT_KEYWORDS = `你是资深猎头搜索专家。请严格按 JSON Schema 输出,不要有 JSON 外的任何文字。`;

async function generateSearchKeywords(
  jdParsed: any,
  profileParsed: any
): Promise<SearchKeywords> {
  const userPrompt = `
根据以下【已解析的 JD】和【人才画像】,生成可在招聘平台使用的搜索关键词组合。

JD (parsed):
${JSON.stringify(jdParsed, null, 2)}

人才画像 (parsed):
${JSON.stringify(profileParsed, null, 2)}

输出 JSON Schema:
{
  "internal": {
    "boolean": "布尔表达式 (PostgreSQL 全文检索语法,例: 'Java AND (架构 OR 平台) AND 10年以上')",
    "tags": ["P7", "Java", "架构", "互联网", "分布式"]
  },
  "external": {
    "title": ["架构师", "高级架构师", "技术专家", "首席架构师"],
    "skills": ["Java", "Go", "分布式", "高并发", "微服务"],
    "industries": ["互联网", "电商"],
    "companies": ["阿里", "字节", "美团", "腾讯", "百度"]
  },
  "platforms": {
    "liepin": "https://www.liepin.com/zhaopin/?key=...",
    "boss": "https://www.zhipin.com/web/geek/job?query=...",
    "linkedin": "https://www.linkedin.com/search/results/people/?keywords=...",
    "job51": "https://search.51job.com/list/...?...&keyword=..."
  }
}

平台 URL 规则:
- liepin: https://www.liepin.com/zhaopin/?key=URL编码(title[0]+' '+skills[0..1])
- boss: https://www.zhipin.com/web/geek/job?query=URL编码(title[0])
- linkedin: https://www.linkedin.com/search/results/people/?keywords=URL编码(title[0]+' '+skills[0])&origin=GLOBAL_SEARCH_HEADER
- job51: https://search.51job.com/list/0,000000,0000,00,9,99,+,2,+,.html?keyword=URL编码(title[0]+skills[0])

关键词设计原则:
- internal.boolean 必须包含 AND/OR/NOT,体现硬性条件 (年限 AND 学历 AND 行业)
- internal.tags 5-8 个,JD 核心维度
- external.title 4-6 个,含主词+近义词+上下位 (例: 架构师/系统架构师/技术专家)
- external.skills 5-8 个,JD 中的硬性技术栈
- external.industries 优先 JD 中明确提到的行业
- external.companies 3-5 个,该岗位最常挖的知名公司 (按 JD 行业推断)`;

  const out = safeJsonParse(
    await llmChatWithRetry(SYSTEM_PROMPT_KEYWORDS, userPrompt)
  );

  // ---- 兜底校验 + 补全 platforms (避免 LLM 漏掉) ----
  const external = out.external || {};
  const title0 = (Array.isArray(external.title) && external.title[0]) || "招聘";
  const skill0 = (Array.isArray(external.skills) && external.skills[0]) || "";
  const kw = enc(`${title0} ${skill0}`.trim());

  const platforms = out.platforms || {};
  const safePlatforms = {
    liepin:
      platforms.liepin ||
      `https://www.liepin.com/zhaopin/?key=${enc(`${title0} ${skill0}`.trim())}`,
    boss: platforms.boss || `https://www.zhipin.com/web/geek/job?query=${enc(title0)}`,
    linkedin:
      platforms.linkedin ||
      `https://www.linkedin.com/search/results/people/?keywords=${kw}&origin=GLOBAL_SEARCH_HEADER`,
    job51: platforms.job51 || `https://search.51job.com/list/0,000000,0000,00,9,99,+,2,+,.html?keyword=${kw}`,
  };

  return {
    internal: {
      boolean: String(out.internal?.boolean || `${title0} AND ${skill0}`).trim(),
      tags: pickArray(out.internal?.tags, 8),
    },
    external: {
      title: pickArray(external.title, 6),
      skills: pickArray(external.skills, 8),
      industries: pickArray(external.industries, 5),
      companies: pickArray(external.companies, 6),
    },
    platforms: safePlatforms,
  };
}

// ============== 主入口 ==============

/**
 * JD 解析 3 合 1: JD 元数据 + 人才画像 + 搜索关键词
 * @throws JdParserError 入参不合法
 * @throws Error LLM 调用失败
 */
export async function parseJdTriple(input: ParseJdInput): Promise<ParseJdOutput> {
  const v = validateInput(input);

  // ---- Step 1: 解析 JD ----
  const jdParsed = await parseJdSafe(v.jdText);

  // ---- Step 2: 解析画像 ----
  let promptProfileUsed: string;
  if (v.profilePresetId) {
    const raw = getPresetRawText(v.profilePresetId);
    if (!raw) {
      throw new JdParserError(
        "preset_not_found",
        `profilePresetId 找不到对应预设: ${v.profilePresetId}`,
        400
      );
    }
    promptProfileUsed = raw;
  } else if (v.profileRaw) {
    promptProfileUsed = v.profileRaw;
  } else {
    // 没传画像,默认从 JD 中推断 (用 JD 当画像描述)
    promptProfileUsed = v.jdText;
  }
  const profileParsed = await extractProfileSafe(promptProfileUsed);
  const profile = mapProfileToSpec(
    profileParsed,
    promptProfileUsed,
    v.profilePresetId
  );

  // ---- 推断项目元数据 (LLM) ----
  const project = await inferProjectMeta(jdParsed, v.jdText, v.clientName);
  // 如果 infer 没把 clientName 保留下来,补上
  if (!project.clientName && v.clientName) project.clientName = v.clientName;

  // ---- Step 3: 生成搜索关键词 ----
  const searchKeywords = await generateSearchKeywords(jdParsed, profileParsed);

  // ---- v2.0 升级: 7 大维度岗位画像 (Domi 技能升级) ----
  // 注意: profileJob 内部已 try-catch 兜底, 失败返空 JobProfile, 不会抛错打断主流程
  // 性能: 累计 4 次 LLM 调用 (JD解析 + 画像抽取 + 项目元数据 + 搜索关键词 + 岗位画像)
  // 实际 ~5-10s, maxDuration=180s 仍够用
  const jobProfile = await profileJob(v.jdText);

  return {
    project,
    profile,
    searchKeywords,
    jobProfile,
    debug: process.env.NODE_ENV === "development"
      ? { jdParsed, profileParsed, promptProfileUsed }
      : undefined,
  };
}
