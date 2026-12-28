// AI Hunter · 工具 #8: 入职后智能跟进
// post-hire-cards.ts (D-12 refactor 阶段 3, 2026-08-18)
//
// 原 post-hire.ts L1181-1820 拆分
// 内容: RISK_TEMPLATE + RISK_LABEL + 6 个 build*Card 函数
// 0 prisma 依赖 (纯 P1 卡片 JSON 构造)
//
// 关联:
//   - post-hire-llm.ts: escalateNotifications / sendCheckinNotifications / sendFollowupReminder 调这些 build*Card
//   - post-hire.ts: 主入口 re-export

import type { RiskLevel, DayMilestone } from "./post-hire-types.ts";

// ============== 飞书卡片: 风险通知 ==============

const RISK_TEMPLATE: Record<RiskLevel, "green" | "blue" | "orange" | "red"> = {
  low: "green",
  medium: "blue",
  high: "orange",
  critical: "red",
};

const RISK_LABEL: Record<RiskLevel, string> = {
  low: "低风险",
  medium: "中风险 · 需关注",
  high: "高风险 · 需立即跟进",
  critical: "紧急 · 立即处理",
};

export function buildAdvisorRiskCard(input: {
  candidate: any;
  riskLevel: RiskLevel;
  reasoning: string;
  detectedIssues: string[];
  recommendedActions: string[];
  feedback: string;
  feedbackSource: string;
  shouldEscalateToOwner: boolean;
  shouldEscalateToHrbp: boolean;
}): Record<string, unknown> {
  const c = input.candidate;
  const issuesText = input.detectedIssues.length
    ? input.detectedIssues.map((s) => `- ${s}`).join("\n")
    : "- (无明显风险点)";
  const actionsText = input.recommendedActions.length
    ? input.recommendedActions.map((a, i) => `${i + 1}. ${a}`).join("\n")
    : "1. 持续跟进";
  const escalateText = [
    input.shouldEscalateToHrbp ? "已通知 HRBP / 部门负责人" : null,
    input.shouldEscalateToOwner ? "已通知项目负责人" : null,
  ].filter(Boolean).join(" · ") || "无需升级";

  return {
    config: { wide_screen_mode: true },
    header: {
      template: RISK_TEMPLATE[input.riskLevel],
      title: {
        tag: "plain_text",
        content: `入职风险 · ${RISK_LABEL[input.riskLevel]} · ${c.name}`,
      },
    },
    elements: [
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `**风险等级** · ${RISK_LABEL[input.riskLevel]}\n**来源** · ${input.feedbackSource}\n\n${input.reasoning || "（无解释）"}`,
        },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `**候选人** · ${c.name} (${c.currentCompany || "?"} / ${c.currentPosition || "?"})\n**反馈原文**\n> ${input.feedback.slice(0, 500)}`,
        },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `**检测到的风险点**\n${issuesText}\n\n**建议动作**\n${actionsText}`,
        },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: { tag: "lark_md", content: `**升级状态** · ${escalateText}` },
      },
      { tag: "hr" },
      {
        tag: "note",
        elements: [{ tag: "plain_text", content: "AI Hunter · 入职风险检测 · v1.0" }],
      },
    ],
  };
}

export function buildProjectOwnerRiskCard(input: {
  candidate: any;
  project: any;
  riskLevel: RiskLevel;
  reasoning: string;
  detectedIssues: string[];
  recommendedActions: string[];
  feedback: string;
}): Record<string, unknown> {
  const c = input.candidate;
  const p = input.project;
  return {
    config: { wide_screen_mode: true },
    header: {
      template: RISK_TEMPLATE[input.riskLevel],
      title: {
        tag: "plain_text",
        content: `客户回访预警 · ${RISK_LABEL[input.riskLevel]} · ${c.name}`,
      },
    },
    elements: [
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `**风险等级** · ${RISK_LABEL[input.riskLevel]}\n**项目** · ${p?.title || "?"}\n**客户** · ${p?.client?.name || "?"}\n\n${input.reasoning || "（无解释）"}`,
        },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `**候选人** · ${c.name} (${c.currentPosition || "?"})\n**反馈摘要**\n> ${input.feedback.slice(0, 300)}`,
        },
      },
      ...(input.detectedIssues.length
        ? [
            { tag: "hr" as const },
            {
              tag: "div" as const,
              text: {
                tag: "lark_md" as const,
                content: `**风险点**\n${input.detectedIssues.map((s) => `- ${s}`).join("\n")}`,
              },
            },
          ]
        : []),
      { tag: "hr" },
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: "**建议**\n请顾问尽快联系您沟通候选人的具体情况,共同评估后续动作。",
        },
      },
      { tag: "hr" },
      {
        tag: "note",
        elements: [{ tag: "plain_text", content: "AI Hunter · 入职风险升级 · v1.0" }],
      },
    ],
  };
}

