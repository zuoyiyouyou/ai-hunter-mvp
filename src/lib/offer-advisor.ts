// AI Hunter · 工具 #6: Offer 决策辅助 (v1 简单版)
// 规格: 7-ai-tools-spec/v1.0-spec.md §工具 #6 (L260-300) + 任务派活规格
// v1 范围: 候选人期望 (必填) + 客户预算 (必填) + 其他 offer 对比 (可选)
//
// 设计:
//   - gap = candidate.expectedSalary - project.budget (单位:万, 数据库原值)
//   - LLM 1 次调用 → recommendedOffer / ceiling / floor / joinProbability / riskFlags / strategy / tradeoffs
//   - matrix 后处理: 5 个 offer 锚点 (floor / budget / recommended / expected / ceiling)
//     - 每个算 joinProb (logistic 插值) + clientBudgetGap (offerAmount - budget, 万元)
//     - 标 recommended 的那一个 = LLM 推荐的 recommendedOffer
//
// 数据流:
//   1) validateInput 校验 + 解析 otherOffers
//   2) 调 LLM (用 M3 reasoning + safeJsonParse 兜底)
//   3) 后处理: 计算 matrix, 校验数值范围
//   4) 返回 OfferAdvice
//
// 复用: 复用 llmChat + safeJsonParse (不修改 src/lib/llm.ts)

import { MINIMAX_MODEL } from "@/lib/llm-model";
import { assertWorkspaceByObjectIds } from "@/lib/workspace-guard";
import { llmChat, safeJsonParse, getUsageSnapshot } from "@/lib/llm";
import { prisma } from "@/lib/prisma";

// ============== Session user 类型 (D1 #6 v0.8.26 增量, 跟 recommend.ts / profile-scorer.ts 一致) ==============

/** 调用方身份 (route 层从 cookie 拿, 业务层做 workspace 隔离) */
export interface SessionUser {
  id: string;
  role: string;
  name?: string;
}

// ============== 类型定义 ==============

/** 单个其他 offer (v1 关键差异化, 影响 joinProbability) */
export interface OtherOffer {
  company: string;
  position: string;
  /** 月薪 (元) — 我们用 baseSalary 字段, v1 计算时转成万 */
  baseSalary: number;
  /** 年包 (元) - 可选, 用作交叉验证 */
  totalComp?: number;
  /** 期权描述, 如 "0.5% / 4 年 vest" */
  equity?: string;
  /** 入职日期 ISO */
  startDate?: string;
  status: "negotiating" | "verbal" | "signed";
}

/** 入参 */
export interface OfferAdvisorInput {
  candidateId: string;
  projectId: string;

  // 可选: 其他 offer 对比 (影响 joinProbability)
  otherOffers: OtherOffer[]; // validateInput 后保证是数组 (可能为空)

  // 可选: 客户特殊考虑 (如 "急需 4 月到岗")
  clientContext: string | null;
}

/** 矩阵单个 offer 选项 */
export interface OfferMatrixItem {
  offerAmount: number; // 万
  joinProb: number; // 0-1
  clientBudgetGap: number; // 万, 正数 = 超出客户预算
  recommended: boolean; // 是否 LLM 推荐的 offer
  label: string; // 标签: "底线/客户预算/推荐/期望/上限"
}

/** 输出 (决策包) */
export interface OfferAdvice {
  // 单位都是万元
  gap: number; // candidate.expected - project.budget
  recommendedOffer: number; // LLM 推荐
  ceiling: number; // 议价空间最高
  floor: number; // 议价空间最低
  joinProbability: number; // 0-1 (在 recommendedOffer 下的入职概率)

  // 风险 + 策略
  riskFlags: string[]; // 风险信号
  strategy: string; // 议价策略建议
  tradeoffs: string[]; // 客户角度的得失

  // 矩阵: 5 个 offer 选项
  matrix: OfferMatrixItem[];

  // 元数据
  candidateName: string;
  projectTitle: string;
  clientBudget: number; // 万
  candidateExpectation: number; // 万
  model: string;
  promptTokens: number;
  completionTokens: number;
}

// ============== 错误类 ==============

export class OfferAdvisorError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status: number = 400) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = "OfferAdvisorError";
  }
}

// ============== 入参校验 ==============

