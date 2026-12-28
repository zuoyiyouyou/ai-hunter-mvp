// AI Hunter · 工具 #5: 画像匹配 5 维评分
// 文档: 7-ai-tools-spec/v1.0-spec.md §工具 #5 (L220-260)
// 5 维评分: skillMatch / experienceMatch / techDepth / education / potential
// 复用: 不修改 src/lib/llm.ts, 用 llmChat + safeJsonParse 自己组装 prompt
//
// 设计:
//   - 1 个 LLM 调用同时输出 5 维分数 + evidence (用 prompt 强约束 schema)
//   - 后处理: weightedOverall 加权, hardPassRate 计算, S/A/B/C 等级判定
//   - 硬性不通过: required=true 维度 score < threshold → 强制 C
//   - 持久化: 单独 export persistAssessment(), 由 API 路由调用
//
// 入参 shape:
//   {
//     candidateId, projectId,
//     dimensions: [{ name, weight, required, description, keywords }],
//     candidate: { ...30 字段 Candidate },
//     project:   { ...Project 含 jdParsed, profile, profileRaw }
//   }

import { MINIMAX_MODEL } from "@/lib/llm-model";
import { assertWorkspaceByObjectIds } from "@/lib/workspace-guard";
import { llmChat, getUsageSnapshot } from "@/lib/llm";
import { prisma } from "@/lib/prisma";
import {
  ScoreThresholds,
  RecommendationLevel,
  getScoreThresholds,
  scoreToLevel,
  applyHardFail,
} from "@/lib/score-config";
import {
  buildJobBriefContext,
  jobBriefHardRequirements,
  sanitizeJobBrief,
} from "@/lib/job-brief";

// ============== Session user 类型 (D1 #5 v0.8.24 增量, 跟 recommend.ts 一致) ==============

/** 调用方身份 (route 层从 cookie 拿, 业务层做 workspace 隔离) */
export interface SessionUser {
  id: string;
  role: string;
  name?: string;
}

/**
 * 检查调用方 user 跟 candidate / project 的 workspace 是否一致
 * - admin 例外 (可跨 workspace, 后台管理)
 * - 其他角色: user.workspaceId 必须 == candidate.workspaceId (或 project.workspaceId)
 * - 跟 src/lib/recommend.ts checkWorkspaceForCaller 行为一致
 * - 没传 sessionUser 时跳过 (单测/inline 模式 场景)
 *
 * @throws ProfileScorerError workspace_forbidden (403) | workspace_mismatch (403) | candidate/project_not_found (404)
 */
async function checkWorkspaceForCaller(
  sessionUser: SessionUser | undefined,
  candidateId: string,
  projectId: string,
): Promise<void> {
  // 2026-11-26: 收敛到公共守卫 src/lib/workspace-guard.ts
  //   (原先本文件是 8 套独立实现之一; 错误码 / 状态码 / message 文案 100% 不变)
  await assertWorkspaceByObjectIds(
    sessionUser,
    { candidateId, projectId },
    (code, message, status) => new ProfileScorerError(code, message, status),
  );
}

// ============== 类型定义 ==============

/** 项目画像的单个维度 (来自 Project.profile.dimensions, 或请求体覆盖) */
export interface ProfileDimension {
  name: string;
  weight: number; // 0-1, 所有维度总和应=1 (但不强制, 内部会归一化)
  required: boolean;
  description: string;
  keywords: string[];
}

/** 输入: 候选人 (来自 Prisma Candidate, 已 decode 30 字段) */
export interface CandidateForScore {
  id: string;
  name: string;
  currentCompany?: string | null;
  currentPosition?: string | null;
  currentLevel?: string | null;
  totalWorkYears?: number | null;
  expectedSalary?: number | null; // 万
  age?: number | null;
  gender?: string | null;
  location?: string | null;
  skills?: string[]; // 数组
  workExperiences?: any[]; // 数组
  education?: any[]; // 数组
  projectExperiences?: any[];
  managementExp?: any; // { total_years, max_team_size, currently_managing }
  industryExp?: string[] | any; // 字符串数组或对象
  businessFocus?: string[];
  companyTierHistory?: string[];
  softSkillsSignals?: string[];
  potentialSignals?: string[];
  redFlagSignals?: string[];
  rawResumeText?: string | null;
}

