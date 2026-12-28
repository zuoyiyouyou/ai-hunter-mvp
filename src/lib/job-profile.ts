// AI Hunter · 工具升级: 岗位画像分析 (D1 #1 v2.0 升级)
// 升级自 Domi 22 个技能里的"岗位画像分析" - 输入 JD → 输出 7 大维度画像
// 7 大维度: 核心技能 / 加分项 / 减分项 / 经验要求 / 软技能 / 薪酬区间 / 行业趋势
//
// 跟 D1 #1 jd-parser.ts 的关系:
//   - 独立模块, 可单独调用 (POST /api/jd/profile)
//   - 也被 D1 #1 parseJdTriple 在末尾整合 (返回结果里追加 `profile` 字段)
//
// 设计原则:
//   - 复用 llm.ts 的 llmChat (2 key failover)
//   - 复用 safeJsonParse (M3 reasoning 模型 JSON 兜底)
//   - 温度 0.2 (稳定输出, 不需要创造性)
//   - 解析失败返空 profile (兜底,不抛错)

import { llmChat, safeJsonParse, type LLMOptions } from "@/lib/llm";

// ============== 类型定义 (7 大维度) ==============

export type Level = "P5" | "P6" | "P7" | "P8" | "P9" | "未知";
export type SalaryConfidence = "low" | "medium" | "high";

export interface ExperienceRequirement {
  /** 年限范围 (年) - LLM 给的范围, 兜底 {0,0} */
  years: { min: number; max: number };
  /** 职级 (P5-P9), 兜底 'P5' */
  level: Level;
  /** 行业偏好, 兜底 [] */
  industry: string[];
}

export interface SalaryRange {
  /** 薪酬下限 (万/月) */
  min: number;
  /** 薪酬上限 (万/月) */
  max: number;
  /** 置信度, 兜底 'low' */
  confidence: SalaryConfidence;
}

export interface JobProfile {
  /** 核心技能 5-8 个 (按重要性排序) */
  coreSkills: string[];
  /** 加分项 3-5 个 (候选人如果有, 会加分) */
  bonusPoints: string[];
  /** 减分项 3-5 个 (候选人如果有, 会减分 — 红线/不喜欢的) */
  minusPoints: string[];
  /** 经验要求: 年限/职级/行业 */
  experienceRequirement: ExperienceRequirement;
  /** 软技能 3-5 个 */
  softSkills: string[];
  /** 薪酬区间 (估算, 万/月) + 置信度 */
  salaryRange: SalaryRange;
  /** 行业趋势 1-2 句 */
  industryTrend: string[];
  /** 适合的候选人画像关键词 (可选) */
  matchedCandidates?: string[];
}

// ============== 兜底空 profile (LLM 失败时返回) ==============

export function emptyJobProfile(): JobProfile {
  return {
    coreSkills: [],
    bonusPoints: [],
    minusPoints: [],
    experienceRequirement: {
      years: { min: 0, max: 0 },
      level: "P5",
      industry: [],
    },
    softSkills: [],
    salaryRange: {
      min: 0,
      max: 0,
      confidence: "low",
    },
    industryTrend: [],
  };
}

// ============== System Prompt ==============

export const SYSTEM_PROMPT_JOB_PROFILE = `你是招聘行业资深分析师。解析 JD 提取结构化画像。请严格按 JSON Schema 输出,不要 Markdown 代码块,不要任何解释文字。`;

// ============== User Prompt 模板 ==============

const PROFILE_USER_PROMPT = (jd: string) => `
你是招聘行业资深分析师。解析这个 JD,提取 7 大维度结构化画像。

【岗位 JD】
${jd}

【输出 JSON Schema - 严格遵守】
{
  "coreSkills": ["技能1", "技能2", "技能3", "技能4", "技能5", "技能6"],
  "bonusPoints": ["加分项1", "加分项2", "加分项3"],
  "minusPoints": ["减分项1", "减分项2", "减分项3"],
  "experienceRequirement": {
    "years": { "min": 5, "max": 10 },
    "level": "P7",
    "industry": ["互联网", "电商"]
  },
  "softSkills": ["软技能1", "软技能2", "软技能3"],
  "salaryRange": {
    "min": 35,
    "max": 50,
    "confidence": "medium"
  },
  "industryTrend": ["行业趋势1-2 句"],
  "matchedCandidates": ["适合候选人的画像关键词", "..."]
}

【提取要求】
- coreSkills: 5-8 个核心技能,按重要性排序,具体不泛泛 (例: "Spring Boot 微服务" 而不是 "后端开发")
- bonusPoints: 3-5 个加分项 (有大厂背景 / 有架构经验 / 有开源贡献 等)
- minusPoints: 3-5 个减分项 (频繁跳槽 / 非科班 / 单一线背景 等红线)
- experienceRequirement.years: {min, max} 单位是年, 如 "5+ 年" → min=5, max=10
- experienceRequirement.level: P5 (初级) / P6 (高级) / P7 (资深) / P8 (专家) / P9 (资深专家), JD 没说填 "未知"
- experienceRequirement.industry: 1-3 个行业偏好, JD 没说填 []
- softSkills: 3-5 个软技能 (沟通 / 团队协作 / 学习能力 / 抗压 等)
- salaryRange: 估算薪酬区间 (万/月) — "30-50K" → {min:3, max:5}; "年包 50W" → {min:4, max:4.2}
- salaryRange.confidence: high (JD 明确写薪酬) / medium (可推断) / low (无任何线索)
- industryTrend: 1-2 句行业趋势 (例: ["AI 大模型驱动后端架构向 RAG 演进", "云原生是标配"])
- matchedCandidates: 2-4 个候选人画像关键词 (例: ["资深后端架构师", "互联网大厂背景"])`;