/** 月薪(元) → 万; 缺失/无效返回 null */
function yuanToWan(yuan: number | null | undefined): number | null {
  if (yuan == null) return null;
  if (typeof yuan !== "number" || !Number.isFinite(yuan) || yuan <= 0) return null;
  // 月薪 → 年薪 → 万
  return Number((yuan * 12 / 10000).toFixed(2));
}

export function validateInput(input: any): OfferAdvisorInput {
  if (!input || typeof input !== "object") {
    throw new OfferAdvisorError("invalid_input", "请求体必须为 JSON 对象");
  }
  const candidateId = String(input.candidateId || "").trim();
  if (!candidateId) {
    throw new OfferAdvisorError("missing_candidate_id", "candidateId 必填", 400);
  }
  const projectId = String(input.projectId || "").trim();
  if (!projectId) {
    throw new OfferAdvisorError("missing_project_id", "projectId 必填", 400);
  }

  // otherOffers 可选, 校验格式
  let otherOffers: OtherOffer[] = [];
  if (input.otherOffers !== undefined && input.otherOffers !== null) {
    if (!Array.isArray(input.otherOffers)) {
      throw new OfferAdvisorError("invalid_other_offers", "otherOffers 必须是数组", 400);
    }
    otherOffers = input.otherOffers.map((o: any, i: number) => {
      if (!o || typeof o !== "object") {
        throw new OfferAdvisorError(
          "invalid_other_offer",
          `otherOffers[${i}] 不是对象`,
          400
        );
      }
      const baseSalary = Number(o.baseSalary);
      if (!Number.isFinite(baseSalary) || baseSalary <= 0) {
        throw new OfferAdvisorError(
          "invalid_other_offer",
          `otherOffers[${i}].baseSalary 必须是 > 0 的数字 (元)`,
          400
        );
      }
      const status = String(o.status || "").trim();
      if (!["negotiating", "verbal", "signed"].includes(status)) {
        throw new OfferAdvisorError(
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
        status: status as OtherOffer["status"],
      };
    });
  }

  // clientContext 可选
  const clientContext = input.clientContext
    ? String(input.clientContext).trim().slice(0, 500)
    : undefined;

  const out: OfferAdvisorInput = { candidateId, projectId, otherOffers, clientContext: clientContext ?? null };
  return out;
}

// ============== LLM Prompt ==============

const SYSTEM_PROMPT_OFFER = `你是一位资深猎头顾问,擅长 Offer 谈判。
你综合考虑: 候选人期望 / 客户预算 / 候选人其他在手 offer / 行业薪资水平 / 客户特殊需求。
请严格按 JSON Schema 输出,不要输出 JSON 之外的任何文字,不要用 \`\`\` 包裹。
所有金额字段 (recommended_offer / ceiling / floor) 单位都是"万元/年" (即 candidate.expectation 的同单位)。
所有原因/策略字段用中文,简洁专业, ≤ 100 字。`;

interface LlmOfferJson {
  recommended_offer?: number; // 万
  ceiling?: number; // 万
  floor?: number; // 万
  join_probability?: number; // 0-1
  risk_flags?: string[];
  strategy?: string;
  tradeoffs?: string[];
}

const OFFER_USER_PROMPT = (ctx: {
  candidateName: string;
  candidateLevel: string | null;
  candidateCompany: string | null;
  candidateYears: number | null;
  candidateExpectation: number; // 万
  projectTitle: string;
  clientBudget: number; // 万
  otherOffers: OtherOffer[];
  clientContext: string | null;
  industryContext: string; // 行业背景(从 project.jdParsed 推断)
}) => `
## 任务
为【候选人 × 客户项目】做 Offer 决策辅助,推荐一个合理的 offer 数字,以及议价空间上下限、入职概率、风险信号、策略建议、客户角度的得失。

## 候选人
- 姓名: ${ctx.candidateName}
- 级别: ${ctx.candidateLevel || "未知"}
- 现公司: ${ctx.candidateCompany || "未知"}
- 工作年限: ${ctx.candidateYears != null ? ctx.candidateYears + " 年" : "未知"}
- 期望薪资: **${ctx.candidateExpectation} 万/年** (从 DB 取,单位:万)

## 客户项目
- 岗位: ${ctx.projectTitle}
- 客户预算: **${ctx.clientBudget} 万/年** (从 DB 取,单位:万)
- 行业背景: ${ctx.industryContext}

## 候选人其他在手 Offer (v1 关键差异化,直接影响 joinProbability)
${
  ctx.otherOffers.length === 0
    ? "(无 — 候选人目前只面这 1 个 offer)"
    : ctx.otherOffers
        .map((o, i) => {
          const w = yuanToWan(o.baseSalary);
          return `### Offer ${i + 1}: ${o.company}
- 职位: ${o.position || "未填"}
- 月薪: ${o.baseSalary} 元 (年包约 ${w != null ? w.toFixed(1) : "?"} 万)${o.totalComp ? `,totalComp ${o.totalComp} 元` : ""}${o.equity ? `,期权: ${o.equity}` : ""}
- 状态: ${o.status} ${o.status === "signed" ? "(已签,几乎不能挽回)" : o.status === "verbal" ? "(口头 offer,可谈)" : "(谈判中,可竞争)"}${o.startDate ? ` · 入职日期: ${o.startDate}` : ""}`;
        })
        .join("\n\n")
}

## 客户特殊考虑
${ctx.clientContext || "(无)"}

## 决策原则
1. **recommended_offer**: 综合候选人期望 + 客户预算 + 竞对 offer + 行业薪资 + 客户需求
   - 如果 gap ≤ 0 (期望 < 预算): 推荐接近期望的数字 (双赢)
   - 如果 0 < gap ≤ 20% 预算: 推荐期望和预算的中点附近,给候选人"诚意价"
   - 如果 gap > 30% 预算: 推荐接近客户预算上限 (已经是客户压力极限), tradeoffs 要反映"客户妥协"
2. **ceiling**: 议价空间最高 — 通常不超过客户预算 + 10% (超过此客户 ROI 显著下降)
3. **floor**: 议价空间最低 — 通常不低于预算 × 0.9 (低于此候选人可能觉得不被尊重)
4. **join_probability** (0-1, 在 recommended_offer 下的入职概率):
   - 无其他 offer: 0.7-0.85
   - 1 个 verbal offer, salary 接近: 0.5-0.65
   - 1 个 signed offer, salary 高: 0.3-0.45
   - 多个 offer / deadline 紧: 0.2-0.4
5. **risk_flags**: 列出 3-5 个具体风险, 如 "客户预算低于候选人期望 30%", "候选人已有 signed offer", "deadline 紧 (5 天)"
6. **strategy**: 议价策略, 1-2 句, 顾问可直接复用
7. **tradeoffs**: 客户角度的得失, 3-5 条, 如 "超出预算 8 万", "但候选人能立即到岗,省 2 个月招聘时间"

## 输出 JSON Schema (严格遵循, 数字字段必须可解析为 number)
{
  "recommended_offer": 50.0,
  "ceiling": 56.0,
  "floor": 42.0,
  "join_probability": 0.65,
  "risk_flags": [
    "客户预算 45 万 < 候选人期望 60 万, gap -33%",
    "候选人已有字节口头 offer 55 万",
    "客户急需 4 月到岗,谈判时间窗 < 2 周"
  ],
  "strategy": "以客户预算上限 45 万开盘,提供签字奖金 + 加速晋升承诺作为补偿;若候选人坚持,可在 ceiling 56 万让步但要求 1 个月到岗。",
  "tradeoffs": [
    "超出客户预算上限 11 万,需高层特批",
    "候选人技术能力 S 级,匹配度 92%,值得溢价",
    "若不成交,客户需重启招聘,预计损失 2 个月 + 15 万机会成本",
    "签字奖金 5 万可分摊到 6 个月,降低首年现金支出"
  ]
}`;

// ============== LLM 调用 (带 safeJsonParse 兜底) ==============

async function callLlmOffer(ctx: {
  candidateName: string;
  candidateLevel: string | null;
  candidateCompany: string | null;
  candidateYears: number | null;
  candidateExpectation: number;
  projectTitle: string;
  clientBudget: number;
  otherOffers: OtherOffer[];
  clientContext: string | null;
  industryContext: string;
}): Promise<{ data: LlmOfferJson; tokens: number }> {
  const before = structuredClone(getUsageSnapshot());
  const MAX_ATTEMPTS = 2;
  let lastErr: any;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const prompt =
      attempt === 1
        ? OFFER_USER_PROMPT(ctx)
        : OFFER_USER_PROMPT(ctx) +
          `\n\n【重试 - 严格 JSON】请严格只输出 JSON,不要用 \`\`\` 包裹,数字字段必须是 number (不要写成字符串 "50"),tradeoffs/risk_flags 用简短中文短语。`;

    const raw = await llmChat(SYSTEM_PROMPT_OFFER, prompt, {
      jsonMode: true,
      temperature: 0.3,
      maxTokens: 3000 + attempt * 1000,
    });

    try {
      const data = safeJsonParse<LlmOfferJson>(raw);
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
        `[offer-advisor] safeJsonParse 失败 (attempt ${attempt}/${MAX_ATTEMPTS}, raw length=${raw.length}): ${e?.message?.slice(0, 200)}`
      );
    }
  }
  throw new Error(
    `offer-advisor LLM 调用失败 (${MAX_ATTEMPTS} 次尝试): ${lastErr?.message?.slice(0, 200)}`
  );
}