/** 输入: 项目 (来自 Prisma Project, 已 decode jdParsed/profile) */
export interface ProjectForScore {
  id: string;
  title: string;
  jdText?: string | null;
  jdParsed?: any; // parseJobDescription 的输出
  profile?: any; // mapProfileToSpec 的输出 (TalentProfile shape)
  profileRaw?: string | null; // 自然语言原文
  budget?: number | null;
  // v0.8.50.5: 猎头 SOP 职位分析 (JSON 串或对象) + 项目基础信息 —— 评分主依据
  jobBrief?: any;
  industry?: string | null;
  jobFunction?: string | null;
  city?: string | null;
  salaryMin?: number | null;
  salaryMax?: number | null;
  highlight?: string | null;
}

/** 硬性条件逐条判定结果 (v0.8.50.5) */
export interface HardRequirementCheck {
  requirement: string;
  result: "满足" | "不满足" | "无法判断";
  evidence: string;
}

/** 输入: 主入口 */
export interface ScoreByProfileInput {
  candidateId: string;
  projectId: string;
  dimensions: ProfileDimension[]; // 必须, 至少 1 个
  candidate: CandidateForScore;
  project: ProjectForScore;
  thresholds?: ScoreThresholds; // 可选, 默认 getScoreThresholds()
}

/** 单维度评分结果 (含 evidence) */
export interface DimensionScore {
  score: number; // 0-100
  evidence: string; // 简历原文 / JD 关键词引用
  passed: boolean; // >= hardFailPassThreshold
  required: boolean; // 镜像输入的 required
  weight: number; // 归一化后的权重
}

/** 5 维完整结果 */
export interface ScoreByProfileOutput {
  candidateId: string;
  projectId: string;

  // 5 维 (对齐 Assessment 表)
  skillMatch: DimensionScore;
  experienceMatch: DimensionScore;
  techDepth: DimensionScore;
  education: DimensionScore;
  potential: DimensionScore;

  // 综合
  weightedOverall: number; // 0-100 (weighted)
  overallScore: number; // = weightedOverall (alias, 对齐 Assessment.overallScore)
  recommendationLevel: RecommendationLevel;

  // 画像匹配 v2 (对齐 Assessment)
  hardPassRate: number; // 0-100 (passed/total*100)
  requiredTotal: number;
  requiredPassed: number;
  hardFailTriggered: boolean;

  // 红绿黄信号
  keySignalHits: string[];
  redFlagHits: string[];
  /** v0.8.50.5: 硬性条件逐条判定 (任一「不满足」⇒ hardFailTriggered) */
  hardChecks: HardRequirementCheck[];
  matchBreakdown: string; // 5 维各自原因 (JSON)
  strengths: string[];
  weaknesses: string[];

  // 自然语言解释
  summary: string;
  recommendedAction: string;

  // LLM 元数据
  model: string;
  promptTokens: number;
  completionTokens: number;
}

// ============== 常量 ==============

/** 5 维名 (硬编码, 对齐 Assessment 表字段) */
export const DIMENSION_NAMES = [
  "skillMatch",
  "experienceMatch",
  "techDepth",
  "education",
  "potential",
] as const;
export type DimensionName = typeof DIMENSION_NAMES[number];

/** 5 维 -> Assessment 字段映射 (持久化时用) */
export const DIMENSION_TO_ASSESSMENT: Record<DimensionName, string> = {
  skillMatch: "skillMatchScore",
  experienceMatch: "experienceMatchScore",
  techDepth: "techDepthScore",
  education: "educationScore",
  potential: "potentialScore",
};

// ============== 错误类 ==============

export class ProfileScorerError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status: number = 400) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = "ProfileScorerError";
  }
}

// ============== 入参校验 ==============

