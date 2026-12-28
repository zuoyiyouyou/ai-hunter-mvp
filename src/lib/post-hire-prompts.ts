// AI Hunter · 工具 #8: 入职后智能跟进
// post-hire-prompts.ts (D-12 refactor 阶段 3, 2026-08-18)
//
// 原 post-hire.ts L356-630 拆分
// 内容: 3 对 SYSTEM_PROMPT + PROMPT 模板 + 3 个 Llm*Json interface + 2 个 helper
// 0 prisma 依赖 (纯 string 模板 + JSON parse helper)
//
// 关联:
//   - post-hire-llm.ts: 4 个 LLM 入口函数 (generateFollowupPlan / persistFollowupPlan / detectRiskAndEscalate / markOnboardingComplete) 调这些 prompt
//   - post-hire.ts: 主入口 re-export

import type { RiskLevel } from "./post-hire-types.ts";
import { parseStringList } from "./ingest-fields";

// ============== LLM Prompt: 月度回访计划 ==============

const SYSTEM_PROMPT_FOLLOWUP_PLAN = `你是一位资深猎头客户成功经理 (CSM),专注于保证期内候选人的稳定性跟进。
你综合考虑:
- 候选人画像 (背景/性格/经验/简历中的 red flag 信号)
- 入职项目类型 (行业/规模/职位/客户历史)
- 历史沟通记录 (与顾问/HR/客户的交流中体现的偏好/担忧)
- 保证期阶段 (第 1 个月是适应期, 第 3 个月是稳定期, 第 6 个月是深度融入期)

请严格按 JSON Schema 输出,不要输出 JSON 之外的任何文字,不要用 \`\`\` 包裹。
所有数组用简短中文短语,3-15 字,避免长句。`;

export { SYSTEM_PROMPT_FOLLOWUP_PLAN };

export interface LlmFollowupJson {
  followupPlan?: Array<{
    month?: number;
    topics?: string[];
    riskLevel?: string;
    talkingPoints?: string[];
    escalationTriggers?: string[];
  }>;
  overallAssessment?: string;
  keyRiskSignals?: string[];
  coreWatchpoints?: string[];
  confidence?: number;
}

const FOLLOWUP_PLAN_PROMPT = (
  candidate: any,
  project: any,
  recentComms: any[],
  hireDate: string,
  contractMonths: number,
) => `
请基于以下信息,为该候选人生成 ${contractMonths} 个月的保证期回访计划。

## 入职信息
- 入职日期: ${hireDate}
- 保证期长度: ${contractMonths} 个月
- 入职公司: ${project?.clientName || project?.title || "未指定"}
- 入职项目: ${project?.title || "未指定"}
- 入职职位: ${project?.position || "未指定"}

## 候选人画像
- 姓名: ${candidate.name}
- 现公司: ${candidate.currentCompany || "未知"}
- 现职位: ${candidate.currentPosition || "未知"}
- 职级: ${candidate.currentLevel || "未知"}
- 工作年限: ${candidate.totalWorkYears ?? "未知"} 年
- 期望薪资: ${candidate.expectedSalary ?? "未知"} 万
- red flag 信号 (来自简历): ${candidate.redFlagSignals || "[]"}
- 软技能信号: ${candidate.softSkillsSignals || "[]"}
- 潜力信号: ${candidate.potentialSignals || "[]"}
- 行业经验: ${candidate.industryExp || "[]"}
- 业务方向: ${candidate.businessFocus || "[]"}
- 公司背景: ${candidate.companyTierHistory || "[]"}
- 跳槽历史 (JSON): ${candidate.workExperiences || "[]"}
- 职业空窗: ${candidate.careerGaps || "[]"}

## 项目画像
- 客户行业: ${project?.clientIndustry || "未知"}
- 客户规模: ${project?.clientSize || "未知"}
- 项目阶段: ${project?.stage || "未知"}
- 预算 (万): ${project?.budget ?? "未知"}
- 项目描述: ${project?.jdText || "(空)"}

## 历史沟通记录 (最近 ${recentComms.length} 条)
${recentComms.slice(0, 10).map((c, i) => `[${i + 1}] ${c.occurredAt || ""} (${c.type || ""}) ${c.subject || ""}\n${c.content || ""}`).join("\n\n") || "无"}

## 输出 JSON Schema
{
  "followupPlan": [
    {
      "month": 1,
      "topics": ["入职适应", "团队融入", "试用期目标"],
      "riskLevel": "low|medium|high",
      "talkingPoints": [
        "询问对新团队的第一印象",
        "了解试用期目标是否清晰",
        "询问 1-2 个客户侧反馈"
      ],
      "escalationTriggers": [
        "候选人表达想离开/换工作 → 立即升级 P0",
        "客户连续 2 次负面评价 → 升级"
      ]
    }
  ],
  "overallAssessment": "候选人入职 P7 架构师, 大厂背景, 但履历有 1 次 6 月 gap, 建议第 1 个月重点关注稳定性...",
  "keyRiskSignals": [
    "履历有 6 月 gap (待确认原因)",
    "频繁跳槽历史 (平均 < 1.5 年)"
  ],
  "coreWatchpoints": [
    "客户对候选人技术水平的评价",
    "候选人对团队的融入速度",
    "薪酬竞争力 (期望是否被满足)"
  ],
  "confidence": 0.85
}

## 约束
- followupPlan 长度必须 = ${contractMonths} (按 1, 2, ..., ${contractMonths})
- 第 1 个月关注"适应", 第 2-3 个月关注"稳定", 后续关注"价值贡献"
- riskLevel: 第 1 个月通常 medium (适应期不确定), 后续根据候选人情况调整
- talkingPoints 必须能直接发给顾问执行, 不要写"待评估"这种占位
- confidence: 信息越完整越高`;

