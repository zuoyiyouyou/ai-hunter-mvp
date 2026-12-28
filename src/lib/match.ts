// AI Hunter · D1 #5 工具 - 画像匹配 5 维评分 (v2: 管理能力 + 文化契合)
// 文档: 7-ai-tools-spec/v1.0-spec.md §工具 #5 (L220-260)
//
// 设计说明:
//   v1 (profile-scorer.ts) 5 维 = skillMatch / experienceMatch / techDepth / education / potential
//   v2 (本文件)       5 维 = skillMatch / experienceMatch / techDepth / management / cultureFit
//   区别: v2 关注 "管理能力 + 文化契合" (维护者 D1 后续反馈, 弱化学历, 强化软实力)
//
// 实现要点:
//   - 不改 src/lib/llm.ts: 复用 llmChat + safeJsonParse
//   - 不改 prisma schema: 本工具不持久化, 由 API 路由决定
//   - 不改 src/lib/score-config.ts: 复用 S/A/B/C 阈值 + 硬性不通过降级
//   - 1 次 LLM 调用, 同时输出 5 维 score + evidence + 红绿黄信号
//   - 硬性维度不通过: required=true 维度 score < threshold → recommendationLevel 强制 C
//
// 关联:
//   - 路由: src/app/api/match/route.ts (POST)
//   - 测试: tests/match.test.mjs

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

// v0.8.50.5: 硬性条件判定清洗 (与 profile-scorer 同口径)
function normalizeHardResult(v: any): "满足" | "不满足" | "无法判断" {
  const s = String(v ?? "").trim();
  if (s === "满足" || s === "不满足" || s === "无法判断") return s;
  if (/不满足|不符|fail|不符合/i.test(s)) return "不满足";
  if (/满足|pass|符合/i.test(s)) return "满足";
  return "无法判断";
}

function normalizeHardChecks(raw: any, requirements: string[]): Array<{ requirement: string; result: string; evidence: string }> {
  const list = Array.isArray(raw) ? raw : [];
  const used = new Set<number>();
  const out: Array<{ requirement: string; result: string; evidence: string }> = [];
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


// ============== Session user 类型 (D1 #5 v0.8.24 增量, 跟 recommend.ts / profile-scorer.ts 一致) ==============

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
 * - 跟 src/lib/recommend.ts / profile-scorer.ts checkWorkspaceForCaller 行为一致
 * - 没传 sessionUser 时跳过 (单测/inline 模式 场景)
 *
 * @throws MatchError workspace_forbidden (403) | workspace_mismatch (403) | candidate/project_not_found (404)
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
    (code, message, status) => new MatchError(code, message, status),
  );
}

// ============== 类型定义 ==============

/** 画像维度 (项目级, 可覆盖) */
export interface MatchDimension {
  name: string;
  weight: number; // 0-1
  required: boolean;
  description: string;
  keywords: string[];
}

/** 候选人 (Prisma Candidate decode 后) */
export interface CandidateForMatch {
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
  skills?: string[];
  workExperiences?: any[];
  education?: any[];
  projectExperiences?: any[];
  managementExp?: any; // { total_years, max_team_size, currently_managing }
  industryExp?: any;
  companyTierHistory?: string[];
  businessFocus?: string[];
  softSkillsSignals?: string[];
  potentialSignals?: string[];
  redFlagSignals?: string[];
  rawResumeText?: string | null;
}

/** 项目 (Prisma Project decode 后) */
export interface ProjectForMatch {
  id: string;
  title: string;
  jdText?: string | null;
  jdParsed?: any; // parseJobDescription 的输出
  profile?: any; // extractTalentProfile 的输出
  profileRaw?: string | null;
  budget?: number | null;
  // v0.8.50.5: SOP 职位分析 + 项目基础信息
  jobBrief?: any;
  industry?: string | null;
  jobFunction?: string | null;
  city?: string | null;
  salaryMin?: number | null;
  salaryMax?: number | null;
  highlight?: string | null;
}