export function validateScoreInput(input: any): ScoreByProfileInput {
  if (!input || typeof input !== "object") {
    throw new ProfileScorerError("invalid_input", "请求体必须为 JSON 对象");
  }
  const candidateId = String(input.candidateId || "").trim();
  const projectId = String(input.projectId || "").trim();
  if (!candidateId) {
    throw new ProfileScorerError("missing_candidate_id", "candidateId 必填", 400);
  }
  if (!projectId) {
    throw new ProfileScorerError("missing_project_id", "projectId 必填", 400);
  }
  // dimensions 可选: API 路由层会从 project.profile.dimensions 自动拉取 + 兜底
  // 这里只校验"传了但格式错"的情况
  let dimensions: ProfileDimension[] = [];
  if (input.dimensions !== undefined && input.dimensions !== null) {
    if (!Array.isArray(input.dimensions)) {
      throw new ProfileScorerError("invalid_dimensions", "dimensions 必须是数组", 400);
    }
    dimensions = input.dimensions.map((d: any, i: number) => {
      if (!d || typeof d !== "object") {
        throw new ProfileScorerError(
          "invalid_dimension",
          `dimensions[${i}] 不是对象`,
          400
        );
      }
      const name = String(d.name || "").trim();
      if (!name) {
        throw new ProfileScorerError(
          "invalid_dimension",
          `dimensions[${i}].name 必填`,
          400
        );
      }
      const weight = Number(d.weight);
      if (!Number.isFinite(weight) || weight < 0) {
        throw new ProfileScorerError(
          "invalid_dimension",
          `dimensions[${i}].weight 必须是 ≥ 0 的数字`,
          400
        );
      }
      return {
        name,
        weight,
        required: Boolean(d.required),
        description: String(d.description || "").trim(),
        keywords: Array.isArray(d.keywords) ? d.keywords.map(String) : [],
      };
    });
  }
  // 校验 candidate 和 project 必要字段
  const candidate = input.candidate || {};
  const project = input.project || {};
  if (!candidate.id) candidate.id = candidateId;
  if (!project.id) project.id = projectId;

  return {
    candidateId,
    projectId,
    dimensions,
    candidate,
    project,
    thresholds: input.thresholds,
  };
}

// 注: dimensions 允许为空, API 路由层会从 project.profile.dimensions 拉取
// 业务函数 scoreByProfile5D 内部用 normalizeDimensions 兜底 (全部 0 → 平均分配)

// ============== 维度权重归一化 ==============

/** 把请求的 dimensions 权重归一化 (sum → 1), 缺失维度平均分配 */
function normalizeDimensions(
  inputDims: ProfileDimension[]
): Record<DimensionName, ProfileDimension> {
  // 5 维初始 = 0 (name=key)
  const defaults: Record<DimensionName, ProfileDimension> = {
    skillMatch: {
      name: "skillMatch",
      weight: 0,
      required: true,
      description: "技能匹配度: JD 要求技能 vs 简历技能",
      keywords: [],
    },
    experienceMatch: {
      name: "experienceMatch",
      weight: 0,
      required: true,
      description: "经验匹配度: 行业/公司/业务方向/年限",
      keywords: [],
    },
    techDepth: {
      name: "techDepth",
      weight: 0,
      required: false,
      description: "技术深度: P 级别/项目复杂度/技术栈深度",
      keywords: [],
    },
    education: {
      name: "education",
      weight: 0,
      required: false,
      description: "学历匹配: 985/211/本科/硕士/博士",
      keywords: [],
    },
    potential: {
      name: "potential",
      weight: 0,
      required: false,
      description: "潜力信号: 升迁/学习/从 0 到 1 经验",
      keywords: [],
    },
  };

  // 把 inputDims 按 name 映射到 5 维 (找不到的放 ignored, 不影响计算)
  const IGNORED: ProfileDimension[] = [];
  for (const d of inputDims) {
    if (d.name in defaults) {
      const target = defaults[d.name as DimensionName];
      // 覆盖默认值, 保留调用方的 keywords/description
      target.weight = d.weight;
      target.required = d.required;
      target.description = d.description || target.description;
      target.keywords = d.keywords;
    } else {
      IGNORED.push(d);
    }
  }

  // 归一化: 总和 = 1 (如果总和 = 0, 用平均)
  const total = DIMENSION_NAMES.reduce(
    (s, k) => s + (defaults[k].weight || 0),
    0
  );
  if (total > 0) {
    DIMENSION_NAMES.forEach((k) => {
      defaults[k].weight = defaults[k].weight / total;
    });
  } else {
    // 全 0: 平均分配, required 拿稍高
    const each = 1 / DIMENSION_NAMES.length;
    DIMENSION_NAMES.forEach((k) => {
      defaults[k].weight = Number(each.toFixed(2));
    });
  }

  // ignored 维度的权重按比例吸收到 5 维 (按 5 维原始 weight 比例)
  if (IGNORED.length > 0) {
    const ignoredTotal = IGNORED.reduce((s, d) => s + d.weight, 0);
    if (total > 0 && ignoredTotal > 0) {
      // 把 ignored 权重按比例加到 5 维上, 再归一化
      DIMENSION_NAMES.forEach((k) => {
        defaults[k].weight = defaults[k].weight + defaults[k].weight * (ignoredTotal / total);
      });
      // 再归一化
      const newTotal = DIMENSION_NAMES.reduce((s, k) => s + defaults[k].weight, 0);
      DIMENSION_NAMES.forEach((k) => {
        defaults[k].weight = Number((defaults[k].weight / newTotal).toFixed(3));
      });
    }
  }

  return defaults;
}

