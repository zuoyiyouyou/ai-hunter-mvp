// AI Hunter · D1 工具 #6 v2 升级: Offer 决策评估 (基于已收到的 offer 数字)
// 区别于 offer-advisor.ts (从期望/预算推 offer 数字), 本工具反向工作:
//   入参: candidateId + projectId + proposedSalary (客户/候选人拿到的 offer)
//   出参: 评估 + 薪资建议 + 市场行情 + 风险点 + 谈判策略
//
// 设计:
//   - proposedSalary (必填) 是工具核心,单位"万元/年" (与 offer-advisor 一致)
//   - candidateExpectation / clientBudget 可从 DB 兜底, 也可由调用方传
//   - LLM 1 次调用 → evaluation + salaryAdvice + marketInsight + risks + negotiationStrategy
//   - verdict 5 档: severely_low / low / fair / high / severely_high (按 proposed - 期望 划分)
//
// 数据流:
//   1) validateInput 校验
//   2) 准备 candidate / project 上下文 (从 DB 查兜底)
//   3) LLM 1 次调用 (jsonMode + safeJsonParse)
//   4) 后处理: 数值范围 + 风险归一化 + 5 档 verdict
//   5) 返回 OfferDecisionAdvice
//
// 复用: 复用 llmChat + safeJsonParse + getUsageSnapshot (不修改 src/lib/llm.ts)

import { MINIMAX_MODEL } from "@/lib/llm-model";
import { assertWorkspaceByObjectIds } from "@/lib/workspace-guard";
import { llmChat, safeJsonParse, getUsageSnapshot } from "@/lib/llm";
import { prisma } from "@/lib/prisma";

// ============== Session user 类型 (D1 #6 v0.8.26 增量, 跟 recommend.ts / profile-scorer.ts / offer-advisor.ts 一致) ==============

/** 调用方身份 (route 层从 cookie 拿, 业务层做 workspace 隔离) */
export interface SessionUser {
  id: string;
  role: string;
  name?: string;
}

// ============== 类型定义 ==============

/** 单个其他 offer (跟 offer-advisor 兼容) */
export interface CompetingOffer {
  company: string;
  position: string;
  /** 月薪 (元) */
  baseSalary: number;
  /** 年包 (元) - 可选 */
  totalComp?: number;
  /** 期权描述, 如 "0.5% / 4 年 vest" */
  equity?: string;
  /** 入职日期 ISO */
  startDate?: string;
  status: "negotiating" | "verbal" | "signed";
}

/** 候选人态度: eager(想进) / neutral(观望) / shopping(有其他在手) */
export type CandidateStance = "eager" | "neutral" | "shopping";

/** 客户预算弹性: rigid(不动) / flexible(可谈) */
export type ClientFlexibility = "rigid" | "flexible";

/** 5 档评估结果 */
export type Verdict = "severely_low" | "low" | "fair" | "high" | "severely_high";

/** 风险类型 */
export type RiskType =
  | "salary_gap"
  | "competing_offer"
  | "candidate_eager"
  | "client_rigid"
  | "market_low"
  | "communication"
  | "deadline_pressure";

/** 严重度 */
export type Severity = "low" | "medium" | "high";

/** 风险点 */
export interface OfferRisk {
  type: RiskType;
  severity: Severity;
  description: string;
  mitigation: string;
}

/** 评估 (5 档 + 数值 + 摘要) */
export interface OfferEvaluation {
  verdict: Verdict;
  /** proposed - candidate.expectation (万, 正=超出期望, 负=低于期望) */
  salaryGap: number;
  /** proposed - client.budget (万, 正=超出预算, 负=低于预算) */
  budgetGap: number;
  /** 1-2 句评估 */
  summary: string;
}

/** 薪资建议 */
export interface SalaryAdvice {
  /** 建议反报价 (万) — 仅在 proposed 偏低时有意义 */
  counterOffer: number;
  /** 议价区间 [min, max] (万) */
  range: { min: number; max: number };
  /** 为什么是这个数 (≤ 200 字) */
  reasoning: string;
}

/** 市场行情 (LLM 行业知识推理, 不接外部数据源) */
export interface MarketInsight {
  /** 行业 / 职能定位 (如 "互联网/后端架构师") */
  category: string;
  /** 行业薪资中位数 (万, LLM 估算) */
  marketMedian: number;
  /** 行业 P25-P75 区间 (万) */
  marketRange: [number, number];
  /** 候选人在市场中的位置 */
  marketPosition: "below_p25" | "p25_p50" | "p50_p75" | "above_p75";
  /** 1 句对比说明, ≤ 150 字 */
  comparison: string;
}

/** 谈判策略 */
export interface NegotiationStrategy {
  /** 第一句话 (开场) */
  openingLine: string;
  /** 关键论据 (3-5 条) */
  keyPoints: string[];
  /** 可让步点 (签字奖金/股权/WFH 等, 2-4 条) */
  concessions: string[];
  /** 红线 (1-3 条, 不能让的) */
  redLines: string[];
  /** 推进时间表 (如 "1 周内必须答复") */
  timeline: string;
}