// ============== LLM Prompt: 风险检测 ==============

const SYSTEM_PROMPT_RISK_DETECT = `你是一位资深猎头风险管控专家。
你评估客户/顾问/候选人的反馈,判断该候选人在保证期内的稳定性风险等级。

风险等级定义:
- low:      正常,候选人在岗,客户无负面反馈
- medium:   需关注,有不确定信号 (如适应较慢,沟通频率下降)
- high:     风险,客户或候选人表达不满,可能近期离职
- critical: 紧急,候选人已提离职/客户强烈要求换人/严重违纪

请严格按 JSON Schema 输出,不要输出 JSON 之外的任何文字,不要用 \`\`\` 包裹。
所有字段必填,数组用简短中文短语。`;

export { SYSTEM_PROMPT_RISK_DETECT };

export interface LlmRiskJson {
  riskLevel?: string;
  reasoning?: string;
  recommendedActions?: string[];
  shouldEscalateToOwner?: boolean;
  shouldEscalateToHrbp?: boolean;
  detectedIssues?: string[];
  confidence?: number;
}

const RISK_DETECT_PROMPT = (
  candidate: any,
  feedback: string,
  feedbackSource: string,
  recentComms: any[],
  contractMonthsLeft: number | null,
) => `
请基于以下信息,评估反馈中的风险等级。

## 候选人
- 姓名: ${candidate.name}
- 入职公司: ${candidate.currentCompany || "未知"}
- 入职职位: ${candidate.currentPosition || "未知"}
- 职级: ${candidate.currentLevel || "未知"}
- 简历 red flag: ${candidate.redFlagSignals || "[]"}
- 软技能: ${candidate.softSkillsSignals || "[]"}

## 反馈来源
${feedbackSource} (advisor=顾问录入 / client=客户直接反馈 / candidate=候选人自述)

## 反馈原文
"""
${feedback}
"""

## 剩余保证期
${contractMonthsLeft === null ? "未知" : `${contractMonthsLeft} 个月`}

## 历史沟通 (最近 ${recentComms.length} 条)
${recentComms.slice(0, 5).map((c, i) => `[${i + 1}] ${c.occurredAt || ""} (${c.type || ""}) ${c.subject || ""}\n${c.content || ""}`).join("\n\n") || "无"}

## 输出 JSON Schema
{
  "riskLevel": "low|medium|high|critical",
  "reasoning": "1-2 句话解释为什么是这个等级",
  "recommendedActions": [
    "立即动作 1",
    "立即动作 2"
  ],
  "shouldEscalateToOwner": true|false,
  "shouldEscalateToHrbp": true|false,
  "detectedIssues": [
    "关键风险点 1",
    "关键风险点 2"
  ],
  "confidence": 0.85
}

## 决策规则
- 反馈里出现 "离职" / "辞职" / "已离开" / "办手续" / "想换工作" → 至少 high
- 反馈里出现 "客户要求换人" / "严重不满" / "投诉" → critical
- 反馈里出现 "适应慢" / "沟通少" / "态度消极" → medium
- 反馈里出现 "一切正常" / "很满意" / "融入快" → low
- 距离保证期结束 < 1 个月且风险 ≥ medium → shouldEscalateToOwner=true
- critical → shouldEscalateToHrbp=true, shouldEscalateToOwner=true
- confidence: 信号越明确越高 (0.9+ 强烈信号, 0.5-0.9 部分推断, <0.5 模糊)`;

