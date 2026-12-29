// AI Hunter · P1-2 AI 推荐报告 (M3 阶段三, 2026-08-03)
// v0.8.50 P1-2 v1.1: 加 3 维度 (A 画像匹配度 + B 面试进度 + B Offer 概率)
//
// 用途: 借鉴 ATS 标准推荐报告模板, 用 LLM 一次性生成 7 段结构化报告
// 7 段结构 (参考 推荐报告模板 + 维护者内部需求):
//   1. basicInfo       基本信息 (姓名/性别/年龄/学历/工作年限/专业/学校/所在地)
//   2. selfEvaluation  自我评价 (5-7 条)
//   3. education       教育背景 (时间倒序, 每段: 时间 + 学校 + 专业 + 学位)
//   4. salary          薪资状况 (目前/期望)
//   5. workExperience  工作经历 (时间倒序, 每段: 时间 + 公司 + 职位 + 汇报 + 下属 + 职责 + 业绩 + 离职原因)
//   6. projects        主要项目 (时间 + 名称 + 角色 + 描述)
//   7. aiRecommendation AI 推荐评估 (优势/顾虑/总分/匹配度/推荐结论/置信度/关键点)
//
// v1.1 新增 3 维度 (A 画像匹配度 + B 面试进度 + B Offer 概率, 跟 LLM 算的 matchScore 区分):
//   - A profileMatch     0-100 画像匹配度, 来自 Assessment 表 5 维评分 (skill/experience/tech/education/potential 平均)
//                          跟 LLM 算的 matchScore (基于简历文字) 区分, 客观数据 + 主观 LLM 两套
//   - B interviewStage   实时 ProjectCandidate.stage (报告生成时快照, sourced/screened/interviewed/offered/hired/onJob/rejected/closed)
//   - B offerProbability 0-1 Offer 概率, LLM 1 次额外调用预测 (基于 stage + 画像 + 候选人意向 + 项目历史成交率)
//
// 实战铁律 (维护者 8/3 + 8/17 拍板):
//   - LLM 主调用, JSON mode, 强 schema 校验
//   - 温度 0.3 (结构化内容需要稳定性, 但允许一些表达变化)
//   - 失败不抛, 返 ok: false + error (caller 处理)
//   - 单次 LLM 调用 ≤ 60s (M3 reasoning 慢, 兜底 90s)
//   - sections 字段 ≤ 50KB (prisma String 类型安全)
//   - v1.1 SQL migration: scripts/migrate-fcg-v11.sql (prisma 4.16.2 db push 假 sync bug, 手动跑)

import { MINIMAX_MODEL } from "@/lib/llm-model";
import { buildFcgProjectContext } from "@/lib/job-brief";
import { prisma } from "./prisma";
import { llmChat, getUsageSnapshot } from "./llm";
import { withLlmCache } from "./llm-cache";

// ============== LLM 结果缓存 (2026-12-10) ==============
//
// 注意: 改 SYSTEM_PROMPT / buildUserPrompt / 换模型时**必须 bump 这个版本号**,
//   否则会命中旧缓存, 出现"改了没生效"的错觉。
// v2 (v0.8.50.5): SYSTEM_PROMPT 评分口径改为「有关联项目时按岗位匹配」并自动带入职位分析
// v3 (2026-12-18): 缓存值从「LLM 原始文本」改为「已解析 + 通过 validateSections 的 sections 对象」,
//   同时作废旧缓存 (生产里已有 2 条截断 / 多写 } 的坏条目被当成成功结果缓存了 24h)。
//   之后再改 SYSTEM_PROMPT 仍必须 bump。
export const GLLOE_REPORT_CACHE_VERSION = "v3";

/** AI 报告缓存 24 小时 (「重新生成」走 noCache, 所以不担心挡住显式重跑) */
export const GLLOE_REPORT_CACHE_TTL_MS = Number(
  process.env.GLLOE_REPORT_CACHE_TTL_MS || 24 * 60 * 60 * 1000,
);

// ============== 类型定义 ==============

/** 7 段报告结构 */
export interface FcgSections {
  basicInfo: {
    name: string;
    gender?: string;
    age?: number;
    education?: string;
    workYears?: number;
    major?: string;
    school?: string;
    location?: string;
  };
  selfEvaluation: string;
  education: Array<{
    period: string;        // "2012-2016"
    school: string;
    major: string;
    degree: string;        // "本科" | "硕士" | "博士" | "MBA"
  }>;
  salary: {
    current?: string;      // "税前 30K/月 * 15月 + 股权 (20W/年) + 项目奖金 (10W/年)"
    expected?: string;     // "税前 40K/月, 总包 60W/年 (或面议)"
  };
  workExperience: Array<{
    period: string;        // "2019-至今"
    company: string;
    position: string;
    reportTo?: string;
    subordinates?: string;
    responsibilities: string[];  // 5-7 条
    achievements: string[];       // 3-5 条
    reason?: string;       // 离职原因
  }>;
  projects: Array<{
    name: string;
    period: string;
    role: string;
    description: string;
  }>;
  aiRecommendation: {
    strengths: string[];     // 3-5 条
    concerns: string[];      // 2-4 条
    overallScore: number;     // 0-100
    matchScore?: number;      // 0-100, 有项目时算
    recommendation: "strong_recommend" | "recommend" | "cautious" | "not_recommend";
    confidence: number;       // 0-1
    keyPoints: string[];      // 3-5 条关键观察
  };
}