/** 完整决策包 */
export interface OfferDecisionAdvice {
  // ① 评估
  evaluation: OfferEvaluation;

  // ② 薪资建议
  salaryAdvice: SalaryAdvice;

  // ③ 市场行情
  marketInsight: MarketInsight;

  // ④ 风险点
  risks: OfferRisk[];

  // ⑤ 谈判策略
  negotiationStrategy: NegotiationStrategy;

  // 元数据
  candidateName: string;
  projectTitle: string;
  proposedSalary: number; // 万
  candidateExpectation: number | null; // 万
  clientBudget: number | null; // 万
  model: string;
  promptTokens: number;
  completionTokens: number;
}

/** 业务函数入参 */
export interface DecideOfferInput {
  candidateId: string;
  projectId: string;

  /** 客户/候选人拿到的 offer 数字 (万元/年), 必填 */
  proposedSalary: number;

  // 上下文 (可由调用方传, 也可从 DB 兜底)
  candidateExpectation?: number | null; // 万
  clientBudget?: number | null; // 万
  otherOffers?: CompetingOffer[]; // 候选人其他在手 offer
  candidateStance?: CandidateStance;
  clientFlexibility?: ClientFlexibility;
  clientContext?: string | null;

  // 从 DB 查到的 candidate (供 LLM 上下文, 类似 offer-advisor 的 AdviseOfferInput)
  candidate?: {
    id: string;
    name: string;
    expectedSalary: number | null;
    currentLevel: string | null;
    currentCompany: string | null;
    totalWorkYears: number | null;
    currentPosition?: string | null;
    skills?: string[];
  };
  // 从 DB 查到的 project
  project?: {
    id: string;
    title: string;
    budget: number | null;
    jdParsed?: any;
  };
}

// ============== 错误类 ==============

export class OfferDecisionError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status: number = 400) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = "OfferDecisionError";
  }
}

// ============== 入参校验 ==============

export function validateInput(input: any): {
  candidateId: string;
  projectId: string;
  proposedSalary: number;
  otherOffers: CompetingOffer[];
  candidateExpectation: number | null;
  clientBudget: number | null;
  candidateStance: CandidateStance;
  clientFlexibility: ClientFlexibility;
  clientContext: string | null;
} {
  if (!input || typeof input !== "object") {
    throw new OfferDecisionError("invalid_input", "请求体必须为 JSON 对象");
  }
  const candidateId = String(input.candidateId || "").trim();
  if (!candidateId) {
    throw new OfferDecisionError("missing_candidate_id", "candidateId 必填", 400);
  }
  const projectId = String(input.projectId || "").trim();
  if (!projectId) {
    throw new OfferDecisionError("missing_project_id", "projectId 必填", 400);
  }

  // proposedSalary 必填, > 0, 数字
  const proposedSalary = Number(input.proposedSalary);
  if (!Number.isFinite(proposedSalary) || proposedSalary <= 0) {
    throw new OfferDecisionError(
      "invalid_proposed_salary",
      `proposedSalary 必填且为 > 0 的数字 (单位:万元/年), 实际 ${JSON.stringify(input.proposedSalary)}`,
      400
    );
  }
  if (proposedSalary > 10000) {
    throw new OfferDecisionError(
      "unreasonable_proposed_salary",
      `proposedSalary 异常大 (${proposedSalary}万), 请确认单位是否正确 (应为"万元/年", 不是"元/月")`,
      400
    );
  }

  // 可选: candidateExpectation
  let candidateExpectation: number | null = null;
  if (input.candidateExpectation != null) {
    const n = Number(input.candidateExpectation);
    if (!Number.isFinite(n) || n <= 0) {
      throw new OfferDecisionError(
        "invalid_candidate_expectation",
        `candidateExpectation 必须为 > 0 的数字, 实际 ${JSON.stringify(input.candidateExpectation)}`,
        400
      );
    }
    candidateExpectation = Number(n.toFixed(2));
  }

  // 可选: clientBudget
  let clientBudget: number | null = null;
  if (input.clientBudget != null) {
    const n = Number(input.clientBudget);
    if (!Number.isFinite(n) || n <= 0) {
      throw new OfferDecisionError(
        "invalid_client_budget",
        `clientBudget 必须为 > 0 的数字, 实际 ${JSON.stringify(input.clientBudget)}`,
        400
      );
    }
    clientBudget = Number(n.toFixed(2));
  }

  // 可选: otherOffers
  let otherOffers: CompetingOffer[] = [];
  if (input.otherOffers !== undefined && input.otherOffers !== null) {
    if (!Array.isArray(input.otherOffers)) {
      throw new OfferDecisionError("invalid_other_offers", "otherOffers 必须是数组", 400);
    }
    otherOffers = input.otherOffers.map((o: any, i: number) => {
      if (!o || typeof o !== "object") {
        throw new OfferDecisionError("invalid_other_offer", `otherOffers[${i}] 不是对象`, 400);
      }
      const baseSalary = Number(o.baseSalary);
      if (!Number.isFinite(baseSalary) || baseSalary <= 0) {
        throw new OfferDecisionError(
          "invalid_other_offer",
          `otherOffers[${i}].baseSalary 必须是 > 0 的数字 (元)`,
          400
        );
      }
      const status = String(o.status || "").trim();
      if (!["negotiating", "verbal", "signed"].includes(status)) {
        throw new OfferDecisionError(
          "invalid_other_offer",
          `otherOffers[${i}].status 必须是 negotiating|verbal|signed, 实际 "${status}"`,
          400
        );
      }
      return {
        company: String(o.company || "").trim() || `竞对公司 ${i + 1}`,
        position: String(o.position || "").trim(),
        baseSalary,
        totalComp: o.totalComp != null ? Number(o.totalComp) : undefined,
        equity: o.equity ? String(o.equity) : undefined,
        startDate: o.startDate ? String(o.startDate) : undefined,
        status: status as CompetingOffer["status"],
      };
    });
  }

  // 可选: candidateStance
  let candidateStance: CandidateStance = "neutral";
  if (input.candidateStance != null) {
    const s = String(input.candidateStance).trim();
    if (!["eager", "neutral", "shopping"].includes(s)) {
      throw new OfferDecisionError(
        "invalid_candidate_stance",
        `candidateStance 必须是 eager|neutral|shopping, 实际 "${s}"`,
        400
      );
    }
    candidateStance = s as CandidateStance;
  }

  // 可选: clientFlexibility
  let clientFlexibility: ClientFlexibility = "flexible";
  if (input.clientFlexibility != null) {
    const s = String(input.clientFlexibility).trim();
    if (!["rigid", "flexible"].includes(s)) {
      throw new OfferDecisionError(
        "invalid_client_flexibility",
        `clientFlexibility 必须是 rigid|flexible, 实际 "${s}"`,
        400
      );
    }
    clientFlexibility = s as ClientFlexibility;
  }

  // 可选: clientContext
  const clientContext = input.clientContext
    ? String(input.clientContext).trim().slice(0, 500)
    : null;

  return {
    candidateId,
    projectId,
    proposedSalary: Number(proposedSalary.toFixed(2)),
    otherOffers,
    candidateExpectation,
    clientBudget,
    candidateStance,
    clientFlexibility,
    clientContext,
  };
}