// ============== 行业背景推断 (从 project.jdParsed 粗略提取) ==============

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

// ============== 矩阵生成 (后处理) ==============

/**
 * Logistic 映射: 把 offer 金额映射到 0-1 概率
 * joinProb(offer):
 *   - at floor: 0.05 (几乎不接)
 *   - at recommendedOffer: baseJoinProb (LLM 给的)
 *   - at ceiling: 0.98
 *   - 用 piecewise linear 插值 (比 sigmoid 更可控)
 */
function computeJoinProb(
  offerAmount: number,
  floor: number,
  recommendedOffer: number,
  ceiling: number,
  baseJoinProb: number
): number {
  if (ceiling <= floor) {
    // 异常: floor/ceiling 关系错乱, fallback
    return Math.max(0, Math.min(1, baseJoinProb));
  }
  // 边界值: 钳到 [floor, ceiling]
  const x = Math.max(floor, Math.min(ceiling, offerAmount));
  // 三段线性: floor -> recommendedOffer -> ceiling
  // 在 recommendedOffer 处 = baseJoinProb
  // 在 floor 处 = 0.05
  // 在 ceiling 处 = 0.98
  if (x <= recommendedOffer) {
    // 段 1: floor -> recommendedOffer
    if (recommendedOffer === floor) return baseJoinProb;
    const t = (x - floor) / (recommendedOffer - floor);
    return Number((0.05 + t * (baseJoinProb - 0.05)).toFixed(3));
  } else {
    // 段 2: recommendedOffer -> ceiling
    if (ceiling === recommendedOffer) return baseJoinProb;
    const t = (x - recommendedOffer) / (ceiling - recommendedOffer);
    return Number((baseJoinProb + t * (0.98 - baseJoinProb)).toFixed(3));
  }
}

