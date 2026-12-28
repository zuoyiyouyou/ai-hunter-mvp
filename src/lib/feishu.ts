// 飞书集成 - 消息推送 + 卡片发送
// 用 lark-cli (已配好) 调用飞书 Open API
// 文档: https://open.feishu.cn/document/server-docs/im-v1/message/create

import { exec } from "child_process";
import { promisify } from "util";

const execAsync = promisify(exec);

export type FeishuMsgType = "text" | "post" | "interactive";

export interface FeishuSendOptions {
  // 接收者: user_open_id / chat_id / email / department_id
  receiveId: string;
  receiveIdType?: "open_id" | "chat_id" | "email";
  msgType?: FeishuMsgType;
  // text 消息内容
  text?: string;
  // interactive 卡片内容(完整 JSON)
  card?: Record<string, any>;
  // 静默发送(不抛错)
  silent?: boolean;
}

/** 默认接收人: 只从环境变量读取 (源码里不写死 open_id) */
function defaultReceiveId(): string {
  return process.env.FEISHU_AI_HUNTER_USER_OPEN_ID || "";
}

export async function sendFeishuText(text: string, receiveId: string = defaultReceiveId()) {
  return sendFeishu({ receiveId, text });
}

export async function sendFeishuCard(card: Record<string, any>, receiveId: string = defaultReceiveId()) {
  return sendFeishu({ receiveId, card, msgType: "interactive" });
}

export async function sendFeishu(opts: FeishuSendOptions): Promise<{ ok: boolean; messageId?: string; error?: string }> {
  if (!opts.receiveId) {
    return { ok: false, error: "未配置飞书接收人 open_id (设置 FEISHU_AI_HUNTER_USER_OPEN_ID 或显式传入 receiveId)" };
  }
  try {
    let args: string[];
    if (opts.msgType === "interactive" && opts.card) {
      // 交互卡片: --content 'card JSON' --msg-type interactive
      args = [
        "--as", "bot",
        "--user-id", opts.receiveId,
        "--msg-type", "interactive",
        "--content", JSON.stringify(opts.card),
      ];
    } else if (opts.text) {
      // 文本消息: --text 'plain text'(自动 wrap)
      args = [
        "--as", "bot",
        "--user-id", opts.receiveId,
        "--text", opts.text,
      ];
    } else {
      throw new Error("Either text or card must be provided");
    }

    const cmd = `lark-cli im +messages-send ${args.map(a => `'${a.replace(/'/g, "'\\''")}'`).join(" ")}`;
    const { stdout } = await execAsync(cmd, { timeout: 15000 });
    const result = JSON.parse(stdout);
    if (result.ok !== false && (result.code === 0 || result.message_id || result.data?.message_id)) {
      return { ok: true, messageId: result.data?.message_id || result.message_id };
    }
    return { ok: false, error: result.msg || result.message || "Unknown error" };
  } catch (e: any) {
    if (opts.silent) return { ok: false, error: e?.message };
    console.error("[Feishu send error]", e?.message);
    return { ok: false, error: e?.message };
  }
}

// =========================================================
// 预制卡片模板
// =========================================================

// AI 评估完成通知
export function buildAssessmentCard(data: {
  candidateName: string;
  projectName: string;
  score: number;
  level: string;
  matchBreakdown: any;
  summary: string;
  url?: string;
}) {
  return {
    config: { wide_screen_mode: true },
    header: {
      template: data.level === "S" ? "green" : data.level === "A" ? "blue" : "orange",
      title: { content: `🎯 AI 评估完成 · ${data.candidateName}`, tag: "text" },
    },
    elements: [
      {
        tag: "div",
        fields: [
          { is_short: true, text: { content: `**项目**\n${data.projectName}`, tag: "lark_md" } },
          { is_short: true, text: { content: `**匹配度**\n${data.score} 分 (${data.level} 级)`, tag: "lark_md" } },
        ],
      },
      { tag: "hr" },
      {
        tag: "div",
        text: { content: `**匹配详情**\n${JSON.stringify(data.matchBreakdown, null, 2)}`, tag: "lark_md" },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: { content: `💡 **AI 解读**\n${data.summary}`, tag: "lark_md" },
      },
    ],
    ...(data.url ? {
      actions: [{
        tag: "button",
        text: { content: "查看完整评估", tag: "lark_md" },
        type: "primary",
        url: data.url,
      }],
    } : {}),
  };
}