// ============== LLM Prompt ==============

const SYSTEM_PROMPT_OFFER_DECISION = `你是一位资深猎头顾问,擅长 Offer 评估与谈判策略。
客户/候选人已经拿到一个 offer 数字,你的任务是: 评估 offer 合理性,给出反报价建议,分析市场行情,识别风险点,制定谈判策略。
请严格按 JSON Schema 输出,不要输出 JSON 之外的任何文字,不要用 \`\`\` 包裹。
所有金额字段 (counter_offer / range.min / range.max / market_median / market_range) 单位都是"万元/年"。
所有说明/策略字段用中文,简洁专业, ≤ 200 字。`;

interface LlmOfferDecisionJson {
  verdict?: Verdict;
  salary_gap?: number;
  budget_gap?: number;
  evaluation_summary?: string;

  counter_offer?: number;
  range_min?: number;
  range_max?: number;
  salary_reasoning?: string;

  market_category?: string;
  market_median?: number;
  market_range_low?: number;
  market_range_high?: number;
  market_position?: "below_p25" | "p25_p50" | "p50_p75" | "above_p75";
  market_comparison?: string;

  risks?: Array<{
    type?: RiskType;
    severity?: Severity;
    description?: string;
    mitigation?: string;
  }>;

  opening_line?: string;
  key_points?: string[];
  concessions?: string[];
  red_lines?: string[];
  timeline?: string;
}