function generateMatrix(
  clientBudget: number,
  candidateExpectation: number,
  recommendedOffer: number,
  ceiling: number,
  floor: number,
  baseJoinProb: number
): OfferMatrixItem[] {
  // 5 个锚点: floor / budget / recommended / expected / ceiling
  // 用 Set 去重,避免 candidateExpectation = recommendedOffer 时重复
  const anchors: { amount: number; label: string }[] = [];
  const seen = new Set<number>();
  const push = (amount: number, label: string) => {
    // 万为单位, 保留 2 位小数
    const v = Number(amount.toFixed(2));
    if (!seen.has(v)) {
      seen.add(v);
      anchors.push({ amount: v, label });
    }
  };

  push(floor, "议价底线");
  push(clientBudget, "客户预算");
  push(recommendedOffer, "推荐 Offer");
  push(candidateExpectation, "候选人期望");
  push(ceiling, "议价上限");

  // 强制保证 5 个 (如果都相等,加入 1 个微调)
  if (anchors.length < 5) {
    const last = anchors[anchors.length - 1].amount;
    for (let i = 1; anchors.length < 5; i++) {
      const v = Number((last + i * 0.5).toFixed(2));
      if (!seen.has(v)) {
        seen.add(v);
        anchors.push({ amount: v, label: `备选 ${i}` });
      }
    }
  }

  return anchors.map((a) => {
    const joinProb = computeJoinProb(a.amount, floor, recommendedOffer, ceiling, baseJoinProb);
    const clientBudgetGap = Number((a.amount - clientBudget).toFixed(2));
    return {
      offerAmount: a.amount,
      joinProb,
      clientBudgetGap,
      recommended: Math.abs(a.amount - recommendedOffer) < 0.01, // 浮点容差
      label: a.label,
    };
  });
}

// ============== 数值范围校验 (后处理 LLM 输出) ==============

function clampWan(v: any, fallback: number, min: number = 1, max: number = 1000): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Number(Math.max(min, Math.min(max, n)).toFixed(2));
}