export const VALID_RECOMMENDATIONS = ["strong_recommend", "recommend", "cautious", "not_recommend"] as const;
export type FcgRecommendation = (typeof VALID_RECOMMENDATIONS)[number];

export const RECOMMENDATION_LABELS: Record<FcgRecommendation, string> = {
  strong_recommend: "强烈推荐",
  recommend: "推荐",
  cautious: "谨慎考虑",
  not_recommend: "不推荐",
};

// 2026-12-29: 报告来源 —— AI 生成 / 手动上传做好的推荐报告附件
export const REPORT_SOURCE_AI = "ai";
export const REPORT_SOURCE_MANUAL = "manual";
export type ReportSource = typeof REPORT_SOURCE_AI | typeof REPORT_SOURCE_MANUAL;

export const REPORT_SOURCE_LABELS: Record<string, string> = {
  ai: "AI 生成",
  manual: "手动上传",
};

/** 手动上传的报告在 recommendation 列的占位值 (不参与 AI 推荐结论展示/统计) */
export const MANUAL_RECOMMENDATION = "manual";

export interface FcgGenerateInput {
  candidateId: string;
  projectId?: string;
  clientName: string;       // "字节跳动" / "通用客户"
  jobTitle: string;         // "高级后端工程师"
  rawResumeText: string;    // 候选人原始简历 (必填, ≤ 10000 字符)
  workspaceId: string;
  createdById: string;
  projectContext?: string;   // 项目 JD/描述 (可选, 提升匹配度评估)
  /**
   * 跳过 LLM 结果缓存 (2026-12-10)。
   *
   * 显式「重新生成」时传 true —— 命中缓存会让「重新生成」变成空操作。
   */
  noCache?: boolean;
}

export interface FcgGenerateResult {
  ok: boolean;
  reportId?: string;
  sections?: FcgSections;
  overallScore?: number;
  matchScore?: number | null;
  recommendation?: FcgRecommendation;
  confidence?: number;
  strengths?: string[];
  concerns?: string[];
  model?: string;
  durationMs?: number;
  promptTokens?: number;
  completionTokens?: number;
  /** v0.8.50 v1.1: 3 新增维度 */
  profileMatch?: number | null;     // A 画像匹配度 0-100
  interviewStage?: string | null;    // B 实时阶段
  offerProbability?: number | null;  // B Offer 概率 0-1
  // 2026-09-11 交接优化: 补录字段 (432/459 行实际返回, 类型定义漏了导致 route/lib 2 处编译错)
  offerProbabilityModel?: string | null;  // B 预测所用模型
  offerProbabilityReason?: string | null; // B 预测理由 1-2 句 (内部赋值可为 null)
  /** 当 schema_invalid 时, 携带 LLM 原始 JSON (≤500 字符) 便于排查 */
  rawJson?: string;
  error?: string;
  message?: string;
}

/** v0.8.50 v1.1 新增: 9 个 stage 标签 (跟 ProjectCandidate stage + Communication type 一致) */
export const INTERVIEW_STAGE_LABELS: Record<string, string> = {
  sourced: "已寻访",
  screened: "已沟通",
  interview: "面试中",   // 2026-11-25: ProjectCandidate.stage 实际值域是 interview
  interviewed: "面试中", // 兼容历史报告快照
  offered: "Offer 阶段",
  hired: "已入职",
  onJob: "在职",
  rejected: "已淘汰",
  closed: "已关闭",
  paused: "已暂停",
  email_draft: "AI 草稿 (草稿阶段)",
  ai_summary: "AI 总结",
};

// ============== 常量 ==============

const MAX_INPUT_CHARS = 10_000;
const MAX_SECTIONS_SIZE = 50_000;  // prisma String 字段安全上限

// 2026-12-18 生产实测 (LLMUsage + 页面报错):
//   - 09:02 调用 completionTokens=6000 正好撞上 maxTokens=6000 上限 → 输出截断在 workExperience, JSON 非法
//   - 09:05 调用 completionTokens=5961 (勉强写完, 但 selfEvaluation 后多写了一个顶层 "}")
//   - 09:04 另一次调用 90s 超时 (默认 timeout)
// 预算决策: 12000 给 reasoning + JSON 留余量 (~2x 实测), 解析/校验失败再用 16000 重试一次。
// 总耗时受 route maxDuration=180s 约束: LLM 总预算 170s, 留 10s 给落库与响应。
export const FCG_REPORT_MAX_TOKENS = 12_000;
export const FCG_REPORT_RETRY_MAX_TOKENS = 16_000;
// 首次 120s (比实测超时的默认 90s 多 30s 余量); 重试上限 150s (实际取剩余总预算)
export const FCG_REPORT_TIMEOUT_MS = 120_000;
export const FCG_REPORT_RETRY_TIMEOUT_MS = 150_000;
export const FCG_REPORT_TOTAL_BUDGET_MS = 170_000;
// 重试前剩余预算不足 30s 就不再重试 (再调一次也几乎必然超 maxDuration)
export const FCG_REPORT_MIN_RETRY_MS = 30_000;