const OFFER_DECISION_USER_PROMPT = (ctx: {
  proposedSalary: number; // 万
  candidateName: string;
  candidateLevel: string | null;
  candidateCompany: string | null;
  candidateYears: number | null;
  candidateSkills: string[];
  candidateExpectation: number | null; // 万
  projectTitle: string;
  clientBudget: number | null; // 万
  otherOffers: CompetingOffer[];
  candidateStance: CandidateStance;
  clientFlexibility: ClientFlexibility;
  clientContext: string | null;
  industryContext: string;
}) => `
## 任务
评估【已拿到的 offer 数字】的合理性,产出: 5 档评估 + 反报价建议 + 市场行情 + 风险点 + 谈判策略。

## 核心: 拿到的 Offer
- **proposed_salary**: **${ctx.proposedSalary} 万/年** (本工具唯一核心输入,围绕它做评估)
${ctx.candidateExpectation != null ? `- 候选人期望: ${ctx.candidateExpectation} 万/年 (从 DB 取,单位:万) → proposed 相对期望 = ${(ctx.proposedSalary - ctx.candidateExpectation).toFixed(1)} 万` : "- 候选人期望: 未知 (从 DB 未取到)"}
${ctx.clientBudget != null ? `- 客户预算: ${ctx.clientBudget} 万/年 (从 DB 取,单位:万) → proposed 相对预算 = ${(ctx.proposedSalary - ctx.clientBudget).toFixed(1)} 万` : "- 客户预算: 未知 (从 DB 未取到)"}

## 候选人
- 姓名: ${ctx.candidateName}
- 级别: ${ctx.candidateLevel || "未知"}
- 现公司: ${ctx.candidateCompany || "未知"}
- 工作年限: ${ctx.candidateYears != null ? ctx.candidateYears + " 年" : "未知"}
- 关键技能: ${ctx.candidateSkills.length > 0 ? ctx.candidateSkills.slice(0, 8).join("/") : "未知"}

## 客户项目
- 岗位: ${ctx.projectTitle}
- 行业背景: ${ctx.industryContext}
- 客户预算弹性: ${ctx.clientFlexibility === "rigid" ? "刚性 (不动)" : "可谈 (有空间)"}

## 候选人其他在手 Offer (v1 关键差异化, 影响竞争压力)
${ctx.otherOffers.length === 0 ? "(无)" : ctx.otherOffers.map((o, i) => {
  const w = o.baseSalary * 12 / 10000;
  return `### Offer ${i + 1}: ${o.company}