// 项目进展通知
export function buildProjectProgressCard(data: {
  projectName: string;
  stage: string;
  candidateName: string;
  nextAction: string;
  url?: string;
}) {
  return {
    config: { wide_screen_mode: true },
    header: {
      template: "blue",
      title: { content: `📊 项目进展 · ${data.projectName}`, tag: "text" },
    },
    elements: [
      { tag: "div", text: { content: `**${data.candidateName}** 状态更新为 **${data.stage}**`, tag: "lark_md" } },
      { tag: "hr" },
      { tag: "div", text: { content: `🎯 **下一步**\n${data.nextAction}`, tag: "lark_md" } },
    ],
    ...(data.url ? {
      actions: [{
        tag: "button",
        text: { content: "查看项目", tag: "lark_md" },
        type: "primary",
        url: data.url,
      }],
    } : {}),
  };
}

// OKR 落后预警
export function buildOkrAlertCard(data: {
  userName: string;
  objective: string;
  progress: number;
  health: string;
  period: string;
  url?: string;
}) {
  return {
    config: { wide_screen_mode: true },
    header: {
      template: data.health === "behind" ? "red" : "orange",
      title: { content: `⚠️ OKR 预警 · ${data.userName}`, tag: "text" },
    },
    elements: [
      { tag: "div", text: { content: `**${data.objective}**`, tag: "lark_md" } },
      { tag: "div", text: { content: `**当前进度**\n${Math.round(data.progress * 100)}%`, tag: "lark_md" } },
      { tag: "div", text: { content: `**周期**\n${data.period}`, tag: "lark_md" } },
      { tag: "div", text: { content: `🔴 **健康度**\n${data.health === "behind" ? "严重落后" : "需关注"}`, tag: "lark_md" } },
    ],
    ...(data.url ? {
      actions: [{
        tag: "button",
        text: { content: "查看 OKR", tag: "lark_md" },
        type: "primary",
        url: data.url,
      }],
    } : {}),
  };
}

// =========================================================
// 快捷通知 API
// =========================================================

export async function notifyAssessmentComplete(data: {
  candidateName: string;
  projectName: string;
  score: number;
  level: string;
  matchBreakdown: any;
  summary: string;
  url?: string;
}) {
  const card = buildAssessmentCard(data);
  return sendFeishuCard(card);
}

export async function notifyProjectProgress(data: {
  projectName: string;
  stage: string;
  candidateName: string;
  nextAction: string;
  url?: string;
}) {
  const card = buildProjectProgressCard(data);
  return sendFeishuCard(card);
}

export async function notifyOkrAlert(data: {
  userName: string;
  objective: string;
  progress: number;
  health: string;
  period: string;
  url?: string;
}) {
  const card = buildOkrAlertCard(data);
  return sendFeishuCard(card);
}

// =========================================================
// M5 P4 P2 通知触发点 (2026-09-02 维护者拍板)
// 任务截止提醒: dueDate ≤ 24h 的 NEEDS-ACTION / IN-PROCESS 任务
// =========================================================
export function buildTaskDueCard(data: {
  taskId: string;
  title: string;
  dueDate: string | null;
  priority: number;
  status: string;
  candidateName: string | null;
  hoursLeft: number | null;
  url?: string;
}) {
  const overdue = data.hoursLeft !== null && data.hoursLeft < 0;
  const isToday = data.hoursLeft !== null && data.hoursLeft >= 0 && data.hoursLeft <= 24;
  const template = overdue ? "red" : isToday ? "orange" : "blue";
  const headerText = overdue
    ? `⚠️ 任务已逾期 · ${data.title.slice(0, 30)}`
    : `⏰ 任务即将到期 · ${data.title.slice(0, 30)}`;

  const hoursText = data.hoursLeft === null
    ? "无截止"
    : overdue
      ? `已逾期 ${Math.abs(data.hoursLeft)} 小时`
      : data.hoursLeft === 0
        ? "今日截止"
        : `还剩 ${data.hoursLeft} 小时`;

  const priLabel = data.priority <= 2 ? "P1 🔥" : data.priority <= 5 ? "P5" : `P${data.priority}`;

  return {
    config: { wide_screen_mode: true },
    header: {
      template,
      title: { content: headerText, tag: "text" },
    },
    elements: [
      {
        tag: "div",
        fields: [
          { is_short: true, text: { content: `**优先级**\n${priLabel}`, tag: "lark_md" } },
          { is_short: true, text: { content: `**状态**\n${data.status === "IN-PROCESS" ? "进行中" : "待办"}`, tag: "lark_md" } },
        ],
      },
      { tag: "hr" },
      {
        tag: "div",
        text: {
          content: `📝 **任务**: ${data.title}\n` +
            `⏱️ **${hoursText}**\n` +
            (data.candidateName ? `👤 **关联候选人**: ${data.candidateName}\n` : "") +
            (data.dueDate ? `📅 **截止**: ${new Date(data.dueDate).toLocaleString("zh-CN")}` : ""),
          tag: "lark_md",
        },
      },
    ],
    actions: [{
      tag: "button",
      text: { content: "查看任务", tag: "lark_md" },
      type: "primary",
      url: data.url || `https://aihunter.example.com/tasks?status=${data.status}`,
    }],
  };
}