export function buildHrbpRiskCard(input: {
  candidate: any;
  project: any;
  riskLevel: RiskLevel;
  reasoning: string;
  detectedIssues: string[];
  recommendedActions: string[];
  feedback: string;
}): Record<string, unknown> {
  const c = input.candidate;
  const p = input.project;
  return {
    config: { wide_screen_mode: true },
    header: {
      template: "red",
      title: {
        tag: "plain_text",
        content: `CRITICAL · 紧急风险 · ${c.name}`,
      },
    },
    elements: [
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `**紧急 · 部门负责人介入**\n\n${input.reasoning || "（无解释）"}`,
        },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `**候选人** · ${c.name} (${c.currentPosition || "?"})\n**客户** · ${p?.client?.name || "?"}\n**项目** · ${p?.title || "?"}\n\n**反馈全文**\n> ${input.feedback.slice(0, 800)}`,
        },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `**关键风险点**\n${input.detectedIssues.map((s) => `- ${s}`).join("\n") || "- (无)"}\n\n**建议立即动作**\n${input.recommendedActions.map((a, i) => `${i + 1}. ${a}`).join("\n") || "1. 持续跟进"}`,
        },
      },
      { tag: "hr" },
      {
        tag: "note",
        elements: [{ tag: "plain_text", content: "AI Hunter · 入职风险 CRITICAL · 已升级到 HRBP" }],
      },
    ],
  };
}

// ============== 飞书卡片: 月度回访建议 ==============

export function buildAdvisorFollowupCard(input: {
  candidate: any;
  project: any;
  month: number;
  topics: string[];
  riskLevel: RiskLevel;
  talkingPoints: string[];
  escalationTriggers: string[];
  overallAssessment: string;
  hireDate: string;
  contractMonths: number;
}): Record<string, unknown> {
  const c = input.candidate;
  const p = input.project;
  const hireDate = new Date(input.hireDate);
  const days = Math.floor((Date.now() - hireDate.getTime()) / (1000 * 60 * 60 * 24));
  const topicsText = input.topics.length
    ? input.topics.map((t) => `- ${t}`).join("\n")
    : "- (无)";
  const talkingText = input.talkingPoints.length
    ? input.talkingPoints.map((t, i) => `${i + 1}. ${t}`).join("\n")
    : "1. 询问工作适应情况";
  const triggersText = input.escalationTriggers.length
    ? input.escalationTriggers.map((t) => `- ${t}`).join("\n")
    : "- 候选人/客户反馈正常则无需升级";

  return {
    config: { wide_screen_mode: true },
    header: {
      template: RISK_TEMPLATE[input.riskLevel],
      title: {
        tag: "plain_text",
        content: `入职回访 · ${input.month} 月 · ${c.name}`,
      },
    },
    elements: [
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `**入职公司** · ${p?.client?.name || c.currentCompany || "未指定"}\n**入职职位** · ${c.currentPosition || "未指定"}\n**入职天数** · ${days} 天\n**保证期** · ${input.contractMonths} 个月\n\n**整体评估**\n${input.overallAssessment || "（无）"}`,
        },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `**本月关注点**\n${topicsText}`,
        },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `**回访话术建议**\n${talkingText}`,
        },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `**升级触发**\n${triggersText}`,
        },
      },
      { tag: "hr" },
      {
        tag: "note",
        elements: [{ tag: "plain_text", content: "AI Hunter · 入职回访建议 · v1.0" }],
      },
    ],
  };
}