- 职位: ${o.position || "未填"}
- 月薪: ${o.baseSalary} 元 (年包约 ${w.toFixed(1)} 万)${o.totalComp ? `, totalComp ${o.totalComp} 元` : ""}${o.equity ? `, 期权: ${o.equity}` : ""}
- 状态: ${o.status} ${o.status === "signed" ? "(已签, 难挽回)" : o.status === "verbal" ? "(口头, 可竞争)" : "(谈判中)"}${o.startDate ? ` · 入职: ${o.startDate}` : ""}`;
}).join("\n\n")}

## 候选人态度
- ${ctx.candidateStance === "eager" ? "**eager (想进)** — 谈判压力小, 可压价" : ctx.candidateStance === "shopping" ? "**shopping (有其他在手)** — 谈判压力大, 需提高" : "**neutral (观望)** — 需看 offer 诚意"}

## 客户特殊考虑
${ctx.clientContext || "(无)"}

## 输出要求 (按 JSON Schema 严格输出)

### ① 评估 (verdict 5 档)
- **verdict**: proposed 相对候选人期望的位置:
  - "severely_low" (proposed < 期望 70%) — 严重低于市场
  - "low" (期望 70%-90%) — 偏低, 候选人难接
  - "fair" (期望 90%-110%) — 合理区间, 谈判空间小
  - "high" (期望 110%-130%) — 偏高, 候选人可能秒接
  - "severely_high" (proposed > 期望 130%) — 严重偏高, 客户 ROI 风险
- **salary_gap**: proposed - candidate.expectation (万, 数字)
- **budget_gap**: proposed - client.budget (万, 数字; 不知道填 0)
- **evaluation_summary**: 1-2 句评估, 如 "proposed 45万 接近期望 50万, fair 区间, 候选人态度 neutral, 谈判空间 ±3万"

### ② 薪资建议
- **counter_offer**: 建议反报价 (万). 原则:
  - proposed fair (90-110%): counter = proposed × 1.05 (小幅试水)
  - proposed low: counter = expected + 5% (力争)
  - proposed high: counter = proposed (接受, 不再加)
  - proposed severely_low: counter = expected (强烈反对)
- **range_min / range_max**: 议价区间 (万), 覆盖 counter ±3-5万
- **salary_reasoning**: 为什么是这个数, ≤ 100 字

### ③ 市场行情 (基于你对中国互联网行业的知识, 不接外部数据源)
- **market_category**: "互联网/<职能>/<级别>" (如 "互联网/后端架构师/P7")
- **market_median**: 行业 50 分位薪资 (万)
- **market_range_low / high**: P25 / P75 (万)
- **market_position**: proposed 在行业中的位置
  - "below_p25" (< P25) / "p25_p50" / "p50_p75" / "above_p75" (> P75)
- **market_comparison**: 1 句对比, 如 "proposed 45万 高于行业中位数 40万 12.5%, 处于 P50-P75, 候选人会秒接"

### ④ 风险点 (3-5 个, type + severity + description + mitigation)
type 限定: "salary_gap" / "competing_offer" / "candidate_eager" / "client_rigid" / "market_low" / "communication" / "deadline_pressure"
- **salary_gap**: proposed 与期望差距过大
- **competing_offer**: 候选人有竞对 offer
- **candidate_eager**: 候选人态度 eager, 顾问可能压价过度
- **client_rigid**: 客户预算刚性, 议价空间小
- **market_low**: 远低于市场水平
- **communication**: 沟通风险
- **deadline_pressure**: 时间紧
severity: "low" / "medium" / "high"

### ⑤ 谈判策略
- **opening_line**: 第一句话 (开场白), 顾问可直接复用
- **key_points**: 3-5 条关键论据, 如 ["候选人字节 P7 5年, 主导过 3 个亿级 QPS 系统", "技术深度 S 级, 匹配 92%"]
- **concessions**: 2-4 条可让步点, 如 ["签字奖金 5万", "加速晋升承诺", "弹性 WFH 2 天/周"]
- **red_lines**: 1-3 条红线, 如 ["年薪不低于 50万", "不接受 P6 降级"]
- **timeline**: 推进时间表, 如 "客户需 1 周内答复, 候选人需 2 周内决定"

## 输出 JSON Schema
{
  "verdict": "fair",
  "salary_gap": -5,
  "budget_gap": 5,
  "evaluation_summary": "proposed 45万 接近期望 50万, fair 区间, 候选人态度 neutral, 谈判空间 ±3万",
  "counter_offer": 47.0,
  "range_min": 42.0,
  "range_max": 50.0,
  "salary_reasoning": "在 proposed 45万 基础上小幅试水 +2万, 给双方议价空间",
  "market_category": "互联网/后端架构师/P7",
  "market_median": 55.0,
  "market_range_low": 45.0,
  "market_range_high": 70.0,
  "market_position": "p25_p50",
  "market_comparison": "proposed 45万 低于行业中位数 55万 18%, 处于 P25-P50 区间, 候选人可能难接",
  "risks": [
    {
      "type": "salary_gap",
      "severity": "medium",
      "description": "proposed 45万 低于期望 50万 10%, 候选人态度 neutral, 难秒接",
      "mitigation": "用签字奖金 3万 + 弹性 WFH 补偿, 把总价值拉到 50万等值"
    },
    {
      "type": "competing_offer",
      "severity": "high",
      "description": "候选人已有 1 个 signed offer (字节 55万), 议价空间被压",
      "mitigation": "突出客户业务 + 团队 + 长期发展, 用 1 个月到岗 + 签字奖金 5万 抢人"
    }
  ],
  "opening_line": "感谢客户/候选人对候选人的认可,基于候选人 X 经验 + 行业薪资,目前 offer 45万 我们觉得有优化空间...",
  "key_points": [
    "候选人字节 P7 5年, 主导过 3 个亿级 QPS 系统",
    "技术深度 S 级, 与岗位匹配 92%",
    "已有字节 signed offer 55万, 客户需有诚意",
    "客户业务扩张期, 候选人能立即到岗"
  ],
  "concessions": [
    "签字奖金 5万 (分 6 个月发放)",
    "加速 6 个月晋升承诺",
    "弹性 WFH 2 天/周",
    "股票期权 (按 P7 标准)"
  ],
  "red_lines": [
    "年薪不低于 45万 (客户 ROI 边界)",
    "不接受 P6 降级"
  ],
  "timeline": "客户需 1 周内答复, 候选人需 2 周内决定, 整体推进时间 2 周"
}`;

// ============== LLM 调用 (带 safeJsonParse 兜底) ==============

async function callLlmOfferDecision(ctx: {
  proposedSalary: number;
  candidateName: string;
  candidateLevel: string | null;
  candidateCompany: string | null;
  candidateYears: number | null;
  candidateSkills: string[];
  candidateExpectation: number | null;
  projectTitle: string;
  clientBudget: number | null;
  otherOffers: CompetingOffer[];
  candidateStance: CandidateStance;
  clientFlexibility: ClientFlexibility;
  clientContext: string | null;
  industryContext: string;
}): Promise<{ data: LlmOfferDecisionJson; tokens: number }> {
  const before = structuredClone(getUsageSnapshot());
  const MAX_ATTEMPTS = 2;
  let lastErr: any;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const prompt =
      attempt === 1
        ? OFFER_DECISION_USER_PROMPT(ctx)
        : OFFER_DECISION_USER_PROMPT(ctx) +
          `\n\n【重试 - 严格 JSON】请严格只输出 JSON,不要用 \`\`\` 包裹,数字字段必须是 number (不要写成字符串 "50"),所有中文短语字段 ≤ 200 字。`;

    const raw = await llmChat(SYSTEM_PROMPT_OFFER_DECISION, prompt, {
      jsonMode: true,
      temperature: 0.3,
      maxTokens: 4000 + attempt * 1000,
    });

    try {
      const data = safeJsonParse<LlmOfferDecisionJson>(raw);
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
        `[offer-decision] safeJsonParse 失败 (attempt ${attempt}/${MAX_ATTEMPTS}, raw length=${raw.length}): ${e?.message?.slice(0, 200)}`
      );
    }
  }
  throw new Error(
    `offer-decision LLM 调用失败 (${MAX_ATTEMPTS} 次尝试): ${lastErr?.message?.slice(0, 200)}`
  );
}