/** 任务截止提醒: 给 owner 推送 + 返回 sendFeishuCard 结果 */
export async function notifyTaskDue(data: {
  taskId: string;
  title: string;
  dueDate: string | null;
  priority: number;
  status: string;
  candidateName: string | null;
  hoursLeft: number | null;
  receiveId?: string;
  url?: string;
}) {
  const card = buildTaskDueCard(data);
  return sendFeishuCard(card, data.receiveId);
}

// =========================================================
// M5 P4 P2 通知触发点 (2026-09-02 维护者 22:39 继续)
// 候选 stage 变化: 5 列看板 stage 5 → 推送 leader
// =========================================================
const STAGE_LABEL: Record<string, string> = {
  sourced: "已寻访",
  contacted: "已沟通",
  interviewing: "面试中",
  offered: "Offer 阶段",
  placed: "已入职",
};

const STAGE_COLOR: Record<string, string> = {
  sourced: "grey",
  contacted: "blue",
  interviewing: "orange",
  offered: "orange",
  placed: "green",
};

export function buildCandidateStageCard(data: {
  projectId: string;
  projectTitle: string;
  candidateId: string;
  candidateName: string;
  currentCompany: string | null;
  currentPosition: string | null;
  fromStage: string;
  toStage: string;
  byUserName: string;
  url?: string;
}) {
  const fromLabel = STAGE_LABEL[data.fromStage] ?? data.fromStage;
  const toLabel = STAGE_LABEL[data.toStage] ?? data.toStage;
  const template = STAGE_COLOR[data.toStage] ?? "blue";
  // 关键 stage 高亮: offered / placed
  const isKey = data.toStage === "offered" || data.toStage === "placed";
  const headerEmoji = isKey ? "🎯" : data.toStage === "interviewing" ? "📞" : "👤";
  const headerText = isKey
    ? `${headerEmoji} 候选进入关键阶段 · ${data.candidateName.slice(0, 20)}`
    : `${headerEmoji} 候选 stage 更新 · ${data.candidateName.slice(0, 20)}`;

  return {
    config: { wide_screen_mode: true },
    header: {
      template,
      title: { content: headerText, tag: "text" },
    },
    elements: [
      {
        tag: "div",
        fields: [
          { is_short: true, text: { content: `**候选人**\n${data.candidateName}`, tag: "lark_md" } },
          { is_short: true, text: { content: `**项目**\n${data.projectTitle}`, tag: "lark_md" } },
        ],
      },
      ...(data.currentCompany || data.currentPosition ? [{
        tag: "div",
        text: {
          content: `🏢 **现职**: ${data.currentCompany ?? "—"} ${data.currentPosition ? `· ${data.currentPosition}` : ""}`,
          tag: "lark_md",
        },
      } as any] : []),
      { tag: "hr" },
      {
        tag: "div",
        text: {
          content: `📊 **阶段变化**: ${fromLabel} → **${toLabel}**\n` +
            `👤 **操作人**: ${data.byUserName}`,
          tag: "lark_md",
        },
      },
    ],
    actions: [{
      tag: "button",
      text: { content: "查看 Kanban", tag: "lark_md" },
      type: "primary",
      url: data.url || `https://aihunter.example.com/projects/${data.projectId}/kanban`,
    }],
  };
}