// ============== 健壮 LLM 包装 (带 retry) ==============

/**
 * 调 LLM 一次,失败时 retry 1 次
 * 同 jd-parser.ts 的 llmChatWithRetry 策略, 保持一致
 */
async function llmChatWithRetry(systemPrompt: string, userPrompt: string, opts: LLMOptions = {}): Promise<string> {
  const MAX_ATTEMPTS = 2;
  let lastError: any;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const prompt = attempt === 1
      ? userPrompt
      : userPrompt + `\n\n【重要】请严格只输出 JSON, 不要用 \`\`\` 包裹, 不要任何解释文字, 不要省略字段。`;
    try {
      const raw = await llmChat(systemPrompt, prompt, {
        jsonMode: true,
        maxTokens: 4000 + attempt * 2000,
        ...opts,
      });
      // 预检解析 - 失败下一轮 retry
      safeJsonParse(raw);
      return raw;
    } catch (e: any) {
      lastError = e;
      console.warn(`[job-profile] attempt ${attempt} 失败: ${e?.message?.slice(0, 100)}`);
      if (attempt === MAX_ATTEMPTS) throw e;
    }
  }
  throw lastError;
}

// ============== 数据清洗 ==============

/** 安全取数组前 N 个,去空去重 */
function pickArray(arr: any, n: number): string[] {
  if (!Array.isArray(arr)) return [];
  return Array.from(
    new Set(
      arr
        .map((x) => (typeof x === "string" ? x.trim() : ""))
        .filter((s) => s.length > 0)
    )
  ).slice(0, n);
}

/** 安全转 number */
function toNum(v: any, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** 强制 enum 校验 */
function pickEnum<T extends string>(v: any, allowed: readonly T[], fallback: T): T {
  return allowed.includes(v as T) ? (v as T) : fallback;
}

/** 清洗 + 校验 LLM 输出的 profile */
function sanitizeProfile(raw: any): JobProfile {
  const exp = raw?.experienceRequirement || {};
  const sal = raw?.salaryRange || {};
  const years = exp.years || {};

  return {
    coreSkills: pickArray(raw?.coreSkills, 8),
    bonusPoints: pickArray(raw?.bonusPoints, 5),
    minusPoints: pickArray(raw?.minusPoints, 5),
    experienceRequirement: {
      years: {
        min: Math.max(0, toNum(years.min, 0)),
        max: Math.max(0, toNum(years.max, 0)),
      },
      level: pickEnum<Level>(exp.level, ["P5", "P6", "P7", "P8", "P9", "未知"] as const, "未知"),
      industry: pickArray(exp.industry, 5),
    },
    softSkills: pickArray(raw?.softSkills, 5),
    salaryRange: {
      min: Math.max(0, toNum(sal.min, 0)),
      max: Math.max(0, toNum(sal.max, 0)),
      confidence: pickEnum<SalaryConfidence>(sal.confidence, ["low", "medium", "high"] as const, "low"),
    },
    industryTrend: pickArray(raw?.industryTrend, 3),
    matchedCandidates: pickArray(raw?.matchedCandidates, 6),
  };
}

// ============== 主入口 ==============

/**
 * 解析 JD → 7 大维度岗位画像
 * @throws Error LLM 调用失败且重试后仍失败 (走安全网时不会抛)
 */
export async function profileJob(jd: string): Promise<JobProfile> {
  if (!jd || typeof jd !== "string") {
    console.warn("[job-profile] jd 为空, 返空 profile");
    return emptyJobProfile();
  }

  // 长度保护 (虽然 API 层做了 20000 限制, 这里兜底)
  const safeJd = jd.length > 18000 ? jd.slice(0, 18000) : jd;

  try {
    const raw = await llmChatWithRetry(
      SYSTEM_PROMPT_JOB_PROFILE,
      PROFILE_USER_PROMPT(safeJd),
      { temperature: 0.2, jsonMode: true, maxTokens: 4000 }
    );
    const parsed = safeJsonParse<any>(raw);
    return sanitizeProfile(parsed);
  } catch (e: any) {
    // 兜底: 解析失败返空 profile (不抛错, 让上层继续)
    console.error(`[job-profile] LLM 调用失败, 返空 profile: ${e?.message?.slice(0, 200)}`);
    return emptyJobProfile();
  }
}