// ============== LLM Prompt ==============

const SYSTEM_PROMPT_SCORE_5D = `你是一位资深技术招聘评审官。请严格按 JSON Schema 输出 5 维评分 (0-100 整数), 不得有 JSON 外的任何文字、不得用 \`\`\` 包裹、不得省略字段。`;

const SCORE_5D_USER_PROMPT = (ctx: {
  jdParsed: any;
  projectProfile: any; // TalentProfile shape
  candidate: any;
  dimensions: ProfileDimension[];
  thresholds: ScoreThresholds;
  jobBriefContext?: string;
  jdText?: string | null;
  projectMeta?: any;
  hardRequirements?: string[];
}) => `
## 任务
基于【岗位职位分析 + 项目画像 + JD】对候选人进行 5 维评分, 每维 0-100 整数。每维必须有具体 evidence (引用简历原文片段或岗位要求条目)。
评分主依据是【岗位职位分析（猎头 SOP）】里顾问确认过的职责/必备能力/硬性条件/任职资格; 项目画像与 JD 解析只作补充。岗位分析为空时才退回用画像与 JD。

## 5 维定义
1. **skillMatch** (技能匹配度): JD skills_required vs 候选人 skills 覆盖度, 命中关键词数 / 总关键词数
2. **experienceMatch** (经验匹配度): 行业/公司 tier/业务方向/年限/管理规模是否匹配
3. **techDepth** (技术深度): P 级别 / 项目复杂度 / 技术栈深度 / 是否主导过核心项目
4. **education** (学历匹配): 985/211/本科/硕士/博士 vs JD 要求 (注: 学历不达标给低分但有"重能力轻学历"豁免空间)
5. **potential** (潜力信号): 3 年内晋升 / 主导从 0 到 1 / 持续学习 (证书/技术布道) / 简历成长曲线

## 评分锚点
- 90+: 完美命中, 多个强信号
- 75-89: 大部分命中, 1-2 个弱项
- 60-74: 核心命中, 边缘项缺失
- 40-59: 部分命中, 关键项不达标
- <40: 不匹配

## 硬性维度 (required) 判定
required=true 的维度, score < ${ctx.thresholds.hardFailPassThreshold} 算 hard fail, 候选人自动降级到 ${ctx.thresholds.hardFailAutoLevel} 级。
required 维度: ${ctx.dimensions.filter(d => d.required).map(d => d.name).join(", ") || "(无)"}

## 权重 (归一化)
${ctx.dimensions.map(d => `- ${d.name}: ${(d.weight * 100).toFixed(0)}%${d.required ? " [required]" : ""} (${d.description})`).join("\n")}

## 岗位职位分析（猎头 SOP · 顾问确认的岗位要求）
${ctx.jobBriefContext || "(未填写职位分析，退回使用下方项目画像与 JD 解析)"}

## 项目基础信息
${JSON.stringify(ctx.projectMeta || {}, null, 0)}

## JD 原文
${ctx.jdText ? String(ctx.jdText).slice(0, 3000) : "(无)"}

## 项目画像 (Project.profile, 来自 jd-parser)
${JSON.stringify(ctx.projectProfile, null, 2)}

## JD (parsed)
${JSON.stringify(ctx.jdParsed, null, 2)}

## 候选人简历 (parsed, 30 字段)
${JSON.stringify(ctx.candidate, null, 2)}

## 关键词提示 (供 evidence 引用)
${ctx.dimensions.map(d => `- ${d.name} 关键词: ${d.keywords.join(", ")}`).join("\n")}

## 硬性条件逐条判定（最关键，必须逐条给出证据）
${(ctx.hardRequirements && ctx.hardRequirements.length)
  ? ctx.hardRequirements.map((r, i) => `${i + 1}. ${r}`).join("\n")
  : "(岗位未填写硬性条件；若 JD/岗位分析里有明确硬门槛，请自行列入 hard_checks)"}
判定口径:
- "满足": 简历有明确证据满足该条
- "不满足": 简历明确不满足 (如学历低于要求、年限差一半以上、必须具备的证照/资源完全无相关经历)
- "无法判断": 简历没写到, 不能当成不满足
任一硬性条件为 "不满足" ⇒ hard_fail 为 true。

## 输出 JSON Schema (严格遵循, 数值 0-100 整数, evidence 字符串 ≤ 200 字)
{
  "hard_checks": [
    { "requirement": "本科以上学历", "result": "满足", "evidence": "简历教育背景: 某大学 本科" }
  ],
  "hard_fail": false,
  "skill_match": {
    "score": 85,
    "evidence": "简历提及 Python/Go 6 年, 命中 JD 5/6 关键词; 缺 Kubernetes 经验"
  },
  "experience_match": {
    "score": 78,
    "evidence": "阿里 5 年电商, 匹配 toC + 订单履约; 当前 P6 满足 JD 3-5 年"
  },
  "tech_depth": {
    "score": 82,
    "evidence": "主导过亿级 QPS 订单系统, 简历有具体数据 (峰值 1.2 万 QPS)"
  },
  "education": {
    "score": 70,
    "evidence": "985 本科符合; 缺硕士但 JD 写本科及以上"
  },
  "potential": {
    "score": 88,
    "evidence": "3 年连升 P5→P6→P6+, 主导从 0 到 1 项目 2 个"
  },
  "key_signal_hits": ["大厂电商背景 (阿里 5 年)", "toC 业务增长方向", "P6+ 经验匹配"],
  "red_flag_hits": [],
  "strengths": ["技术栈匹配 85%", "主导过亿级系统", "晋升曲线清晰"],
  "weaknesses": ["缺 Kubernetes 容器化经验", "团队管理 0 年"],
  "summary": "候选人阿里 5 年电商背景强, 技能匹配 85%, 主导过亿级系统, 晋升曲线清晰。建议面试, 重点考察容器化和团队管理意愿。",
  "recommended_action": "建议面试, 重点考察 K8s + 团队管理意愿, 谈薪空间 10-15%"
}`;