/** 候选 stage 变化: 给 leader 推送 */
export async function notifyCandidateStage(data: {
  projectId: string;
  projectTitle: string;
  candidateId: string;
  candidateName: string;
  currentCompany: string | null;
  currentPosition: string | null;
  fromStage: string;
  toStage: string;
  byUserName: string;
  receiveId?: string;
  url?: string;
}) {
  const card = buildCandidateStageCard(data);
  return sendFeishuCard(card, data.receiveId);
}

// =========================================================
// M5 P4 P2 通知触发点 (2026-09-03 维护者 11:58 继续)
// Offer 状态变化: accepted / invoiced / closed 三个关键节点
// =========================================================
const OFFER_STATUS_INFO: Record<string, { label: string; emoji: string; color: string; summary: string }> = {
  draft:   { label: "草稿",     emoji: "📝", color: "grey",   summary: "出 Offer 草稿" },
  issued:  { label: "已发出",   emoji: "📨", color: "blue",   summary: "Offer 已发出, 等候选人确认" },
  accepted: { label: "已接受",   emoji: "🎉", color: "green",  summary: "Offer 被候选人接受!" },
  invoiced: { label: "已开票",   emoji: "📄", color: "orange", summary: "Offer 申请发票" },
  closed:  { label: "已入职",   emoji: "✅", color: "green",  summary: "Offer 流程关闭 (候选人入职)" },
};

export function buildOfferStatusCard(data: {
  offerId: string;
  candidateName: string;
  candidateId: string;
  projectId: string;
  projectTitle: string;
  position: string;
  salary: number;
  status: string;
  fromStatus?: string;
  byUserName?: string;
  note?: string;
  url?: string;
}) {
  const info = OFFER_STATUS_INFO[data.status] ?? { label: data.status, emoji: "📌", color: "blue", summary: "Offer 状态变化" };
  const fromInfo = data.fromStatus ? OFFER_STATUS_INFO[data.fromStatus] : null;
  const salaryStr = data.salary >= 10000
    ? `${(data.salary / 10000).toFixed(1)} 万`
    : `${data.salary} 元`;

  const headerText = `${info.emoji} Offer ${info.label} · ${data.candidateName.slice(0, 20)}`;

  return {
    config: { wide_screen_mode: true },
    header: {
      template: info.color,
      title: { content: headerText, tag: "text" },
    },
    elements: [
      {
        tag: "div",
        fields: [
          { is_short: true, text: { content: `**候选人**\n${data.candidateName}`, tag: "lark_md" } },
          { is_short: true, text: { content: `**项目**\n${data.projectTitle}`, tag: "lark_md" } },
        ],
      },
      { tag: "hr" },
      {
        tag: "div",
        text: {
          content: `💼 **岗位**: ${data.position}\n` +
            `💰 **薪资**: ${salaryStr}/年\n` +
            (fromInfo ? `🔄 **状态变化**: ${fromInfo.label} → **${info.label}**\n` : `📊 **状态**: ${info.label}\n`) +
            (data.byUserName ? `👤 **操作人**: ${data.byUserName}` : ""),
          tag: "lark_md",
        },
      },
      ...(data.note ? [{
        tag: "div",
        text: { content: `💡 **备注**: ${data.note}`, tag: "lark_md" },
      } as any] : []),
    ],
    actions: [{
      tag: "button",
      text: { content: "查看 Offer", tag: "lark_md" },
      type: "primary",
      url: data.url || `https://aihunter.example.com/advisor/offers/${data.offerId}`,
    }],
  };
}

/** Offer 状态变化: 给 createdBy/ownerConsultant/project owner/leader 推送 */
export async function notifyOfferStatus(data: {
  offerId: string;
  candidateName: string;
  candidateId: string;
  projectId: string;
  projectTitle: string;
  position: string;
  salary: number;
  status: string;
  fromStatus?: string;
  byUserName?: string;
  note?: string;
  receiveId?: string;
  url?: string;
}) {
  const card = buildOfferStatusCard(data);
  return sendFeishuCard(card, data.receiveId);
}