// ============== 行业背景推断 (跟 offer-advisor 一致) ==============

function inferIndustryContext(jdParsed: any): string {
  if (!jdParsed || typeof jdParsed !== "object") return "通用";
  const parts: string[] = [];
  if (jdParsed.experience_level) {
    parts.push(String(jdParsed.experience_level));
  }
  if (Array.isArray(jdParsed.skills_required) && jdParsed.skills_required.length > 0) {
    parts.push(`核心技能: ${jdParsed.skills_required.slice(0, 5).join("/")}`);
  }
  if (Array.isArray(jdParsed.industry) && jdParsed.industry.length > 0) {
    parts.push(`行业: ${jdParsed.industry.join("/")}`);
  }
  return parts.length > 0 ? parts.join(" · ") : "通用技术岗";
}

// ============== 后处理: 5 档 verdict 判定 (LLM 输出兜底) ==============

function judgeVerdict(proposed: number, expectation: number | null): Verdict {
  if (expectation == null || expectation <= 0) {
    return "fair"; // 无期望数据, 兜底
  }
  const ratio = proposed / expectation;
  if (ratio < 0.7) return "severely_low";
  if (ratio < 0.9) return "low";
  if (ratio <= 1.1) return "fair";
  if (ratio <= 1.3) return "high";
  return "severely_high";
}

function judgeMarketPosition(proposed: number, marketLow: number, marketHigh: number): "below_p25" | "p25_p50" | "p50_p75" | "above_p75" {
  if (marketLow <= 0 || marketHigh <= 0 || marketHigh <= marketLow) {
    return "p25_p50"; // 兜底
  }
  const range = marketHigh - marketLow;
  if (proposed < marketLow) return "below_p25";
  if (proposed < marketLow + range * 0.5) return "p25_p50";
  if (proposed < marketHigh) return "p50_p75";
  return "above_p75";
}

// ============== 数值范围校验 ==============

function clampWan(v: any, fallback: number, min: number = 1, max: number = 1000): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Number(Math.max(min, Math.min(max, n)).toFixed(2));
}

function clampProb(v: any, fallback: number, min: number = 0, max: number = 1): number {
  // 这里不直接用, 留给将来扩展 (offer-decision 的 joinProb 走的是 verdict)
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Number(Math.max(min, Math.min(max, n)).toFixed(3));
}

function dedupStrings(arr: any, limit: number = 8): string[] {
  if (!Array.isArray(arr)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of arr) {
    const s = String(x || "").trim().slice(0, 200);
    if (s && !seen.has(s)) {
      seen.add(s);
      out.push(s);
      if (out.length >= limit) break;
    }
  }
  return out;
}

const VALID_VERDICTS: Verdict[] = ["severely_low", "low", "fair", "high", "severely_high"];
const VALID_RISK_TYPES: RiskType[] = [
  "salary_gap",
  "competing_offer",
  "candidate_eager",
  "client_rigid",
  "market_low",
  "communication",
  "deadline_pressure",
];
const VALID_SEVERITIES: Severity[] = ["low", "medium", "high"];
const VALID_MARKET_POSITIONS: Array<"below_p25" | "p25_p50" | "p50_p75" | "above_p75"> = [
  "below_p25",
  "p25_p50",
  "p50_p75",
  "above_p75",
];

// ============== 主业务函数 ==============

/**
 * D1 #6 v0.8.26 增量: workspace 隔离 (跟 src/lib/recommend.ts / profile-scorer.ts / offer-advisor.ts checkWorkspaceForCaller 行为一致)
 *   - admin 例外 (可跨 workspace, 后台管理)
 *   - 其他角色: user.workspaceId 必须 == candidate.workspaceId (或 project.workspaceId)
 *   - 没传 sessionUser 时跳过 (单测/inline 模式)
 *
 * @throws OfferDecisionError workspace_forbidden (403) | workspace_mismatch (403) | candidate/project_not_found (404)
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
    (code, message, status) => new OfferDecisionError(code, message, status),
  );
}

/**
 * D1 工具 #6 v2: Offer 决策评估 (基于已收到的 offer 数字)
 * @param input 业务入参 (candidateId / projectId / proposedSalary + 已查好的 candidate/project)
 * @param sessionUser 可选, 调用方身份 (route 层从 cookie 拿, 触发 workspace 隔离)
 * @throws OfferDecisionError 入参不合法 / workspace 不匹配 / candidate/project 不存在
 * @throws Error LLM 调用失败
 */