const SYSTEM_PROMPT = `你是中国头部猎头公司的资深顾问,负责按 ATS 标准推荐报告模板生成专业候选人推荐报告。

你的输出会被猎头直接转发给客户企业,必须专业、客观、有数据支撑、避免空话套话。

报告 7 段结构 (严格按此结构, JSON 输出):
1. basicInfo - 基本信息
   - name: 姓名 (必填)
   - gender: 性别 (推断或留空)
   - age: 年龄 (从工作年限+教育推断, 整数)
   - education: 最高学历 (如 "硕士" / "本科")
   - workYears: 工作年限 (整数, 从第一份工作算起)
   - major: 最高学历专业
   - school: 最高学历毕业院校
   - location: 目前所在地

2. selfEvaluation - 自我评价 (string, 5-7 条简短中文, 用换行或 • 分隔)
   - 提炼候选人的核心能力、经验亮点、软性素质
   - 不重复简历里已有的事实, 而是总结提炼
   - 避免"工作认真负责"等空话

3. education - 教育背景 (Array, 时间倒序)
   - period: "2016-2019"
   - school: 学校全称
   - major: 专业
   - degree: "本科" | "硕士" | "博士" | "MBA" | "大专"

4. salary - 薪资状况
   - current: 目前薪资 (含薪资结构, 如 "税前 30K/月 * 15月 + 股权 20W/年")
   - expected: 期望薪资 (含结构, 如 "税前 40K/月, 总包 60W/年")
   - 若简历未提供, 留空字符串

5. workExperience - 工作经历 (Array, 时间倒序, 每段)
   - period: "2019-至今" 或 "2019-2024"
   - company: 公司名
   - position: 职位
   - reportTo: 汇报对象 (如 "技术总监" / 留空)
   - subordinates: 下属人数 (如 "5人" / 留空)
   - responsibilities: Array<string>, 5-7 条主要工作内容, 体现关键技术
   - achievements: Array<string>, 3-5 条核心工作业绩 (可量化: 转化率/营收/用户量)
   - reason: 离职原因 (留空如果未提及)

6. projects - 主要项目 (Array, 0-3 个)
   - name: 项目名
   - period: 时间
   - role: 角色 (如 "技术负责人" / "后端主程")
   - description: 项目描述 (1-2 句)

7. aiRecommendation - AI 推荐评估 (最关键)
   - strengths: 优势 (Array<string>, 3-5 条)
   - concerns: 顾虑 (Array<string>, 2-4 条)
   - overallScore: 综合评分 0-100。有【项目/岗位背景】(职位分析/JD/项目上下文) 时按「本岗位匹配度」评估: 先看硬性条件是否满足, 再看职责覆盖/必备能力, 再看任职资格与经验, 最后看加分项; 完全没有岗位信息时才按简历整体质量 (教育/经验/技能/项目) 评估
   - matchScore: 与岗位匹配度 0-100。有关联项目/岗位背景时, 综合硬性条件满足情况/职责覆盖/行业与背景匹配给出, 口径与 overallScore 一致; 无项目上下文时给 0
   - recommendation: "strong_recommend" | "recommend" | "cautious" | "not_recommend"
   - confidence: 0-1 (对评估的自信程度, 简历信息越完整 confidence 越高)
   - keyPoints: 3-5 条关键观察 (给客户 30 秒看完能抓住的要点)

有岗位背景时: strengths / concerns / keyPoints 必须逐条对照岗位的硬性条件、职责与任职资格并给出简历证据; 不满足的硬性条件必须写进 concerns; 不要把简历写得好但不符合岗位硬性条件的人评成高分。
严格按 JSON 格式输出, 字段名英文, 内容中文. 不要 markdown 代码块, 不要任何说明文字.`;

function buildUserPrompt(input: FcgGenerateInput): string {
  const parts: string[] = [];

  parts.push(`## 推荐目标`);
  parts.push(`客户: ${input.clientName}`);
  parts.push(`推荐岗位: ${input.jobTitle}`);
  if (input.projectContext) {
    parts.push(``);
    parts.push(`## 项目/岗位背景 (用于评估匹配度, 必须逐条对照)`);
    parts.push(input.projectContext.slice(0, 6000));
  }
  parts.push(``);
  parts.push(`## 候选人简历`);
  parts.push(input.rawResumeText);
  parts.push(``);
  parts.push(`## 输出要求`);
  parts.push(`按 7 段模板输出 JSON. 严格中文表达, 避免空话套话. 工作职责和业绩要具体可量化.`);
  parts.push(``);
  parts.push(`输出 JSON:`);

  return parts.join("\n");
}

// ============== 校验 sections ==============

function validateSections(raw: any): { ok: boolean; sections?: FcgSections; error?: string } {
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "sections 不是合法对象" };
  }
  // 7 段必须全在
  const required = ["basicInfo", "selfEvaluation", "education", "salary", "workExperience", "projects", "aiRecommendation"];
  for (const k of required) {
    if (!(k in raw)) {
      return { ok: false, error: `缺少 ${k} 段` };
    }
  }
  // basicInfo.name 必填
  if (!raw.basicInfo?.name) {
    return { ok: false, error: "basicInfo.name 必填" };
  }
  // aiRecommendation.recommendation 必填且合法
  const rec = raw.aiRecommendation?.recommendation;
  if (!rec || !VALID_RECOMMENDATIONS.includes(rec)) {
    return { ok: false, error: `recommendation 必须是 ${VALID_RECOMMENDATIONS.join("|")} 之一` };
  }
  // overallScore 0-100
  const os = Number(raw.aiRecommendation?.overallScore);
  if (isNaN(os) || os < 0 || os > 100) {
    return { ok: false, error: "overallScore 必须是 0-100" };
  }
  return { ok: true, sections: raw as FcgSections };
}

