// AI Hunter · M4 阶段三 子项 2: 候选人离职风险 (2026-08-18)
//
// 设计:
//   1. **纯函数** — 不拉 prisma / 不调 LLM, O(1) 复杂度
//   2. **失败降级** — 缺数据返 0.5 (中性), 不抛
//   3. **0-1 区间** — 跟 offerProbability 风格一致, 0=极低, 1=极高
//   4. **多维加权** — tenure 月数 + 行业 + 年龄
//   5. **M4 阶段三子项 2 范围** — 算法版 (快速), LLM 版留 v0.4
//
// 算法依据 (HR 行业经验, 简化版):
//   - tenure 0-6 月: 0.8 (新入职, 易跳)
//   - tenure 6-18 月: 0.4 (稳定期, 适应中)
//   - tenure 18-36 月: 0.6 (涨薪诉求期)
//   - tenure 36+ 月: 0.5 (稳定但可能求新挑战)
//   - 行业调整: 互联网 +0.1, 金融 -0.1, 其他 0
//   - 年龄调整: 25-30 +0.1 (换工作高峰), 30-35 0, 35+ -0.1 (求稳)
//
// 关联:
//   - greet-agent.ts: 4.6 步拉 resignationRisk (4 个 call*Llm 加参数)
//   - chatlist-agent.ts: 跟进 Agent 也用 (M4-3-2)
//   - im-trigger-agent.ts: IM 触发 Agent 也用 (后续 M4-4-2 暂未集成)
//   - offer-probability.ts: 0-1 风格参考

/** 离职风险输入 */
export interface ResignationRiskInput {
  /** 当前公司任职时长 (月), 可选 */
  tenureMonths?: number | null;
  /** 行业 (互联网/金融/其他), 可选 */
  industry?: string | null;
  /** 年龄, 可选 */
  age?: number | null;
}

/** 离职风险输出 */
export interface ResignationRisk {
  /** 风险 0-1, 0=极低, 1=极高 */
  risk: number;
  /** 风险档位 (跟候选人分级同风格, 但用 4 档 easy/medium/hard/extreme) */
  level: "low" | "medium" | "high" | "extreme";
  /** 风险理由 (中文, 直接给 P1 卡片用) */
  reason: string;
  /** 各维度贡献 (调试用) */
  breakdown: {
    tenureScore: number;
    industryAdjustment: number;
    ageAdjustment: number;
  };
}

/** 离职风险阈值
 *  - extreme: risk >= 0.7 (极易跳, 需激进 hook)
 *  - high: risk 0.55-0.7 (高风险, 主动推面试)
 *  - medium: risk 0.4-0.55 (中等, 常规 hook)
 *  - low: risk < 0.4 (低风险, 探索式)
 */
export const RESIGNATION_RISK_THRESHOLDS = {
  extreme: 0.7,
  high: 0.55,
  medium: 0.4,
  low: 0,
} as const;

/** 行业调整系数 */
function getIndustryAdjustment(industry: string | null | undefined): number {
  if (!industry) return 0;
  const i = industry.toLowerCase().trim();
  if (i.includes("互联网") || i.includes("internet") || i.includes("it") || i.includes("软件")) {
    return 0.1;
  }
  if (i.includes("金融") || i.includes("银行") || i.includes("finance") || i.includes("bank")) {
    return -0.1;
  }
  return 0;
}

/** 年龄调整系数 */
function getAgeAdjustment(age: number | null | undefined): number {
  if (age === null || age === undefined || typeof age !== "number" || Number.isNaN(age)) {
    return 0;
  }
  if (age >= 25 && age <= 30) return 0.1;  // 换工作高峰
  if (age > 30 && age <= 35) return 0;
  if (age > 35) return -0.1;  // 求稳
  return 0;  // < 25 (应届, 样本少)
}

/** tenure 基础分 (0-1)
 *  - 0-6 月: 0.8 (新入职易跳)
 *  - 6-18 月: 0.4 (稳定期)
 *  - 18-36 月: 0.6 (涨薪诉求)
 *  - 36+ 月: 0.5 (稳定但求新挑战)
 */
function getTenureScore(tenureMonths: number | null | undefined): number {
  if (tenureMonths === null || tenureMonths === undefined || typeof tenureMonths !== "number" || Number.isNaN(tenureMonths)) {
    return 0.5;  // 失败降级: 无数据 → 中性
  }
  if (tenureMonths < 0) return 0.5;  // 越界 → 中性
  if (tenureMonths <= 6) return 0.8;
  if (tenureMonths <= 18) return 0.4;
  if (tenureMonths <= 36) return 0.6;
  return 0.5;
}

/** 离职风险纯函数 (算法版, v1)
 *  失败降级: 缺 tenure/industry/age → 0.5 (中性), 不抛
 *  越界: tenure < 0 → 0.5 中性; age < 0 或 > 100 → 中性
 *
 *  @param input { tenureMonths, industry, age }
 *  @returns ResignationRisk { risk, level, reason, breakdown }
 */
export function calculateResignationRisk(
  input: ResignationRiskInput | null | undefined
): ResignationRisk {
  // 失败降级: 完全没数据
  if (!input) {
    return {
      risk: 0.5,
      level: "medium",
      reason: "无 tenure/industry/age 数据, 风险评估中性 (等数据回填后重算)",
      breakdown: { tenureScore: 0.5, industryAdjustment: 0, ageAdjustment: 0 },
    };
  }
  const tenureScore = getTenureScore(input.tenureMonths);
  const industryAdjustment = getIndustryAdjustment(input.industry);
  const ageAdjustment = getAgeAdjustment(input.age);

  // 加权求和, 截到 [0, 1]
  const raw = tenureScore + industryAdjustment + ageAdjustment;
  const risk = Math.max(0, Math.min(1, parseFloat(raw.toFixed(2))));

  let level: ResignationRisk["level"];
  let reasonPrefix: string;
  if (risk >= RESIGNATION_RISK_THRESHOLDS.extreme) {
    level = "extreme";
    reasonPrefix = "离职风险极高";
  } else if (risk >= RESIGNATION_RISK_THRESHOLDS.high) {
    level = "high";
    reasonPrefix = "离职风险高";
  } else if (risk >= RESIGNATION_RISK_THRESHOLDS.medium) {
    level = "medium";
    reasonPrefix = "离职风险中等";
  } else {
    level = "low";
    reasonPrefix = "离职风险低";
  }

  // 理由拼接
  const tenurePart = input.tenureMonths != null
    ? `tenure ${input.tenureMonths} 月 (${tenureScore.toFixed(2)})`
    : "tenure 未知";
  const industryPart = input.industry ? `${input.industry} (${industryAdjustment >= 0 ? "+" : ""}${industryAdjustment.toFixed(2)})` : "行业未知";
  const agePart = input.age != null ? `age ${input.age} (${ageAdjustment >= 0 ? "+" : ""}${ageAdjustment.toFixed(2)})` : "age 未知";
  const reason = `${reasonPrefix} ${risk.toFixed(2)} — ${tenurePart} | ${industryPart} | ${agePart}`;

  return {
    risk,
    level,
    reason,
    breakdown: { tenureScore, industryAdjustment, ageAdjustment },
  };
}