// =========================================================
// M5 P4 R2 实战应用 (2026-09-03 维护者继续)
// 通知模板: 推荐报告 / maimai 批量导入 → 给 leader
// =========================================================
export function buildRecommendationCard(data: {
  projectId: string;
  projectTitle: string;
  candidateId: string;
  candidateName: string;
  reportUrl: string | null;
  byUserName: string;
  url?: string;
}) {
  return {
    config: { wide_screen_mode: true },
    header: {
      template: "blue",
      title: { content: `📨 新推荐报告 · ${data.candidateName.slice(0, 20)}`, tag: "text" },
    },
    elements: [
      {
        tag: "div",
        fields: [
          { is_short: true, text: { content: `**候选人**\n${data.candidateName}`, tag: "lark_md" } },
          { is_short: true, text: { content: `**项目**\n${data.projectTitle}`, tag: "lark_md" } },
        ],
      },
      { tag: "hr" },
      {
        tag: "div",
        text: {
          content: `📊 **顾问向项目发出推荐报告**\n👤 **操作人**: ${data.byUserName}\n请关注: 客户已读/约面/拒绝 反馈 → /recommendations 看板`,
          tag: "lark_md",
        },
      },
    ],
    actions: data.reportUrl ? [{
      tag: "button",
      text: { content: "查看推荐报告 ↗", tag: "lark_md" },
      type: "primary",
      url: data.reportUrl,
    }] : [{
      tag: "button",
      text: { content: "查看反馈看板", tag: "lark_md" },
      type: "primary",
      url: data.url || `https://aihunter.example.com/recommendations`,
    }],
  };
}

/** 推荐报告状态变化通知 (R2 PATCH 端点) — 通知发报告的人 (advisor) */
export function buildRecommendationStatusCard(data: {
  projectId: string;
  projectTitle: string;
  candidateName: string;
  oldStatus: string;
  newStatus: string;
  byUserName: string;
}) {
  const statusLabel: Record<string, string> = {
    sent: "已发送",
    read: "已读",
    interview: "约面",
    rejected: "拒绝",
  };
  const newLabel = statusLabel[data.newStatus] ?? data.newStatus;
  const color = data.newStatus === "rejected" ? "red" : data.newStatus === "interview" ? "green" : "blue";
  return {
    config: { wide_screen_mode: true },
    header: {
      template: color,
      title: { content: `📬 推荐反馈 · ${newLabel} · ${data.candidateName.slice(0, 20)}`, tag: "text" },
    },
    elements: [
      {
        tag: "div",
        fields: [
          { is_short: true, text: { content: `**候选人**\n${data.candidateName}`, tag: "lark_md" } },
          { is_short: true, text: { content: `**项目**\n${data.projectTitle}`, tag: "lark_md" } },
        ],
      },
      { tag: "hr" },
      {
        tag: "div",
        text: {
          content: `🔄 **状态变化**: ${statusLabel[data.oldStatus] ?? data.oldStatus} → **${newLabel}**\n👤 **操作人**: ${data.byUserName}`,
          tag: "lark_md",
        },
      },
    ],
    actions: [{
      tag: "button",
      text: { content: "查看反馈看板", tag: "lark_md" },
      type: "primary",
      url: `https://aihunter.example.com/recommendations`,
    }],
  };
}

/** 批量 Mapping 导入通知 (R1 maimai 端点) */
export function buildMaimiImportCard(data: {
  projectId: string;
  projectTitle: string;
  byUserName: string;
  companiesCreated: number;
  companiesExisted: number;
  targetsCreated: number;
  targetsExisted: number;
}) {
  const totalNew = data.companiesCreated + data.targetsCreated;
  if (totalNew === 0) {
    return null;  // 全部已存在, 不打扰
  }
  return {
    config: { wide_screen_mode: true },
    header: {
      template: "blue",
      title: { content: `📥 脉脉批量导入 · ${data.companiesCreated} 公司 + ${data.targetsCreated} 人`, tag: "text" },
    },
    elements: [
      {
        tag: "div",
        fields: [
          { is_short: true, text: { content: `**项目**\n${data.projectTitle}`, tag: "lark_md" } },
          { is_short: true, text: { content: `**操作人**\n${data.byUserName}`, tag: "lark_md" } },
        ],
      },
      { tag: "hr" },
      {
        tag: "div",
        text: {
          content: `🏢 **公司**: 新建 ${data.companiesCreated} · 已存在 ${data.companiesExisted}\n👥 **目标人选**: 新建 ${data.targetsCreated} · 已存在 ${data.targetsExisted}`,
          tag: "lark_md",
        },
      },
    ],
    actions: [{
      tag: "button",
      text: { content: "查看 Mapping", tag: "lark_md" },
      type: "primary",
      url: `https://aihunter.example.com/projects/${data.projectId}/mapping`,
    }],
  };
}