function clampProb(v: any, fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Number(Math.max(0, Math.min(1, n)).toFixed(3));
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

// ============== 主业务函数 ==============

/**
 * D1 工具 #6: Offer 决策辅助
 * @throws OfferAdvisorError 入参不合法
 * @throws Error LLM 调用失败 / DB 查询失败
 */
export interface AdviseOfferInput extends OfferAdvisorInput {
  /** 从 DB 查到的 candidate (decode 30 字段) */
  candidate: {
    id: string;
    name: string;
    expectedSalary: number | null;
    currentLevel: string | null;
    currentCompany: string | null;
    totalWorkYears: number | null;
    // 简历关键信息 (供 LLM 参考)
    skills?: string[];
    currentPosition?: string | null;
  };
  /** 从 DB 查到的 project (decode jdParsed) */
  project: {
    id: string;
    title: string;
    budget: number | null;
    jdParsed?: any;
  };
}

/**
 * D1 #6 v0.8.26 增量: workspace 隔离 (跟 src/lib/recommend.ts / profile-scorer.ts checkWorkspaceForCaller 行为一致)
 *   - admin 例外 (可跨 workspace, 后台管理)
 *   - 其他角色: user.workspaceId 必须 == candidate.workspaceId (或 project.workspaceId)
 *   - 没传 sessionUser 时跳过 (单测/inline 模式)
 *
 * @throws OfferAdvisorError workspace_forbidden (403) | workspace_mismatch (403) | candidate/project_not_found (404)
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
    (code, message, status) => new OfferAdvisorError(code, message, status),
  );
}

/**
 * @returns OfferAdvice 完整决策包
 * @param input 业务入参 (candidateId / projectId / otherOffers / clientContext + 已查好的 candidate/project)
 * @param sessionUser 可选, 调用方身份 (route 层从 cookie 拿, 触发 workspace 隔离)
 * @throws OfferAdvisorError 入参不合法 / 候选人不存在 / 项目不存在 / workspace 不匹配
 * @throws Error LLM 调用失败
 */
export async function adviseOffer(
  input: AdviseOfferInput,
  sessionUser?: SessionUser,
): Promise<OfferAdvice> {
  const v = validateInput(input);

  // D1 #6 v0.8.26 增量: workspace 隔离 (DB 模式从 prisma 查, inline 模式跳过)
  await checkWorkspaceForCaller(sessionUser, v.candidateId, v.projectId);

  // 1. 关键数据点 (单位:万)
  const candidateExpectation = input.candidate.expectedSalary;
  const clientBudget = input.project.budget;

  if (candidateExpectation == null || candidateExpectation <= 0) {
    throw new OfferAdvisorError(
      "missing_candidate_expectation",
      `候选人 ${input.candidate.name} 缺少期望薪资 (expectedSalary 字段为 ${candidateExpectation}),无法做 Offer 决策`,
      400
    );
  }
  if (clientBudget == null || clientBudget <= 0) {
    throw new OfferAdvisorError(
      "missing_client_budget",
      `项目 ${input.project.title} 缺少客户预算 (budget 字段为 ${clientBudget}),无法做 Offer 决策`,
      400
    );
  }

  // 2. gap (确定性计算, 单位:万)
  const gap = Number((candidateExpectation - clientBudget).toFixed(2));

  // 3. 准备 LLM 入参
  const industryContext = inferIndustryContext(input.project.jdParsed);
  const ctx = {
    candidateName: input.candidate.name,
    candidateLevel: input.candidate.currentLevel,
    candidateCompany: input.candidate.currentCompany,
    candidateYears: input.candidate.totalWorkYears,
    candidateExpectation,
    projectTitle: input.project.title,
    clientBudget,
    otherOffers: v.otherOffers,
    clientContext: v.clientContext || null,
    industryContext,
  };

  // 4. 调 LLM
  const { data: llm, tokens } = await callLlmOffer(ctx);

  // 5. 后处理: 数值范围 + 合理性校验
  // 5.1 recommendedOffer: 在 [floor, ceiling] 区间内, 优先用 LLM 值, 否则 fallback 到 (期望 + 预算) / 2
  const fallbackRecommended = Number(((candidateExpectation + clientBudget) / 2).toFixed(2));
  const fallbackCeiling = Number((Math.max(candidateExpectation, clientBudget) * 1.1).toFixed(2));
  const fallbackFloor = Number((Math.min(candidateExpectation, clientBudget) * 0.9).toFixed(2));
  const fallbackJoinProb = 0.5;

  let recommendedOffer = clampWan(llm.recommended_offer, fallbackRecommended);
  let ceiling = clampWan(llm.ceiling, fallbackCeiling);
  let floor = clampWan(llm.floor, fallbackFloor);
  const joinProb = clampProb(llm.join_probability, fallbackJoinProb);

  // 5.2 保证 floor <= recommendedOffer <= ceiling (兜底)
  if (floor > recommendedOffer) {
    floor = Number((recommendedOffer * 0.9).toFixed(2));
  }
  if (ceiling < recommendedOffer) {
    ceiling = Number((recommendedOffer * 1.1).toFixed(2));
  }
  // floor 不能太低 (至少是 clientBudget 的 80%)
  if (floor < clientBudget * 0.8) {
    floor = Number((clientBudget * 0.8).toFixed(2));
  }
  // ceiling 不能太高 (不超过 clientBudget 的 130%,避免客户压力过大)
  if (ceiling > clientBudget * 1.3) {
    ceiling = Number((clientBudget * 1.3).toFixed(2));
  }
  // 重新夹紧
  recommendedOffer = Math.max(floor, Math.min(ceiling, recommendedOffer));

  // 6. 生成矩阵
  const matrix = generateMatrix(
    clientBudget,
    candidateExpectation,
    recommendedOffer,
    ceiling,
    floor,
    joinProb
  );

  // 7. 风险/策略/得失 (LLM 输出 + 后处理去重/限长)
  const riskFlags = dedupStrings(llm.risk_flags, 6);
  const tradeoffs = dedupStrings(llm.tradeoffs, 6);
  const strategyInitial = String(llm.strategy || "").trim().slice(0, 500);
  let strategy = strategyInitial;

  // 如果 LLM 没说, 兜底生成基础风险/策略
  if (riskFlags.length === 0) {
    if (gap > 0) {
      riskFlags.push(`候选人期望 ${candidateExpectation}万 > 客户预算 ${clientBudget}万,差距 ${gap}万 (${((gap / clientBudget) * 100).toFixed(0)}%)`);
    } else if (gap < 0) {
      riskFlags.push(`候选人期望 ${candidateExpectation}万 < 客户预算 ${clientBudget}万,有议价空间 ${Math.abs(gap)}万`);
    } else {
      riskFlags.push(`候选人期望 = 客户预算 = ${candidateExpectation}万,无 gap`);
    }
    if (v.otherOffers.length > 0) {
      const signed = v.otherOffers.filter((o) => o.status === "signed").length;
      if (signed > 0) {
        riskFlags.push(`候选人已有 ${signed} 个 signed offer,议价能力极强`);
      } else {
        riskFlags.push(`候选人有 ${v.otherOffers.length} 个在手 offer,需快速推进`);
      }
    }
  }
  if (tradeoffs.length === 0) {
    if (recommendedOffer > clientBudget) {
      tradeoffs.push(`推荐 offer ${recommendedOffer}万 超出客户预算 ${(recommendedOffer - clientBudget).toFixed(1)}万,需特批`);
    } else if (recommendedOffer < clientBudget) {
      tradeoffs.push(`推荐 offer ${recommendedOffer}万 低于客户预算 ${(clientBudget - recommendedOffer).toFixed(1)}万,在预算内`);
    }
    tradeoffs.push(`候选人入职概率 ${(joinProb * 100).toFixed(0)}%,需关注 offer 推进速度`);
  }
  if (!strategy) {
    if (gap > 0) {
      strategy = `以 ${clientBudget}万 开盘, 推荐 ${recommendedOffer}万 (在 ${floor}-${ceiling}万 区间), 突出客户业务 + 团队 + 长期发展机会;若候选人坚持, 可在 ceiling ${ceiling}万 让步。`;
    } else {
      strategy = `直接给 ${recommendedOffer}万 (覆盖候选人期望), 同步推签约奖金/股权作为额外吸引。`;
    }
  }

  const model = MINIMAX_MODEL;

  return {
    gap,
    recommendedOffer,
    ceiling,
    floor,
    joinProbability: joinProb,
    riskFlags,
    strategy,
    tradeoffs,
    matrix,
    candidateName: input.candidate.name,
    projectTitle: input.project.title,
    clientBudget,
    candidateExpectation,
    model,
    promptTokens: 0,
    completionTokens: tokens,
  };
}