export function buildProjectOwnerFollowupCard(input: {
  candidate: any;
  project: any;
  month: number;
  topics: string[];
  hireDate: string;
  contractMonths: number;
}): Record<string, unknown> {
  const c = input.candidate;
  const p = input.project;
  const hireDate = new Date(input.hireDate);
  const days = Math.floor((Date.now() - hireDate.getTime()) / (1000 * 60 * 60 * 24));
  const topicsText = input.topics.length
    ? input.topics.map((t) => `- ${t}`).join("\n")
    : "- (无)";
  const guaranteeLeft = Math.max(0, input.contractMonths * 30 - days);

  return {
    config: { wide_screen_mode: true },
    header: {
      template: "blue",
      title: {
        tag: "plain_text",
        content: `客户回访 · ${input.month} 月 · ${c.name}`,
      },
    },
    elements: [
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `**入职公司** · ${p?.client?.name || c.currentCompany || "未指定"}\n**入职职位** · ${c.currentPosition || "未指定"}\n**入职天数** · ${days} 天\n**保证期剩余** · ${guaranteeLeft} 天`,
        },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `**建议客户回访 (由顾问联系您)**\n1. 候选人在团队适应情况\n2. 试用期目标设定 / 进展\n3. 客户侧评价 (S/A/B/C)\n\n**本月关注点**\n${topicsText}`,
        },
      },
      { tag: "hr" },
      {
        tag: "note",
        elements: [{ tag: "plain_text", content: "AI Hunter · 客户回访提醒 · v1.0" }],
      },
    ],
  };
}

// ============== 飞书卡片: 入职检查节点 ==============

export interface SendCheckinCardInput {
  candidate: any;
  project: any;
  dayMilestone: DayMilestone;
  content: {
    focusAreas: string[];
    advisorQuestions: string[];
    clientQuestions: string[];
    riskLevel: RiskLevel;
    stageSummary: string;
  };
}

export function buildAdvisorCheckinCard(input: SendCheckinCardInput): Record<string, unknown> {
  const { candidate, project, dayMilestone, content } = input;
  const c = candidate;
  return {
    config: { wide_screen_mode: true },
    header: {
      template: RISK_TEMPLATE[content.riskLevel],
      title: {
        tag: "plain_text",
        content: `${dayMilestone} 天检查节点 · ${c.name}`,
      },
    },
    elements: [
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `**阶段总结** · ${content.stageSummary || "（无）"}\n\n**风险等级** · ${RISK_LABEL[content.riskLevel]}\n**项目** · ${project?.title || "未指定"}\n**客户** · ${project?.client?.name || "未指定"}`,
        },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `**重点关注**\n${content.focusAreas.map((t) => `- ${t}`).join("\n") || "- (无)"}`,
        },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `**顾问应问候选人的问题**\n${content.advisorQuestions.map((q, i) => `${i + 1}. ${q}`).join("\n") || "1. 询问工作适应情况"}`,
        },
      },
      ...(content.clientQuestions.length
        ? [
            { tag: "hr" as const },
            {
              tag: "div" as const,
              text: {
                tag: "lark_md" as const,
                content: `**顾问应问客户的问题**\n${content.clientQuestions.map((q, i) => `${i + 1}. ${q}`).join("\n")}`,
              },
            },
          ]
        : []),
      { tag: "hr" },
      {
        tag: "note",
        elements: [{ tag: "plain_text", content: "AI Hunter · 入职检查节点 · v1.0" }],
      },
    ],
  };
}

export function buildProjectOwnerCheckinCard(input: SendCheckinCardInput): Record<string, unknown> {
  const { candidate, project, dayMilestone, content } = input;
  const c = candidate;
  return {
    config: { wide_screen_mode: true },
    header: {
      template: RISK_TEMPLATE[content.riskLevel],
      title: {
        tag: "plain_text",
        content: `${dayMilestone} 天客户回访 · ${c.name}`,
      },
    },
    elements: [
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `**阶段总结** · ${content.stageSummary || "（无）"}\n\n**风险等级** · ${RISK_LABEL[content.riskLevel]}\n**候选人** · ${c.name} (${c.currentPosition || "?"})\n**客户** · ${project?.client?.name || "未指定"}`,
        },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `**建议客户回访 (由顾问联系您)**\n1. 候选人在团队适应情况\n2. 试用期目标 / 价值贡献\n3. 客户侧评价 (S/A/B/C)\n\n**重点关注**\n${content.focusAreas.map((t) => `- ${t}`).join("\n") || "- (无)"}`,
        },
      },
      { tag: "hr" },
      {
        tag: "note",
        elements: [{ tag: "plain_text", content: "AI Hunter · 客户回访提醒 · v1.0" }],
      },
    ],
  };
}