// ============== 解析 LLM 输出 + 校验缓存值 ==============

export type FcgParseJsonResult =
  | { ok: true; value: any }
  | { ok: false; message: string };

/**
 * 解析 LLM 返回的报告 JSON (防御性):
 *   1) 先直接 JSON.parse (llmChat 已清理 markdown / <think> 块);
 *   2) 仅在直接解析失败时兜底: 截取第一个 "{" 到最后一个 "}" 去掉首尾多余说明文字再试。
 * 不做任何「截断 JSON 自动补全」—— 凭空补结构会产出错误报告。
 * 多写一个顶层 "}" 之类结构性错误这里救不回来, 由上层以更大预算重试一次兜底。
 */
export function parseFcgReportJson(raw: string): FcgParseJsonResult {
  const text = (raw || "").trim();
  if (!text) return { ok: false, message: "LLM 输出不是合法 JSON: (空输出)" };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start !== -1 && end > start) {
      const sliced = text.slice(start, end + 1);
      if (sliced !== text) {
        try {
          return { ok: true, value: JSON.parse(sliced) };
        } catch {
          /* 落到统一失败信息 */
        }
      }
    }
    return { ok: false, message: `LLM 输出不是合法 JSON: ${text.slice(0, 200)}` };
  }
}

/** 缓存值是「通过 schema 校验的 sections 对象」才允许直接返回 (防止历史坏缓存污染) */
export function isValidCachedSections(value: unknown): value is FcgSections {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return validateSections(value as any).ok;
}

function buildFcgOutputError(
  code: "json_parse_failed" | "schema_invalid",
  message: string,
  rawJson?: string,
): Error {
  return Object.assign(new Error(message), { code, rawJson });
}

// ============== 主函数: 生成报告 ==============