// ============== 硬性条件判定清洗 (v0.8.50.5) ==============

function normalizeHardResult(v: any): HardRequirementCheck["result"] {
  const s = String(v ?? "").trim();
  if (s === "满足" || s === "不满足" || s === "无法判断") return s;
  if (/不满足|不符|fail|不符合/i.test(s)) return "不满足";
  if (/满足|pass|符合/i.test(s)) return "满足";
  return "无法判断";
}

/**
 * 把 LLM 返回的 hard_checks 对齐到岗位填写的硬性条件清单:
 *  - 每条硬性条件都必须有结论, 模型漏掉的按「无法判断」补齐 (不把漏判当不满足)
 *  - 没填硬性条件时, 接受模型自己从 JD 里列的硬门槛 (最多 10 条)
 */
export function normalizeHardChecks(raw: any, requirements: string[]): HardRequirementCheck[] {
  const list = Array.isArray(raw) ? raw : [];
  const used = new Set<number>();
  const out: HardRequirementCheck[] = [];
  for (const req of requirements) {
    let idx = list.findIndex((x: any, i: number) => !used.has(i) && String(x?.requirement ?? "").trim() === req);
    if (idx < 0) {
      idx = list.findIndex((x: any, i: number) => {
        if (used.has(i)) return false;
        const r = String(x?.requirement ?? "").trim();
        return r.length > 0 && (r.includes(req.slice(0, 10)) || req.includes(r.slice(0, 10)));
      });
    }
    if (idx >= 0) {
      used.add(idx);
      const it: any = list[idx];
      out.push({
        requirement: req,
        result: normalizeHardResult(it?.result),
        evidence: String(it?.evidence ?? "").trim().slice(0, 300),
      });
    } else {
      out.push({ requirement: req, result: "无法判断", evidence: "" });
    }
  }
  if (requirements.length === 0) {
    for (const it of list.slice(0, 10)) {
      const requirement = String((it as any)?.requirement ?? "").trim().slice(0, 160);
      if (!requirement) continue;
      out.push({
        requirement,
        result: normalizeHardResult((it as any)?.result),
        evidence: String((it as any)?.evidence ?? "").trim().slice(0, 300),
      });
    }
  }
  return out;
}