/** 主入参 */
export interface MatchInput {
  candidateId: string;
  projectId: string;
  dimensions: MatchDimension[]; // 5 维, 至少 1 个
  candidate: CandidateForMatch;
  project: ProjectForMatch;
  thresholds?: ScoreThresholds; // 可选, 默认 getScoreThresholds()
}

/** 单维度结果 */
export interface MatchDimensionScore {
  score: number; // 0-100
  evidence: string; // ≤ 500 字
  passed: boolean; // >= hardFailPassThreshold
  required: boolean;
  weight: number; // 归一化后
}

/** 5 维完整结果 */
export interface MatchOutput {
  candidateId: string;
  projectId: string;

  // 5 维 (v2 关注: 技能/经验/技术深度/管理/文化契合)
  skillMatch: MatchDimensionScore;
  experienceMatch: MatchDimensionScore;
  techDepth: MatchDimensionScore;
  management: MatchDimensionScore; // ⭐ v2 新增: 管理能力
  cultureFit: MatchDimensionScore; // ⭐ v2 新增: 文化契合

  // 综合
  weightedOverall: number; // 0-100
  recommendationLevel: RecommendationLevel;

  // 画像匹配 v2
  hardPassRate: number; // 0-100, required 维度通过率
  requiredTotal: number;
  requiredPassed: number;
  hardFailTriggered: boolean;

  // 命中/红旗/优势/劣势
  keySignalHits: string[];
  redFlagHits: string[];
  matchBreakdown: string; // 5 维 JSON
  strengths: string[];
  weaknesses: string[];

  // 自然语言
  summary: string;
  recommendedAction: string;
  interviewQuestions: string[]; // 针对性问题
  /** v0.8.50.5: 硬性条件逐条判定 */
  hardChecks?: Array<{ requirement: string; result: string; evidence: string }>;

  // LLM 元数据
  model: string;
  promptTokens: number;
  completionTokens: number;
}

// ============== 错误类 ==============

export class MatchError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status: number = 400) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = "MatchError";
  }
}

// ============== 常量: 5 维 (v2 固定) ==============

export const MATCH_DIMENSION_NAMES = [
  "skillMatch",
  "experienceMatch",
  "techDepth",
  "management",
  "cultureFit",
] as const;
export type MatchDimensionName = typeof MATCH_DIMENSION_NAMES[number];

/** 5 维默认权重 + required (维护者偏好: 技能+经验+管理 required, 技术+文化 optional) */
const DEFAULT_DIMENSIONS: Record<MatchDimensionName, MatchDimension> = {
  skillMatch: {
    name: "skillMatch",
    weight: 0.25,
    required: true,
    description: "技能匹配度: JD 要求技能 vs 简历技能覆盖度, 命中关键词数 / 总关键词数",
    keywords: [],
  },
  experienceMatch: {
    name: "experienceMatch",
    weight: 0.20,
    required: true,
    description: "经验匹配度: 行业/公司 tier/业务方向/年限是否匹配",
    keywords: [],
  },
  techDepth: {
    name: "techDepth",
    weight: 0.15,
    required: false,
    description: "技术深度: P 级别 / 项目复杂度 / 技术栈深度 / 是否主导核心项目",
    keywords: [],
  },
  management: {
    name: "management",
    weight: 0.20,
    required: true,
    description: "管理能力: 管理年限 / 团队规模 / 是否在管 / Mentor 带人 / 跨部门协调",
    keywords: [],
  },
  cultureFit: {
    name: "cultureFit",
    weight: 0.20,
    required: false,
    description: "文化契合: 业务方向偏好 / 行业稳定性 / 价值观信号 (软技能 + 成长曲线)",
    keywords: [],
  },
};

// ============== 入参校验 ==============