export async function generateFcgReport(input: FcgGenerateInput): Promise<FcgGenerateResult> {
  const t0 = Date.now();

  // 1. 入参校验
  if (!input.candidateId || !input.workspaceId || !input.createdById) {
    return { ok: false, error: "missing_fields", message: "candidateId/workspaceId/createdById 必填" };
  }
  if (!input.rawResumeText || input.rawResumeText.trim().length === 0) {
    return { ok: false, error: "empty_resume", message: "简历文本不能为空" };
  }
  if (input.rawResumeText.length > MAX_INPUT_CHARS) {
    return { ok: false, error: "resume_too_long", message: `简历超过 ${MAX_INPUT_CHARS} 字符` };
  }
  if (!input.clientName?.trim() || !input.jobTitle?.trim()) {
    return { ok: false, error: "missing_client_or_job", message: "clientName 和 jobTitle 必填" };
  }

  // 2. 校验候选人存在
  const candidate = await prisma.candidate.findUnique({
    where: { id: input.candidateId },
    select: { id: true, name: true, workspaceId: true },
  }).catch(() => null);
  if (!candidate) {
    return { ok: false, error: "candidate_not_found", message: `候选人 ${input.candidateId} 不存在` };
  }

  // 3. 校验项目 (可选) + v0.8.50.5: 自动带入该项目的 SOP 职位分析 / JD / 画像作为岗位背景
  //    原来只 select id/title 做存在校验, 推荐报告的匹配分完全凭简历写, 跟岗位无关。
  let project: any = null;
  let autoProjectContext = "";
  if (input.projectId) {
    project = await (prisma as any).project.findUnique({
      where: { id: input.projectId },
      select: {
        id: true,
        title: true,
        workspaceId: true,
        jdText: true,
        jdParsed: true,
        profile: true,
        profileRaw: true,
        jobBrief: true,
        city: true,
        industry: true,
        salaryMin: true,
        salaryMax: true,
        highlight: true,
        client: { select: { name: true } },
      },
    }).catch(() => null);
    if (!project) {
      return { ok: false, error: "project_not_found", message: `项目 ${input.projectId} 不存在` };
    }
    autoProjectContext = buildFcgProjectContext({
      title: project.title,
      clientName: project.client?.name || input.clientName,
      jdText: project.jdText,
      jobBrief: project.jobBrief,
      profile: project.profile,
      profileRaw: project.profileRaw,
      city: project.city,
      industry: project.industry,
      salaryMin: project.salaryMin,
      salaryMax: project.salaryMax,
      highlight: project.highlight,
    });
  }
  // 自动岗位背景 + 顾问手填的补充说明合并 (手填部分作为补充)
  const combinedContext =
    [autoProjectContext, (input.projectContext || "").trim()].filter(Boolean).join("\n\n").trim() || undefined;
  const promptInput: FcgGenerateInput = { ...input, projectContext: combinedContext };

  // 4. 调 LLM (带结果缓存 —— 同样的输入不必再烧一次完整调用)
  //
  // 2026-12-10: 实测这份报告的 LLM 调用要 ~29.8s (completion ~4500 token),
  //   而"同一个候选人 × 同一个项目"被反复生成是真实场景 (换句话说、发给不同人)。
  //   命中缓存后 ~10ms, 且省的是真金白银的 token (额度池撞过 3 次 429)。
  //   缓存 key 只取真正决定 prompt 内容的四个字段 (见 buildUserPrompt)。
  //
  // 2026-12-18 缓存污染修复: JSON 解析 + validateSections 都放进 produce 内,
  //   失败直接 throw ⇒ withLlmCache 不落盘 (它文档写明只缓存成功结果, throw 时会清 inflight)。
  //   缓存里只存通过校验的 sections 对象; 读缓存后仍再校验一次, 历史坏条目一律忽略并重调 LLM。
  //   首次解析/校验失败时以更大预算 (16000) + noCache 重试 1 次, 总耗时受 170s 预算约束。
  const t1 = Date.now();
  const cacheKeyParts = [
    input.clientName,
    input.jobTitle,
    combinedContext ?? null,
    input.rawResumeText,
  ];

  let sections: FcgSections | null = null;
  let lastOutputError: {
    error: "json_parse_failed" | "schema_invalid";
    message: string;
    rawJson?: string;
  } | null = null;

  // 最多 2 次: 首次 (12000 tokens / 120s) + 解析或校验失败时重试 1 次 (16000 tokens / 剩余预算)
  for (let attempt = 1; attempt <= 2; attempt++) {
    const isRetry = attempt === 2;
    if (isRetry && FCG_REPORT_TOTAL_BUDGET_MS - (Date.now() - t0) < FCG_REPORT_MIN_RETRY_MS) {
      break;
    }
    const remainingBudget = Math.max(1_000, FCG_REPORT_TOTAL_BUDGET_MS - (Date.now() - t0));
    const maxTokens = isRetry ? FCG_REPORT_RETRY_MAX_TOKENS : FCG_REPORT_MAX_TOKENS;
    const timeout = Math.min(
      isRetry ? FCG_REPORT_RETRY_TIMEOUT_MS : FCG_REPORT_TIMEOUT_MS,
      remainingBudget,
    );

    try {
      const cached = await withLlmCache<unknown>({
        namespace: "fcg-report",
        version: GLLOE_REPORT_CACHE_VERSION,
        // 模型名进 key —— 接第二个供给源后, 不同模型的结果不能互相命中
        model: MINIMAX_MODEL,
        keyParts: cacheKeyParts,
        ttlMs: GLLOE_REPORT_CACHE_TTL_MS,
        // 重试时跳过读缓存 (避免再次命中刚失败的条目), 成功后照常覆盖写回
        noCache: isRetry ? true : input.noCache === true,
        produce: async () => {
          const raw = await llmChat(
            SYSTEM_PROMPT,
            buildUserPrompt(promptInput),
            {
              jsonMode: true,
              temperature: 0.3,
              maxTokens,
              timeout,
            },
          );
          const parsedReport = parseFcgReportJson(raw);
          if (!parsedReport.ok) {
            // throw ⇒ withLlmCache 不写缓存 (只缓存成功结果)
            throw buildFcgOutputError("json_parse_failed", parsedReport.message, (raw || "").slice(0, 500));
          }
          const validated = validateSections(parsedReport.value);
          if (!validated.ok) {
            throw buildFcgOutputError("schema_invalid", validated.error || "sections 校验失败", (raw || "").slice(0, 500));
          }
          return validated.sections!;
        },
      });

      // 缓存里的历史坏条目 / 旧格式 (原始文本) 一律不信任: 忽略并重调 LLM (下一轮 noCache)
      if (!isValidCachedSections(cached.value)) {
        console.warn("[fcg-recommend] 缓存条目校验失败, 忽略该缓存并重新调用 LLM");
        lastOutputError = {
          error: "schema_invalid",
          message: "缓存报告结构校验失败",
        };
        continue;
      }

      sections = cached.value;
      lastOutputError = null;
      if (cached.cached) {
        console.log(`[fcg-recommend] 缓存命中, 耗时 ${cached.elapsedMs}ms (省一次 LLM 调用)`);
      }
      break;
    } catch (e: any) {
      const code = e?.code;
      if (code === "json_parse_failed" || code === "schema_invalid") {
        lastOutputError = {
          error: code,
          message: e?.message || String(e),
          rawJson: e?.rawJson,
        };
        // 首次解析/校验失败 → 以更大预算 (16000) + noCache 重试一次
        if (!isRetry) continue;
        break;
      }
      // 429 (Token Plan 额度窗口用尽) 单独识别 —— 它是"等一会就好"的问题,
      //   给一个明确文案比笼统的 llm_failed 有用得多 (实测该 key 会在 5 小时窗口内恢复)。
      // 超时/网络错误不重试 (剩余预算内再调一次大概率仍然超时), 直接按原口径返回。
      const msg = e?.message || String(e);
      const isQuota = /429|用量上限|2056|rate.?limit/i.test(msg);
      return {
        ok: false,
        error: isQuota ? "llm_quota_exhausted" : "llm_failed",
        message: isQuota
          ? "AI 服务额度窗口已用尽 (Token Plan 5 小时滚动窗口), 通常几分钟后自动恢复, 请稍后重试"
          : msg,
        durationMs: Date.now() - t0,
      };
    }
  }

  if (!sections) {
    if (lastOutputError) {
      return {
        ok: false,
        error: lastOutputError.error,
        message: lastOutputError.message,
        ...(lastOutputError.error === "schema_invalid" && lastOutputError.rawJson
          ? { rawJson: lastOutputError.rawJson }
          : {}),
        durationMs: Date.now() - t0,
      };
    }
    return { ok: false, error: "llm_failed", message: "LLM 调用未能产出有效报告", durationMs: Date.now() - t0 };
  }

  // 5. 序列化 sections (JSON 解析 + schema 校验已在 produce 内完成)
  const sectionsJson = JSON.stringify(sections);
  if (sectionsJson.length > MAX_SECTIONS_SIZE) {
    return { ok: false, error: "sections_too_large", message: `sections 超过 ${MAX_SECTIONS_SIZE} 字符 (实际 ${sectionsJson.length})` };
  }

  // 6. 提取评估维度
  const overallScore = Math.round(sections.aiRecommendation.overallScore);
  const matchScore = input.projectId ? Math.round(sections.aiRecommendation.matchScore ?? 0) : null;
  const recommendation = sections.aiRecommendation.recommendation;
  const confidence = sections.aiRecommendation.confidence;
  const strengths = sections.aiRecommendation.strengths;
  const concerns = sections.aiRecommendation.concerns;

  // 8. v0.8.50 v1.1: 并行算 3 新维度 (A 画像匹配度 + B 面试进度 + B Offer 概率)
  //    失败不抛, 各自 fallback 到 null / 兜底概率
  let profileMatch: number | null = null;
  let interviewStage: string | null = null;
  let offerProbability: number | null = null;
  let offerProbabilityModel: string | null = null;
  let offerProbabilityReason: string | null = null;
  try {
    [profileMatch, interviewStage] = await Promise.all([
      fetchAssessmentProfileMatch(input.candidateId, input.projectId),
      fetchInterviewStage(input.candidateId, input.projectId),
    ]);
  } catch (e: any) {
    console.error("[fcg-recommend v1.1] fetch profileMatch/interviewStage 失败:", e?.message || e);
  }

  // Offer 概率: 拉 candidate + project + assessment 上下文
  if (input.projectId) {
    try {
      const [candMeta, projMeta, latestAsm] = await Promise.all([
        prisma.candidate.findUnique({
          where: { id: input.candidateId },
          select: { name: true, currentCompany: true, currentPosition: true, currentLevel: true, totalWorkYears: true, skills: true, expectedSalary: true },
        }).catch(() => null),
        prisma.project.findUnique({
          where: { id: input.projectId },
          select: { title: true, industry: true, jobFunction: true, salaryMin: true, salaryMax: true, priority: true },
        }).catch(() => null),
        (prisma as any).assessment.findFirst({
          where: { candidateId: input.candidateId, projectId: input.projectId },
          orderBy: { createdAt: "desc" },
          select: { skillMatchScore: true, experienceMatchScore: true, techDepthScore: true, educationScore: true, potentialScore: true },
        }).catch(() => null),
      ]);
      if (candMeta) {
        const opRes = await predictOfferProbability({
          candidate: {
            name: candMeta.name,
            currentCompany: candMeta.currentCompany,
            currentPosition: candMeta.currentPosition,
            currentLevel: candMeta.currentLevel,
            totalWorkYears: candMeta.totalWorkYears,
            skills: candMeta.skills || undefined,
            expectedSalary: candMeta.expectedSalary,
          },
          project: projMeta ? {
            title: projMeta.title,
            industry: projMeta.industry,
            jobFunction: projMeta.jobFunction,
            salaryMin: projMeta.salaryMin,
            salaryMax: projMeta.salaryMax,
            priority: projMeta.priority || "P1",
          } : null,
          stage: interviewStage,
          assessment: latestAsm || null,
        });
        if (opRes.ok) {
          offerProbability = opRes.probability ?? null;
          offerProbabilityModel = opRes.model || null;
          offerProbabilityReason = opRes.reason || null;
        }
      }
    } catch (e: any) {
      console.error("[fcg-recommend v1.1] predictOfferProbability 失败:", e?.message || e);
    }
  }

  // 9. 落库 (带 v1.1 5 字段)
  const title = `${input.clientName} · ${candidate.name} 推荐报告`;
  const model = MINIMAX_MODEL;
  const usage: any = getUsageSnapshot() || null;

  let report;
  try {
    report = await prisma.fcgRecommendReport.create({
      data: {
        candidateId: input.candidateId,
        projectId: input.projectId || null,
        clientName: input.clientName.trim().slice(0, 100),
        jobTitle: input.jobTitle.trim().slice(0, 100),
        title,
        sections: sectionsJson,
        overallScore,
        matchScore,
        recommendation,
        confidence,
        strengths: JSON.stringify(strengths || []),
        concerns: JSON.stringify(concerns || []),
        // v0.8.50 v1.1 3 维度
        profileMatch: profileMatch ?? null,
        interviewStage: interviewStage ?? null,
        offerProbability: offerProbability ?? null,
        offerProbabilityModel: offerProbabilityModel ?? null,
        offerProbabilityReason: offerProbabilityReason ?? null,
        model,
        promptTokens: usage?.promptTokens || 0,
        completionTokens: usage?.completionTokens || 0,
        durationMs: Date.now() - t1,
        createdById: input.createdById,
        workspaceId: input.workspaceId,
      },
    });
  } catch (e: any) {
    return { ok: false, error: "persist_failed", message: e?.message || "落库失败", durationMs: Date.now() - t0 };
  }

  return {
    ok: true,
    reportId: report.id,
    sections,
    overallScore,
    matchScore,
    recommendation,
    confidence,
    strengths,
    concerns,
    // v0.8.50 v1.1 3 维度
    profileMatch,
    interviewStage,
    offerProbability,
    offerProbabilityModel,
    offerProbabilityReason,
    model,
    durationMs: Date.now() - t0,
    promptTokens: usage?.promptTokens,
    completionTokens: usage?.completionTokens,
  };
}