// ============== LLM 调用 (带 safeJsonParse 兜底) ==============

interface LlmScoreJson {
  hard_checks?: any[];
  hard_fail?: boolean;
  skill_match?: { score?: number; evidence?: string };
  experience_match?: { score?: number; evidence?: string };
  tech_depth?: { score?: number; evidence?: string };
  education?: { score?: number; evidence?: string };
  potential?: { score?: number; evidence?: string };
  key_signal_hits?: string[];
  red_flag_hits?: string[];
  strengths?: string[];
  weaknesses?: string[];
  summary?: string;
  recommended_action?: string;
}

async function callLlmScore5D(ctx: {
  jdParsed: any;
  projectProfile: any;
  candidate: any;
  dimensions: ProfileDimension[];
  thresholds: ScoreThresholds;
  jobBriefContext?: string;
  jdText?: string | null;
  projectMeta?: any;
  hardRequirements?: string[];
}): Promise<{ data: LlmScoreJson; tokens: number }> {
  const before = structuredClone(getUsageSnapshot());
  const MAX_ATTEMPTS = 2;
  let lastErr: any;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const prompt =
      attempt === 1
        ? SCORE_5D_USER_PROMPT(ctx)
        : SCORE_5D_USER_PROMPT(ctx) +
          `\n\n【重要】请严格只输出 JSON, 不要用 \`\`\` 包裹, 不要任何解释文字, 5 维 evidence 各 30-150 字。`;

    const raw = await llmChat(SYSTEM_PROMPT_SCORE_5D, prompt, {
      jsonMode: true,
      maxTokens: 4000 + attempt * 2000,
    });

    try {
      // 健壮 JSON 解析 (复用 llm.ts 的 safeJsonParse)
      const { safeJsonParse } = await import("@/lib/llm");
      const data = safeJsonParse<LlmScoreJson>(raw);
      const after = structuredClone(getUsageSnapshot());
      const tokens =
        (after.primary.promptTokens - before.primary.promptTokens) +
        (after.primary.completionTokens - before.primary.completionTokens) +
        (after.secondary.promptTokens - before.secondary.promptTokens) +
        (after.secondary.completionTokens - before.secondary.completionTokens);
      return { data, tokens: Math.max(0, tokens) };
    } catch (e: any) {
      lastErr = e;
      console.warn(
        `[profile-scorer] LLM score 5D attempt ${attempt} safeJsonParse 失败: ${e?.message?.slice(0, 100)}`
      );
    }
  }
  throw new Error(
    `profile-scorer LLM 评分失败 (2 次尝试): ${lastErr?.message?.slice(0, 200)}`
  );
}

// ============== 主业务函数 ==============

/**
 * D1 工具 #5: 画像匹配 5 维评分
 * @param input 业务入参 (candidateId / projectId / dimensions / candidate / project)
 * @param sessionUser 可选, 调用方身份 (route 层从 cookie 拿, 触发 workspace 隔离)
 * @throws ProfileScorerError 入参不合法 / workspace 不匹配 / candidate/project 不存在
 * @throws Error LLM 调用失败
 */