export function validateMatchInput(input: any): MatchInput {
  if (!input || typeof input !== "object") {
    throw new MatchError("invalid_input", "请求体必须为 JSON 对象");
  }
  const candidateId = String(input.candidateId || "").trim();
  const projectId = String(input.projectId || "").trim();
  if (!candidateId) {
    throw new MatchError("missing_candidate_id", "candidateId 必填", 400);
  }
  if (!projectId) {
    throw new MatchError("missing_project_id", "projectId 必填", 400);
  }
  let dimensions: MatchDimension[] = [];
  if (input.dimensions !== undefined && input.dimensions !== null) {
    if (!Array.isArray(input.dimensions)) {
      throw new MatchError("invalid_dimensions", "dimensions 必须是数组", 400);
    }
    dimensions = input.dimensions.map((d: any, i: number) => {
      if (!d || typeof d !== "object") {
        throw new MatchError("invalid_dimension", `dimensions[${i}] 不是对象`, 400);
      }
      const name = String(d.name || "").trim();
      if (!name) {
        throw new MatchError("invalid_dimension", `dimensions[${i}].name 必填`, 400);
      }
      const weight = Number(d.weight);
      if (!Number.isFinite(weight) || weight < 0) {
        throw new MatchError(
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

// ============== 维度权重归一化 ==============

/** 把请求的 dimensions 权重归一化, 缺失维度用 DEFAULT_DIMENSIONS 兜底 */
function normalizeDimensions(
  inputDims: MatchDimension[]
): Record<MatchDimensionName, MatchDimension> {
  const out: Record<MatchDimensionName, MatchDimension> = JSON.parse(
    JSON.stringify(DEFAULT_DIMENSIONS)
  );

  const IGNORED: MatchDimension[] = [];
  for (const d of inputDims) {
    if (d.name in out) {
      const target = out[d.name as MatchDimensionName];
      target.weight = d.weight;
      target.required = d.required;
      target.description = d.description || target.description;
      target.keywords = d.keywords;
    } else {
      IGNORED.push(d);
    }
  }

  // 归一化: sum → 1, 全 0 → 平均
  const total = MATCH_DIMENSION_NAMES.reduce(
    (s, k) => s + (out[k].weight || 0),
    0
  );
  if (total > 0) {
    MATCH_DIMENSION_NAMES.forEach((k) => {
      out[k].weight = out[k].weight / total;
    });
  } else {
    const each = 1 / MATCH_DIMENSION_NAMES.length;
    MATCH_DIMENSION_NAMES.forEach((k) => {
      out[k].weight = Number(each.toFixed(2));
    });
  }

  // 忽略维度权重按比例吸收
  if (IGNORED.length > 0 && total > 0) {
    const ignoredTotal = IGNORED.reduce((s, d) => s + d.weight, 0);
    if (ignoredTotal > 0) {
      MATCH_DIMENSION_NAMES.forEach((k) => {
        out[k].weight = out[k].weight * (1 + ignoredTotal / total);
      });
      const newTotal = MATCH_DIMENSION_NAMES.reduce((s, k) => s + out[k].weight, 0);
      MATCH_DIMENSION_NAMES.forEach((k) => {
        out[k].weight = Number((out[k].weight / newTotal).toFixed(3));
      });
    }
  }

  return out;
}

// ============== LLM Prompt ==============

const SYSTEM_PROMPT_MATCH_5D = `你是一位资深技术招聘评审官。请严格按 JSON Schema 输出 5 维评分 (0-100 整数), 不得有 JSON 外的任何文字、不得用 \`\`\` 包裹、不得省略字段。`;

const MATCH_5D_USER_PROMPT = (ctx: {
  jdParsed: any;
  projectProfile: any;
  candidate: any;
  dimensions: MatchDimension[];
  thresholds: ScoreThresholds;
  jobBriefContext?: string;
  jdText?: string | null;
  projectMeta?: any;
  hardRequirements?: string[];
}) => `
## 任务
基于【岗位职位分析 + 项目画像 + JD】对候选人进行 5 维画像匹配评分。每维 0-100 整数, 必须有具体 evidence (引用简历原文片段或岗位要求条目)。
评分主依据是【岗位职位分析（猎头 SOP）】里顾问确认过的职责/必备能力/硬性条件/任职资格; 项目画像与 JD 解析只作补充。

## 5 维定义 (v2: 关注管理 + 文化契合, 弱化学历)
1. **skillMatch** (技能匹配度): JD skills_required vs 候选人 skills 覆盖度, 命中关键词数 / 总关键词数
2. **experienceMatch** (经验匹配度): 行业/公司 tier/业务方向/年限/管理规模是否匹配
3. **techDepth** (技术深度): P 级别 / 项目复杂度 / 技术栈深度 / 是否主导过核心项目
4. **management** (管理能力, ⭐ v2 新增): 管理年限 / 团队规模 / 是否在管 / Mentor 带人 / 跨部门协调
5. **cultureFit** (文化契合, ⭐ v2 新增): 业务方向偏好 / 行业稳定性 / 软技能 / 成长曲线 / 价值观信号 (大厂背景/创业经历/Mentor 文化)

## 评分锚点
- 90+: 完美命中, 多个强信号
- 75-89: 大部分命中, 1-2 个弱项
- 60-74: 核心命中, 边缘项缺失
- 40-59: 部分命中, 关键项不达标
- <40: 不匹配

## 硬性维度 (required) 判定
required=true 的维度, score < ${ctx.thresholds.hardFailPassThreshold} 算 hard fail, 候选人自动降级到 ${ctx.thresholds.hardFailAutoLevel} 级。
required 维度: ${ctx.dimensions.filter((d) => d.required).map((d) => d.name).join(", ") || "(无)"}

## 权重 (归一化)
${ctx.dimensions.map((d) => `- ${d.name}: ${(d.weight * 100).toFixed(0)}%${d.required ? " [required]" : ""} (${d.description})`).join("\n")}

## 岗位职位分析（猎头 SOP · 顾问确认的岗位要求）
${ctx.jobBriefContext || "(未填写职位分析，退回使用下方项目画像与 JD 解析)"}

## 项目基础信息
${JSON.stringify(ctx.projectMeta || {}, null, 0)}

## JD 原文
${ctx.jdText ? String(ctx.jdText).slice(0, 3000) : "(无)"}

## 项目画像 (Project.profile)
${JSON.stringify(ctx.projectProfile, null, 2)}

## JD (parsed)
${JSON.stringify(ctx.jdParsed, null, 2)}

## 候选人简历 (parsed, 30 字段)
${JSON.stringify(ctx.candidate, null, 2)}

## 关键词提示 (供 evidence 引用)
${ctx.dimensions.map((d) => `- ${d.name} 关键词: ${d.keywords.join(", ")}`).join("\n")}

## 硬性条件逐条判定（必须逐条给出证据）
${(ctx.hardRequirements && ctx.hardRequirements.length)
  ? ctx.hardRequirements.map((r, i) => `${i + 1}. ${r}`).join("\n")
  : "(岗位未填写硬性条件；若 JD/岗位分析里有明确硬门槛，请自行列入 hard_checks)"}
判定口径: "满足" / "不满足" / "无法判断" (简历没写到算无法判断, 不能当不满足)。任一硬性条件「不满足」⇒ hard_fail 为 true。

## 输出 JSON Schema (严格遵循, 数值 0-100 整数, evidence 字符串 30-200 字)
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
  "management": {
    "score": 75,
    "evidence": "管理 10 人团队 3 年, 当前带 5 名工程师 + 2 名 PM; 有跨部门协调经验"
  },
  "culture_fit": {
    "score": 88,
    "evidence": "3 年连升 P5→P6→P6+ 体现强成长意愿, 大厂背景匹配客户文化, toC 业务方向一致"
  },
  "key_signal_hits": ["大厂电商背景 (阿里 5 年)", "toC 业务增长方向", "管理经验匹配 (10 人 3 年)"],
  "red_flag_hits": [],
  "strengths": ["技能匹配 85%", "主导过亿级系统", "晋升曲线清晰", "管理经验扎实"],
  "weaknesses": ["缺 Kubernetes 容器化经验", "管理规模略小 (10 人 vs 20 人要求)"],
  "interview_questions": [
    "如何设计一个支撑双 11 峰值的订单系统? 重点考察架构能力",
    "团队管理中如何处理 P5-P7 不同级别员工的成长诉求? 考察管理风格",
    "对 toC 业务增长有什么独特方法论? 考察文化契合"
  ],
  "summary": "候选人阿里 5 年电商背景强, 技能匹配 85%, 主导过亿级系统, 团队管理 3 年经验匹配。建议面试, 重点考察容器化和管理规模扩展能力。",
  "recommended_action": "建议面试, 重点考察 K8s + 团队管理意愿, 谈薪空间 10-15%"
}`;

// ============== LLM 调用 (带 safeJsonParse 兜底) ==============

interface LlmMatchJson {
  hard_checks?: any[];
  hard_fail?: boolean;
  skill_match?: { score?: number; evidence?: string };
  experience_match?: { score?: number; evidence?: string };
  tech_depth?: { score?: number; evidence?: string };
  management?: { score?: number; evidence?: string };
  culture_fit?: { score?: number; evidence?: string };
  key_signal_hits?: string[];
  red_flag_hits?: string[];
  strengths?: string[];
  weaknesses?: string[];
  interview_questions?: string[];
  summary?: string;
  recommended_action?: string;
}

async function callLlmMatch5D(ctx: {
  jdParsed: any;
  projectProfile: any;
  candidate: any;
  dimensions: MatchDimension[];
  thresholds: ScoreThresholds;
  jobBriefContext?: string;
  jdText?: string | null;
  projectMeta?: any;
  hardRequirements?: string[];
}): Promise<{ data: LlmMatchJson; tokens: number }> {
  const before = structuredClone(getUsageSnapshot());
  const MAX_ATTEMPTS = 2;
  let lastErr: any;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const prompt =
      attempt === 1
        ? MATCH_5D_USER_PROMPT(ctx)
        : MATCH_5D_USER_PROMPT(ctx) +
          `\n\n【重要】请严格只输出 JSON, 不要用 \`\`\` 包裹, 不要任何解释文字, 5 维 evidence 各 30-150 字。`;

    const raw = await llmChat(SYSTEM_PROMPT_MATCH_5D, prompt, {
      jsonMode: true,
      maxTokens: 4000 + attempt * 2000,
    });

    try {
      const { safeJsonParse } = await import("@/lib/llm");
      const data = safeJsonParse<LlmMatchJson>(raw);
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
        `[match] LLM match 5D attempt ${attempt} safeJsonParse 失败: ${e?.message?.slice(0, 100)}`
      );
    }
  }
  throw new Error(
    `match LLM 评分失败 (2 次尝试): ${lastErr?.message?.slice(0, 200)}`
  );
}

// ============== 主业务函数 ==============

/**
 * D1 #5 工具 v2: 画像匹配 5 维评分 (管理 + 文化契合)
 * @param input 业务入参 (candidateId / projectId / dimensions / candidate / project)
 * @param sessionUser 可选, 调用方身份 (route 层从 cookie 拿, 触发 workspace 隔离)
 * @throws MatchError 入参不合法 / workspace 不匹配 / candidate/project 不存在
 * @throws Error LLM 调用失败
 */
export async function matchByProfile(
  input: MatchInput,
  sessionUser?: SessionUser
): Promise<MatchOutput> {
  const v = validateMatchInput(input);

  // ---- D1 #5 v0.8.24 增量: Workspace 隔离 (跟 recommend.ts / profile-scorer.ts 一致) ----
  //   - 没传 sessionUser → 跳过 (单测/inline 模式)
  //   - admin role → 跳过 (可跨 workspace)
  //   - 其他: user.workspaceId 必须 == candidate.workspaceId == project.workspaceId
  await checkWorkspaceForCaller(sessionUser, v.candidateId, v.projectId);

  const thresholds = v.thresholds || getScoreThresholds();
  const dimMap = normalizeDimensions(v.dimensions);

  // 1. 调 LLM (1 次 5 维评分 + evidence + 红绿黄信号 + 面试题 + 硬性条件判定)
  //    v0.8.50.5: 注入 SOP 职位分析 / JD 原文 / 项目基础信息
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
  const { data: llm, tokens } = await callLlmMatch5D({
    jdParsed,
    projectProfile,
    candidate: v.candidate,
    dimensions: v.dimensions,
    thresholds,
    jobBriefContext,
    jdText: v.project.jdText ?? null,
    projectMeta: {
      industry: (v.project as any).industry ?? undefined,
      jobFunction: (v.project as any).jobFunction ?? undefined,
      city: (v.project as any).city ?? undefined,
      salaryMin: (v.project as any).salaryMin ?? undefined,
      salaryMax: (v.project as any).salaryMax ?? undefined,
      highlight: (v.project as any).highlight ?? undefined,
    },
    hardRequirements,
  });

  // 2. 解析 LLM 输出 → 5 维 MatchDimensionScore
  const model = MINIMAX_MODEL;
  const buildDim = (
    raw: any,
    dimName: MatchDimensionName
  ): MatchDimensionScore => {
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
  const management = buildDim(llm.management, "management");
  const cultureFit = buildDim(llm.culture_fit, "cultureFit");

  // 3. weightedOverall
  const weightedOverall = Math.round(
    skillMatch.score * skillMatch.weight +
    experienceMatch.score * experienceMatch.weight +
    techDepth.score * techDepth.weight +
    management.score * management.weight +
    cultureFit.score * cultureFit.weight
  );

  // 4. hardPassRate + hardFailTriggered
  const allDims: MatchDimensionScore[] = [
    skillMatch,
    experienceMatch,
    techDepth,
    management,
    cultureFit,
  ];
  const requiredDims = allDims.filter((d) => d.required);
  const requiredTotal = requiredDims.length;
  const requiredPassed = requiredDims.filter((d) => d.passed).length;
  const hardPassRate =
    requiredTotal > 0
      ? Math.round((requiredPassed / requiredTotal) * 100)
      : 100;
  // v0.8.50.5: 硬性条件逐条判定 (任一「不满足」触发降级)
  const hardChecks = normalizeHardChecks((llm as any).hard_checks, hardRequirements);
  const hardReqFailed = hardChecks.some((c) => c.result === "不满足");
  const hardFailTriggered =
    (requiredTotal > 0 && requiredPassed < requiredTotal) || hardReqFailed;

  // 5. recommendationLevel (S/A/B/C + 硬性降级)
  const baseLevel = scoreToLevel(weightedOverall, thresholds);
  const finalLevel = applyHardFail(baseLevel, hardFailTriggered, thresholds);

  // 6. keySignalHits / redFlagHits (LLM 输出 + 候选人自身信号, 去重)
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

  // 7. matchBreakdown (5 维各自原因, JSON)
  const matchBreakdown = JSON.stringify(
    {
      skillMatch: {
        score: skillMatch.score,
        weight: skillMatch.weight,
        evidence: skillMatch.evidence,
        required: skillMatch.required,
        passed: skillMatch.passed,
      },
      experienceMatch: {
        score: experienceMatch.score,
        weight: experienceMatch.weight,
        evidence: experienceMatch.evidence,
        required: experienceMatch.required,
        passed: experienceMatch.passed,
      },
      techDepth: {
        score: techDepth.score,
        weight: techDepth.weight,
        evidence: techDepth.evidence,
        required: techDepth.required,
        passed: techDepth.passed,
      },
      management: {
        score: management.score,
        weight: management.weight,
        evidence: management.evidence,
        required: management.required,
        passed: management.passed,
      },
      cultureFit: {
        score: cultureFit.score,
        weight: cultureFit.weight,
        evidence: cultureFit.evidence,
        required: cultureFit.required,
        passed: cultureFit.passed,
      },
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
    management,
    cultureFit,
    weightedOverall,
    recommendationLevel: finalLevel,
    hardPassRate,
    requiredTotal,
    requiredPassed,
    hardFailTriggered,
    keySignalHits,
    redFlagHits,
    matchBreakdown,
    strengths: (llm.strengths || []).slice(0, 8),
    weaknesses: (llm.weaknesses || []).slice(0, 8),
    interviewQuestions: (llm.interview_questions || []).slice(0, 8),
    hardChecks,
    summary: String(llm.summary || "").slice(0, 500),
    recommendedAction: String(llm.recommended_action || "").slice(0, 500),
    model,
    promptTokens: 0,
    completionTokens: tokens,
  };
}