// ============== 报告内容反序列化 ==============

export function parseSections(json: string): FcgSections | null {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

// ============== v0.8.50 v1.1: A 画像匹配度 (来自 Assessment) ==============

/**
 * 从 Assessment 表拉 5 维评分, 算 profileMatch (0-100)
 *   来源: skillMatchScore / experienceMatchScore / techDepthScore / educationScore / potentialScore
 *   算法: 5 维平均, 0-100 整数
 *   兜底: 无 Assessment 时返 null (跟 matchScore 行为一致, 让用户知道没数据)
 *
 * 跟 LLM 算的 matchScore 区分:
 *   - profileMatch 客观数据 (Assessment 算法)
 *   - matchScore LLM 主观 (基于简历文字)
 *   两套独立, 报告里同时展示, 给客户做交叉验证
 */
export async function fetchAssessmentProfileMatch(
  candidateId: string,
  projectId: string | null | undefined,
): Promise<number | null> {
  try {
    const where: any = { candidateId };
    if (projectId) where.projectId = projectId;
    const assessments = await (prisma as any).assessment.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: 1,
      select: {
        skillMatchScore: true,
        experienceMatchScore: true,
        techDepthScore: true,
        educationScore: true,
        potentialScore: true,
        overallScore: true,
        weightedOverall: true,
      },
    });
    if (!assessments || assessments.length === 0) return null;
    const a = assessments[0];

    // 优先用 overallScore 或 weightedOverall, 兜底用 5 维平均
    if (typeof a.overallScore === "number") return Math.max(0, Math.min(100, a.overallScore));
    if (typeof a.weightedOverall === "number") return Math.max(0, Math.min(100, a.weightedOverall));

    const dims = [
      a.skillMatchScore, a.experienceMatchScore, a.techDepthScore,
      a.educationScore, a.potentialScore,
    ].filter((x: any) => typeof x === "number");
    if (dims.length === 0) return null;
    const avg = dims.reduce((s: number, x: number) => s + x, 0) / dims.length;
    return Math.max(0, Math.min(100, Math.round(avg)));
  } catch (e: any) {
    console.error("[fcg-recommend v1.1] fetchAssessmentProfileMatch 失败:", e?.message || e);
    return null;
  }
}