export async function scoreByProfile5D(
  input: ScoreByProfileInput,
  sessionUser?: SessionUser
): Promise<ScoreByProfileOutput> {
  const v = validateScoreInput(input);

  // ---- D1 #5 v0.8.24 增量: Workspace 隔离 (跟 recommend.ts 一致) ----
  //   - 没传 sessionUser → 跳过 (单测/inline 模式)
  //   - admin role → 跳过 (可跨 workspace)
  //   - 其他: user.workspaceId 必须 == candidate.workspaceId == project.workspaceId
  await checkWorkspaceForCaller(sessionUser, v.candidateId, v.projectId);

  const thresholds = v.thresholds || getScoreThresholds();
  const dimMap = normalizeDimensions(v.dimensions);

  // 1. 调 LLM (1 次 5 维评分 + evidence + 硬性条件逐条判定)
  //    v0.8.50.5: 把 SOP 职位分析 / JD 原文 / 项目基础信息都送进 prompt —— 原来只给了
  //    profile + jdParsed, 生产项目 jdParsed 还是空的, 导致 JD 的硬性要求根本没进评分。
  const jdParsed = v.project.jdParsed || {};
  const projectProfile = v.project.profile || { dimensions: v.dimensions };
  const brief = sanitizeJobBrief((v.project as any).jobBrief ?? null);
  const jobBriefContext = buildJobBriefContext(brief, {
    title: v.project.title,
    city: (v.project as any).city ?? null,
    industry: (v.project as any).industry ?? null,
    salaryMin: (v.project as any).salaryMin ?? null,
    salaryMax: (v.project as any).salaryMax ?? null,
  });
  const hardRequirements = jobBriefHardRequirements(brief);
  const projectMeta = {
    industry: (v.project as any).industry ?? undefined,
    jobFunction: (v.project as any).jobFunction ?? undefined,
    city: (v.project as any).city ?? undefined,
    salaryMin: (v.project as any).salaryMin ?? undefined,
    salaryMax: (v.project as any).salaryMax ?? undefined,
    highlight: (v.project as any).highlight ?? undefined,
    profileRaw: v.project.profileRaw ?? undefined,
  };
  const { data: llm, tokens } = await callLlmScore5D({
    jdParsed,
    projectProfile,
    candidate: v.candidate,
    dimensions: v.dimensions,
    thresholds,
    jobBriefContext,
    jdText: v.project.jdText ?? null,
    projectMeta,
    hardRequirements,
  });

  // 2. 解析 LLM 输出 → 5 维 DimensionScore
  const model = MINIMAX_MODEL;
  const buildDim = (
    raw: any,
    dimName: DimensionName
  ): DimensionScore => {
    const dim = dimMap[dimName];
    let score = Number(raw?.score);
    if (!Number.isFinite(score)) score = 0;
    score = Math.max(0, Math.min(100, Math.round(score)));
    const evidence = String(raw?.evidence || "").trim().slice(0, 500);
    const passed = score >= thresholds.hardFailPassThreshold;
    return {
      score,
      evidence,
      passed,
      required: dim.required,
      weight: Number(dim.weight.toFixed(3)),
    };
  };

  const skillMatch = buildDim(llm.skill_match, "skillMatch");
  const experienceMatch = buildDim(llm.experience_match, "experienceMatch");
  const techDepth = buildDim(llm.tech_depth, "techDepth");
  const education = buildDim(llm.education, "education");
  const potential = buildDim(llm.potential, "potential");

  // 3. weightedOverall
  const weightedOverall = Math.round(
    skillMatch.score * skillMatch.weight +
    experienceMatch.score * experienceMatch.weight +
    techDepth.score * techDepth.weight +
    education.score * education.weight +
    potential.score * potential.weight
  );

  // 4. hardPassRate
  const allDims: DimensionScore[] = [
    skillMatch,
    experienceMatch,
    techDepth,
    education,
    potential,
  ];
  const requiredDims = allDims.filter((d) => d.required);
  const requiredTotal = requiredDims.length;
  const requiredPassed = requiredDims.filter((d) => d.passed).length;
  const hardPassRate =
    requiredTotal > 0
      ? Math.round((requiredPassed / requiredTotal) * 100)
      : 100;
  // v0.8.50.5: 硬性条件逐条判定 —— 任一「不满足」同样触发 hard fail 降级
  const hardChecks = normalizeHardChecks((llm as any).hard_checks, hardRequirements);
  const hardReqFailed = hardChecks.some((c) => c.result === "不满足");
  const hardFailTriggered =
    (requiredTotal > 0 && requiredPassed < requiredTotal) || hardReqFailed;

  // 5. recommendationLevel (S/A/B/C + 硬性不通过降级)
  const baseLevel = scoreToLevel(weightedOverall, thresholds);
  const finalLevel = applyHardFail(baseLevel, hardFailTriggered, thresholds);

  // 6. 收集 keySignalHits / redFlagHits (LLM 输出 + 候选人自身信号, 去重)
  const candidateSignals = [
    ...(v.candidate.potentialSignals || []),
    ...(v.candidate.softSkillsSignals || []),
  ];
  const candidateFlags = v.candidate.redFlagSignals || [];

  const keySignalHits = Array.from(
    new Set([...(llm.key_signal_hits || []), ...candidateSignals])
  ).slice(0, 12);
  const redFlagHits = Array.from(
    new Set([
      ...(llm.red_flag_hits || []),
      ...hardChecks.filter((c) => c.result === "不满足").map((c) => `硬性条件不满足: ${c.requirement}`),
      ...candidateFlags,
    ])
  ).slice(0, 10);

  // 7. matchBreakdown (5 维各自原因 + 硬性条件逐条判定)
  const matchBreakdown = JSON.stringify(
    {
      skillMatch: { score: skillMatch.score, weight: skillMatch.weight, evidence: skillMatch.evidence, required: skillMatch.required, passed: skillMatch.passed },
      experienceMatch: { score: experienceMatch.score, weight: experienceMatch.weight, evidence: experienceMatch.evidence, required: experienceMatch.required, passed: experienceMatch.passed },
      techDepth: { score: techDepth.score, weight: techDepth.weight, evidence: techDepth.evidence, required: techDepth.required, passed: techDepth.passed },
      education: { score: education.score, weight: education.weight, evidence: education.evidence, required: education.required, passed: education.passed },
      potential: { score: potential.score, weight: potential.weight, evidence: potential.evidence, required: potential.required, passed: potential.passed },
      hardChecks,
    },
    null,
    2
  );

  return {
    candidateId: v.candidateId,
    projectId: v.projectId,
    skillMatch,
    experienceMatch,
    techDepth,
    education,
    potential,
    weightedOverall,
    overallScore: weightedOverall,
    recommendationLevel: finalLevel,
    hardPassRate,
    requiredTotal,
    requiredPassed,
    hardFailTriggered,
    keySignalHits,
    redFlagHits,
    hardChecks,
    matchBreakdown,
    strengths: (llm.strengths || []).slice(0, 8),
    weaknesses: (llm.weaknesses || []).slice(0, 8),
    summary: String(llm.summary || "").slice(0, 500),
    recommendedAction: String(llm.recommended_action || "").slice(0, 500),
    model,
    promptTokens: 0, // tokens 包含 prompt + completion, 路由用不到细分
    completionTokens: tokens,
  };
}