// ============== LLM Prompt: 入职检查节点 (30/60/90/180) ==============

const SYSTEM_PROMPT_CHECKIN = `你是一位资深猎头 CSM,根据候选人的入职阶段,生成针对性的检查节点建议。
不同阶段的关注重点:
- 30 天: 适应期 (团队融入, 试用期目标, 第一印象反馈)
- 60 天: 稳定期 (上手程度, 客户评价, 风险信号)
- 90 天: 试用期结束 / 保证期中段 (转正, 价值贡献, 客户满意度)
- 180 天: 保证期结束 (深度融入, 长期稳定性, 项目价值)

请严格按 JSON Schema 输出。`;

export { SYSTEM_PROMPT_CHECKIN };

export interface LlmCheckinJson {
  focusAreas?: string[];
  advisorQuestions?: string[];
  clientQuestions?: string[];
  riskLevel?: string;
  stageSummary?: string;
  confidence?: number;
}

const CHECKIN_PROMPT = (
  candidate: any,
  project: any,
  dayMilestone: number,
  recentComms: any[],
) => `
请基于以下信息,生成第 ${dayMilestone} 天检查节点的建议。

## 候选人
- 姓名: ${candidate.name}
- 入职公司: ${candidate.currentCompany || "未知"}
- 入职职位: ${candidate.currentPosition || "未知"}
- red flag: ${candidate.redFlagSignals || "[]"}
- 软技能: ${candidate.softSkillsSignals || "[]"}

## 项目
- 客户: ${project?.clientName || project?.title || "未指定"}
- 职位: ${project?.position || "未指定"}
- 行业: ${project?.clientIndustry || "未指定"}

## 最近沟通 (${recentComms.length} 条)
${recentComms.slice(0, 5).map((c, i) => `[${i + 1}] ${c.occurredAt || ""} (${c.type || ""}) ${c.subject || ""}\n${c.content || ""}`).join("\n\n") || "无"}

## 输出 JSON Schema
{
  "focusAreas": [
    "本阶段重点关注 1",
    "本阶段重点关注 2"
  ],
  "advisorQuestions": [
    "顾问应问候选人的问题 1",
    "顾问应问候选人的问题 2"
  ],
  "clientQuestions": [
    "顾问应问客户的问题 1"
  ],
  "riskLevel": "low|medium|high|critical",
  "stageSummary": "1 句话总结该阶段",
  "confidence": 0.85
}

## 风险判断提示
- 若历史沟通中已有负面信号, → 适当上调 riskLevel
- 30 天若候选人/客户反馈都正面 → low
- 60 天若客户评价模糊,候选人表达过想换 → medium
- 90 天试用期失败或客户要求换 → high
- 180 天候选人已离职 → critical`;

// ============== 工具函数: 解码 SQLite String 字段 + 风险等级归一 ==============

/** 解码 SQLite JSON String 字段 (defensive)
 *
 *  2026-11-29 第九轮: 原来只认 JSON 数组串, 逗号串/斜杠串一律 catch 成 []。
 *  现在委托给 parseStringList, 与其它读取点同一口径 (见 ingest-fields 里的说明)。 */
export function decodeArr(s: string | null | undefined): string[] {
  return parseStringList(s);
}

/** 风险等级归一 (low/medium/high/critical, 失败降级 low) */
export function normalizeRiskLevel(raw: string | undefined | null): RiskLevel {
  const r = String(raw || "").trim().toLowerCase();
  if (r === "low" || r === "medium" || r === "high" || r === "critical") {
    return r;
  }
  return "low";
}

// ============== Export PROMPT 模板 (post-hire-llm.ts 内部用) ==============

export { FOLLOWUP_PLAN_PROMPT, RISK_DETECT_PROMPT, CHECKIN_PROMPT };