export async function decideOffer(
  input: DecideOfferInput,
  sessionUser?: SessionUser,
): Promise<OfferDecisionAdvice> {
  const v = validateInput(input);

  // D1 #6 v0.8.26 增量: workspace 隔离 (DB 模式从 prisma 查, inline 模式跳过)
  await checkWorkspaceForCaller(sessionUser, v.candidateId, v.projectId);

  // 1. 兜底: candidateExpectation / clientBudget 优先用调用方传, 没有则从 candidate/project 取
  const candidateExpectation = v.candidateExpectation ?? input.candidate?.expectedSalary ?? null;
  const clientBudget = v.clientBudget ?? input.project?.budget ?? null;
  const proposed = v.proposedSalary;

  // 2. 计算基础数据点
  const salaryGap = candidateExpectation != null
    ? Number((proposed - candidateExpectation).toFixed(2))
    : 0;
  const budgetGap = clientBudget != null
    ? Number((proposed - clientBudget).toFixed(2))
    : 0;

  // 3. 准备 LLM 上下文
  const industryContext = inferIndustryContext(input.project?.jdParsed);
  const ctx = {
    proposedSalary: proposed,
    candidateName: input.candidate?.name || "未知候选人",
    candidateLevel: input.candidate?.currentLevel || null,
    candidateCompany: input.candidate?.currentCompany || null,
    candidateYears: input.candidate?.totalWorkYears ?? null,
    candidateSkills: input.candidate?.skills || [],
    candidateExpectation,
    projectTitle: input.project?.title || "未知项目",
    clientBudget,
    otherOffers: v.otherOffers,
    candidateStance: v.candidateStance,
    clientFlexibility: v.clientFlexibility,
    clientContext: v.clientContext,
    industryContext,
  };

  // 4. 调 LLM
  const { data: llm, tokens } = await callLlmOfferDecision(ctx);

  // 5. 后处理: 数值 + 归一化
  // 5.1 verdict 兜底 (LLM 给的非法值时, 用判定函数)
  const llmVerdict = String(llm.verdict || "").trim() as Verdict;
  const verdict: Verdict = VALID_VERDICTS.includes(llmVerdict)
    ? llmVerdict
    : judgeVerdict(proposed, candidateExpectation);

  // 5.2 evaluation summary
  const evaluationSummary = String(llm.evaluation_summary || "").trim().slice(0, 500) ||
    `proposed ${proposed}万 ${candidateExpectation != null ? `相对期望 ${candidateExpectation}万 差距 ${salaryGap}万` : "(无期望数据)"} - 评估为 ${verdict}`;

  // 5.3 counter offer (LLM 优先, 兜底按 verdict 算)
  const fallbackCounter = (() => {
    if (candidateExpectation == null) return proposed * 1.05;
    const ratio = proposed / candidateExpectation;
    if (ratio < 0.7) return candidateExpectation;
    if (ratio < 0.9) return candidateExpectation * 1.02;
    if (ratio <= 1.1) return proposed * 1.05;
    if (ratio <= 1.3) return proposed;
    return proposed;
  })();
  const fallbackRangeMin = proposed * 0.9;
  const fallbackRangeMax = proposed * 1.15;
  const counterOffer = clampWan(llm.counter_offer, Number(fallbackCounter.toFixed(2)));
  const rangeMin = clampWan(llm.range_min, Number(fallbackRangeMin.toFixed(2)));
  const rangeMax = clampWan(llm.range_max, Number(fallbackRangeMax.toFixed(2)));
  // 保证 rangeMin < counterOffer < rangeMax
  const range: { min: number; max: number } = {
    min: Math.min(rangeMin, counterOffer * 0.95),
    max: Math.max(rangeMax, counterOffer * 1.1),
  };

  // 5.4 market insight
  const marketMedian = clampWan(llm.market_median, candidateExpectation ?? proposed);
  const marketRangeLow = clampWan(llm.market_range_low, marketMedian * 0.8);
  const marketRangeHigh = clampWan(llm.market_range_high, marketMedian * 1.3);
  const llmMarketPos = String(llm.market_position || "").trim() as "below_p25" | "p25_p50" | "p50_p75" | "above_p75";
  const marketPosition = VALID_MARKET_POSITIONS.includes(llmMarketPos)
    ? llmMarketPos
    : judgeMarketPosition(proposed, marketRangeLow, marketRangeHigh);
  const marketComparison = String(llm.market_comparison || "").trim().slice(0, 200) ||
    `proposed ${proposed}万 vs 行业中位数 ${marketMedian}万 (${((proposed / marketMedian - 1) * 100).toFixed(0)}%), 处于 ${marketPosition} 区间`;

  // 5.5 risks (LLM 输出 + 归一化 + 兜底)
  let risks: OfferRisk[] = [];
  if (Array.isArray(llm.risks) && llm.risks.length > 0) {
    risks = llm.risks.slice(0, 6).map((r: any) => {
      const t = String(r?.type || "").trim() as RiskType;
      const s = String(r?.severity || "").trim() as Severity;
      return {
        type: VALID_RISK_TYPES.includes(t) ? t : "salary_gap",
        severity: VALID_SEVERITIES.includes(s) ? s : "medium",
        description: String(r?.description || "").trim().slice(0, 200) || "未提供描述",
        mitigation: String(r?.mitigation || "").trim().slice(0, 200) || "建议进一步沟通",
      };
    });
  }

  // 5.5.1 兜底风险: 至少 1 个
  if (risks.length === 0) {
    if (verdict === "severely_low" || verdict === "low") {
      risks.push({
        type: "salary_gap",
        severity: "high",
        description: `proposed ${proposed}万 严重低于期望 ${candidateExpectation ?? "?"}万, 候选人很可能拒绝`,
        mitigation: "立即沟通诚意 (签字奖金/股权) 或重新议价",
      });
    } else if (verdict === "high" || verdict === "severely_high") {
      risks.push({
        type: "salary_gap",
        severity: "medium",
        description: `proposed ${proposed}万 超出客户预算, ROI 风险`,
        mitigation: "复核客户业务价值, 确认是否值得溢价",
      });
    } else {
      risks.push({
        type: "salary_gap",
        severity: "low",
        description: `proposed ${proposed}万 在合理区间 (期望 ${candidateExpectation ?? "?"}万)`,
        mitigation: "可直接推进, 注意谈判节奏",
      });
    }
    if (v.otherOffers.length > 0) {
      const signed = v.otherOffers.filter((o) => o.status === "signed").length;
      risks.push({
        type: "competing_offer",
        severity: signed > 0 ? "high" : "medium",
        description: `候选人有 ${v.otherOffers.length} 个在手 offer${signed > 0 ? `, 含 ${signed} 个 signed` : ""}, 议价能力${signed > 0 ? "极强" : "较强"}`,
        mitigation: signed > 0 ? "突出业务/团队/长期发展, 用 1 个月到岗 + 签字奖金抢人" : "快速推进, 用诚意价锁定",
      });
    }
  }

  // 5.6 negotiation strategy
  const openingLine = String(llm.opening_line || "").trim().slice(0, 500) ||
    `感谢对候选人的认可,基于候选人 ${input.candidate?.currentLevel || ""} ${input.candidate?.totalWorkYears ?? ""}年 经验,目前 offer ${proposed}万 我们认为有进一步讨论空间。`;
  const keyPoints = dedupStrings(llm.key_points, 6);
  const concessions = dedupStrings(llm.concessions, 6);
  const redLines = dedupStrings(llm.red_lines, 4);
  const timeline = String(llm.timeline || "").trim().slice(0, 200) ||
    "建议 1-2 周内完成答复, 候选人/客户各给 1 周决策期";

  // 兜底 keyPoints / concessions / redLines (防止 LLM 漏)
  if (keyPoints.length === 0) {
    keyPoints.push(`候选人 ${input.candidate?.currentLevel || "?"} ${input.candidate?.totalWorkYears ?? "?"}年 经验`);
    if (input.candidate?.currentCompany) {
      keyPoints.push(`现公司: ${input.candidate.currentCompany} (背景匹配)`);
    }
    if (v.otherOffers.length > 0) {
      keyPoints.push(`候选人有 ${v.otherOffers.length} 个竞对 offer, 需有诚意`);
    }
  }
  if (concessions.length === 0) {
    concessions.push("签字奖金 (3-5万)");
    concessions.push("弹性 WFH (1-2 天/周)");
    concessions.push("加速晋升承诺");
  }
  if (redLines.length === 0) {
    if (clientBudget != null) {
      redLines.push(`年薪不超过 ${(clientBudget * 1.15).toFixed(0)}万 (客户 ROI 边界)`);
    } else {
      redLines.push("总薪资不超过候选人期望 110%");
    }
  }

  const model = MINIMAX_MODEL;

  return {
    evaluation: {
      verdict,
      salaryGap,
      budgetGap,
      summary: evaluationSummary,
    },
    salaryAdvice: {
      counterOffer,
      range,
      reasoning: String(llm.salary_reasoning || "").trim().slice(0, 500) ||
        `基于 ${verdict} 判定, 建议反报价 ${counterOffer}万 (在 ${range.min}-${range.max}万 区间)`,
    },
    marketInsight: {
      category: String(llm.market_category || "通用技术岗").trim().slice(0, 100) || "通用技术岗",
      marketMedian,
      marketRange: [marketRangeLow, marketRangeHigh],
      marketPosition,
      comparison: marketComparison,
    },
    risks,
    negotiationStrategy: {
      openingLine,
      keyPoints,
      concessions,
      redLines,
      timeline,
    },
    candidateName: input.candidate?.name || "未知候选人",
    projectTitle: input.project?.title || "未知项目",
    proposedSalary: proposed,
    candidateExpectation,
    clientBudget,
    model,
    promptTokens: 0,
    completionTokens: tokens,
  };
}