// ============== 持久化 (Prisma) ==============

/** Assessment 持久化入参 */
export interface PersistAssessmentInput {
  workspaceId: string;
  score: ScoreByProfileOutput;
}

/**
 * 把评分结果持久化到 Assessment 表
 * @returns 持久化后的 Assessment record (含 id, createdAt)
 */
export async function persistAssessment(
  input: PersistAssessmentInput
): Promise<any> {
  const { prisma } = await import("@/lib/prisma");
  const s = input.score;
  const data: any = {
    candidateId: s.candidateId,
    projectId: s.projectId,

    // 5 维 (对齐 Assessment)
    skillMatchScore: s.skillMatch.score,
    experienceMatchScore: s.experienceMatch.score,
    techDepthScore: s.techDepth.score,
    educationScore: s.education.score,
    potentialScore: s.potential.score,
    overallScore: s.overallScore,
    recommendationLevel: s.recommendationLevel,

    // 画像匹配 v2
    hardPassRate: s.hardPassRate,
    weightedOverall: s.weightedOverall,

    // 详情
    matchBreakdown: s.matchBreakdown,
    keySignalHits: JSON.stringify(s.keySignalHits),
    redFlagHits: JSON.stringify(s.redFlagHits),
    strengths: JSON.stringify(s.strengths),
    weaknesses: JSON.stringify(s.weaknesses),

    // 自然语言
    summary: s.summary,
    recommendedAction: s.recommendedAction,

    // 元数据
    model: s.model,
    promptTokens: s.promptTokens,
    completionTokens: s.completionTokens,
  };
  return prisma.assessment.create({ data });
}