// ============== v0.8.50 v1.1: B 面试进度 (来自 ProjectCandidate) ==============

/**
 * 拉 ProjectCandidate.stage (报告生成时快照)
 *   兜底: 无 ProjectCandidate 时返 null
 */
export async function fetchInterviewStage(
  candidateId: string,
  projectId: string | null | undefined,
): Promise<string | null> {
  if (!projectId) return null;
  try {
    const pc = await (prisma as any).projectCandidate.findFirst({
      where: { candidateId, projectId },
      orderBy: { updatedAt: "desc" },
      take: 1,
      select: { stage: true },
    });
    return pc?.stage || null;
  } catch (e: any) {
    console.error("[fcg-recommend v1.1] fetchInterviewStage 失败:", e?.message || e);
    return null;
  }
}

// ============== v0.8.50 v1.1: B Offer 概率 (LLM 预测 0-1) ==============

const OFFER_PROBABILITY_PROMPT = `你是中国头部猎头公司的资深顾问,负责根据候选人当前状态预测 Offer 概率。

输入:
- 候选人画像摘要 (currentCompany/Position/Level/workYears/skills/expectedSalary)
- 项目信息 (title/industry/jobFunction/salaryMin/salaryMax/priority)
- 当前阶段 (sourced/screened/interviewed/offered 等)
- 5 维画像匹配度 (skillMatch/experienceMatch/techDepth/education/potential, 0-100)

输出: 0-1 之间的 Offer 概率, 加 1-2 句预测理由。
- offered/hired/onJob 阶段: 概率 0.85-1.0 (基本确定)
- interviewed 阶段: 概率 0.3-0.7 (看面试反馈, 简历匹配度高则高)
- screened 阶段: 概率 0.1-0.4 (看简历匹配度)
- sourced 阶段: 概率 0.05-0.2 (还没深度接触)
- rejected/closed 阶段: 概率 0.0 (已结束)

严格按 JSON 格式输出, 字段名英文, 内容中文. 不要 markdown 代码块, 不要任何说明文字.`;

interface OfferProbabilityInput {
  candidate: {
    name: string;
    currentCompany?: string | null;
    currentPosition?: string | null;
    currentLevel?: string | null;
    totalWorkYears?: number | null;
    skills?: string;
    expectedSalary?: number | null;
  };
  project: {
    title: string;
    clientName?: string | null;
    industry?: string | null;
    jobFunction?: string | null;
    salaryMin?: number | null;
    salaryMax?: number | null;
    priority?: string;
  } | null;
  stage: string | null;
  assessment: {
    skillMatchScore?: number | null;
    experienceMatchScore?: number | null;
    techDepthScore?: number | null;
    educationScore?: number | null;
    potentialScore?: number | null;
  } | null;
}

interface OfferProbabilityResult {
  ok: boolean;
  probability?: number;     // 0-1
  reason?: string;          // 1-2 句
  model?: string;
  error?: string;
}

/**
 * LLM 预测 Offer 概率 (0-1) + 理由
 * 失败降级: 根据 stage 走兜底概率 (offered=0.9 / interviewed=0.5 / screened=0.25 / sourced=0.1)
 */
export async function predictOfferProbability(
  input: OfferProbabilityInput,
): Promise<OfferProbabilityResult> {
  // 兜底: offered/hired/onJob 直接返 0.95, 不调 LLM
  if (input.stage === "offered" || input.stage === "hired" || input.stage === "onJob") {
    return { ok: true, probability: 0.95, reason: "已进入 Offer/入职阶段, 概率极高", model: "fallback" };
  }
  if (input.stage === "rejected" || input.stage === "closed") {
    return { ok: true, probability: 0.0, reason: "已拒绝/关闭, 概率为 0", model: "fallback" };
  }

  // 拼 4 维上下文 (跟 v0.8.50 M2-#3 风格一致)
  const ctx: string[] = [];
  ctx.push(`## 候选人画像`);
  ctx.push(`- 姓名: ${input.candidate.name}`);
  if (input.candidate.currentCompany) ctx.push(`- 现公司: ${input.candidate.currentCompany}`);
  if (input.candidate.currentPosition) ctx.push(`- 现职位: ${input.candidate.currentPosition}`);
  if (input.candidate.currentLevel) ctx.push(`- 职级: ${input.candidate.currentLevel}`);
  if (input.candidate.totalWorkYears !== null && input.candidate.totalWorkYears !== undefined) {
    ctx.push(`- 工作年限: ${input.candidate.totalWorkYears} 年`);
  }
  if (input.candidate.skills) ctx.push(`- 技能: ${input.candidate.skills.slice(0, 200)}`);
  if (input.candidate.expectedSalary !== null && input.candidate.expectedSalary !== undefined) {
    ctx.push(`- 期望薪资: ${input.candidate.expectedSalary} 万`);
  }
  if (input.project) {
    ctx.push(``);
    ctx.push(`## 项目信息`);
    ctx.push(`- 项目名: ${input.project.title}`);
    if (input.project.clientName) ctx.push(`- 客户: ${input.project.clientName}`);
    if (input.project.industry) ctx.push(`- 行业: ${input.project.industry}`);
    if (input.project.jobFunction) ctx.push(`- 职能: ${input.project.jobFunction}`);
    if (input.project.salaryMin !== null && input.project.salaryMax !== null) {
      ctx.push(`- 薪资范围: ${input.project.salaryMin}-${input.project.salaryMax} 万`);
    }
    ctx.push(`- 优先级: ${input.project.priority || "P1"}`);
  }
  if (input.assessment) {
    ctx.push(``);
    ctx.push(`## 5 维画像匹配度`);
    ctx.push(`- 技能匹配: ${input.assessment.skillMatchScore ?? "N/A"}`);
    ctx.push(`- 经验匹配: ${input.assessment.experienceMatchScore ?? "N/A"}`);
    ctx.push(`- 技术深度: ${input.assessment.techDepthScore ?? "N/A"}`);
    ctx.push(`- 学历: ${input.assessment.educationScore ?? "N/A"}`);
    ctx.push(`- 潜力: ${input.assessment.potentialScore ?? "N/A"}`);
  }
  ctx.push(``);
  ctx.push(`## 当前阶段`);
  ctx.push(`- stage: ${input.stage || "(无项目, 默认 sourced)"}`);

  const userPrompt = `${ctx.join("\n")}\n\n请按 JSON Schema 输出预测结果。`;

  try {
    const raw = await llmChat(
      OFFER_PROBABILITY_PROMPT,
      userPrompt,
      { jsonMode: true, temperature: 0.2, maxTokens: 200 },
    );
    const parsed = JSON.parse(raw);
    let prob = Number(parsed.probability);
    if (isNaN(prob)) prob = 0.5;
    prob = Math.max(0, Math.min(1, prob));
    const reason = (parsed.reason || "").toString().slice(0, 200);
    return {
      ok: true,
      probability: prob,
      reason,
      model: MINIMAX_MODEL,
    };
  } catch (e: any) {
    console.error("[fcg-recommend v1.1] predictOfferProbability LLM 失败, 走 fallback:", e?.message || e);
    // 兜底: 按 stage 给个默认概率
    const fallback: Record<string, number> = {
      sourced: 0.1, screened: 0.25, interview: 0.5, interviewed: 0.5, paused: 0.3,
    };
    const prob = fallback[input.stage || "sourced"] || 0.2;
    return {
      ok: true,
      probability: prob,
      reason: `LLM 失败, 按 stage=${input.stage} 兜底概率`,
      model: "fallback",
      error: e?.message || String(e),
    };
  }
}
