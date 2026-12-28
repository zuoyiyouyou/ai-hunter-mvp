// AI Hunter 项目专用飞书通知通道
// 与 src/lib/feishu.ts(走 lark-cli)解耦,
// 本模块直接调飞书 OpenAPI。
// 凭据从环境变量读取:
//   FEISHU_AI_HUNTER_APP_ID        必填
//   FEISHU_AI_HUNTER_APP_SECRET    必填,维护者提供
//   FEISHU_AI_HUNTER_USER_OPEN_ID  必填 (默认接收人)
// 飞书 OpenAPI 参考:
//   https://open.feishu.cn/document/server-docs/authentication-management/access-token/tenant_access_token_internal
//   https://open.feishu.cn/document/server-docs/im-v1/message/create

const FEISHU_BASE = "https://open.feishu.cn/open-apis";

function getAppId(): string {
  return process.env.FEISHU_AI_HUNTER_APP_ID || "";
}
function getAppSecret(): string {
  return process.env.FEISHU_AI_HUNTER_APP_SECRET || "";
}
/** 默认接收人 open_id: 只从环境变量读取 (源码里不写死) */
export function getDefaultUserOpenId(): string {
  return process.env.FEISHU_AI_HUNTER_USER_OPEN_ID || "";
}

interface TokenCache {
  token: string;
  expiresAt: number;
}
let tokenCache: TokenCache | null = null;

/** v0.8.22 M2-7: 导出 token 缓存函数,供 feishu-approval/contact/task 复用, 避免每个模块独立维护 token */
export async function getTenantAccessToken(): Promise<string> {
  if (tokenCache && tokenCache.expiresAt > Date.now() + 60_000) {
    return tokenCache.token;
  }
  const res = await fetch(`${FEISHU_BASE}/auth/v3/tenant_access_token/internal`, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({ app_id: getAppId(), app_secret: getAppSecret() }),
  });
  const data = (await res.json()) as { code: number; msg: string; tenant_access_token?: string; expires_in?: number };
  if (data.code !== 0 || !data.tenant_access_token) {
    throw new Error(`[feishu-notify] get token failed: ${data.code} ${data.msg}`);
  }
  // expires_in 通常 7200s(2h),提前 5 分钟续期
  const ttl = (data.expires_in ?? 7200) - 300;
  tokenCache = { token: data.tenant_access_token, expiresAt: Date.now() + ttl * 1000 };
  return tokenCache.token;
}

export type FeishuMsgType = "text" | "post" | "interactive";

export interface FeishuNotifyResult {
  ok: boolean;
  messageId?: string;
  error?: string;
}

export interface FeishuNotifyOptions {
  receiveId: string;
  receiveIdType?: "open_id" | "chat_id" | "email";
  msgType: FeishuMsgType;
  content: unknown;
  silent?: boolean;
}

export async function sendNotify(opts: FeishuNotifyOptions): Promise<FeishuNotifyResult> {
  if (!getAppId() || !getAppSecret()) {
    const msg = "[feishu-notify] FEISHU_AI_HUNTER_APP_SECRET not set, skip";
    if (!opts.silent) console.error(msg);
    return { ok: false, error: msg };
  }
  try {
    const token = await getTenantAccessToken();
    const receiveIdType = opts.receiveIdType ?? "open_id";
    const res = await fetch(
      `${FEISHU_BASE}/im/v1/messages?receive_id_type=${receiveIdType}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          receive_id: opts.receiveId,
          msg_type: opts.msgType,
          content: JSON.stringify(opts.content),
        }),
      }
    );
    const data = (await res.json()) as { code: number; msg: string; data?: { message_id?: string } };
    if (data.code === 0) {
      return { ok: true, messageId: data.data?.message_id };
    }
    return { ok: false, error: `${data.code} ${data.msg}` };
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    if (!opts.silent) console.error("[feishu-notify]", message);
    return { ok: false, error: message };
  }
}

export async function sendNotifyText(
  text: string,
  receiveId: string = getDefaultUserOpenId()
): Promise<FeishuNotifyResult> {
  return sendNotify({ receiveId, msgType: "text", content: { text } });
}

export async function sendNotifyCard(
  card: Record<string, unknown>,
  receiveId: string = getDefaultUserOpenId()
): Promise<FeishuNotifyResult> {
  return sendNotify({ receiveId, msgType: "interactive", content: card });
}

// =========================================================
// AI Hunter 进展卡片模板
// =========================================================

export type ProgressStatus = "done" | "doing" | "block" | "next";

export interface ProgressPayload {
  title: string;
  status: ProgressStatus;
  summary: string;
  bullets?: string[];
  nextSteps?: string[];
  url?: string;
}

// ============== M4 阶段三 子项 2 M4-X: 跨 4 Agent P1 卡片紧急度排序 ==============

/** P1 紧急度输入 (来自 4 Agent matchSignals)
 *  - grade: A/B/C/D/null
 *  - offerProb: 0-1/null
 *  - isUrgent: 是否紧急指令 (老板飞书 IM 加 "!" 标记, 或 IM 触发 Agent confidence < 60 强提示)
 */
export interface P1UrgencyInput {
  grade?: "A" | "B" | "C" | "D" | null;
  offerProbability?: number | null;
  isUrgent?: boolean | null;
}

/** P1 紧急度计算结果
 *  - status: "done" (绿/蓝) | "block" (红, 老板最先看)
 *  - priority: "low" / "normal" / "high" / "urgent"
 *  - prefix: title 前缀 ("" 或 "[紧急] ")
 *  - reason: 紧急度理由 (中文, 直接给 P1 卡片用)
 */
export interface P1UrgencyResult {
  status: ProgressStatus;
  priority: "low" | "normal" | "high" | "urgent";
  prefix: string;
  reason: string;
}

/** P1 紧急度阈值
 *  - urgent: A 档 + Offer ≥ 60% + 紧急指令 (3 条件全满足, 老板最先看)
 *  - high: A 档 + Offer ≥ 60% (2 条件, 红卡提示)
 *  - normal: 1 条件命中 (A 档 或 Offer ≥ 60% 或 紧急指令)
 *  - low: 全部无 (蓝卡)
 */
export const P1_URGENCY_THRESHOLDS = {
  offerProbHigh: 0.6,
  offerProbMid: 0.3,
} as const;

/** P1 紧急度计算函数 (跨 4 Agent 通用, M4-X 子项)
 *  实战铁律:
 *  - 输入缺字段 (grade/offerProb/isUrgent 为 null/undefined) → 当 false 处理, 降级
 *  - O(1) 复杂度, 纯函数, 不调 LLM, 不读 db
 *  - 4 Agent 推 P1 时调, 返 { status, priority, prefix, reason }
 *
 *  @param input { grade, offerProbability, isUrgent }
 *  @returns P1UrgencyResult
 */
export function calcP1Urgency(
  input: P1UrgencyInput | null | undefined
): P1UrgencyResult {
  // 失败降级: 缺 input → normal
  if (!input) {
    return {
      status: "done",
      priority: "normal",
      prefix: "",
      reason: "无紧急度数据, 走默认 normal",
    };
  }

  const gradeA = input.grade === "A";
  const offerHigh = typeof input.offerProbability === "number" && input.offerProbability >= P1_URGENCY_THRESHOLDS.offerProbHigh;
  const urgentFlag = input.isUrgent === true;

  // urgent: 3 条件全满足
  if (gradeA && offerHigh && urgentFlag) {
    return {
      status: "block",  // 红卡, 老板最先看
      priority: "urgent",
      prefix: "[紧急] ",
      reason: `A 档 + Offer ${(input.offerProbability! * 100).toFixed(0)}% ≥ 60% + 紧急指令 (3 条件全满足, 老板最先处理)`,
    };
  }

  // high: 2 条件 (A 档 + Offer 高) 或 (A 档 + 紧急指令) 或 (Offer 高 + 紧急指令)
  if ((gradeA && offerHigh) || (gradeA && urgentFlag) || (offerHigh && urgentFlag)) {
    const reasons: string[] = [];
    if (gradeA) reasons.push("A 档");
    if (offerHigh) reasons.push(`Offer ${(input.offerProbability! * 100).toFixed(0)}% ≥ 60%`);
    if (urgentFlag) reasons.push("紧急指令");
    return {
      status: "block",  // 红卡
      priority: "high",
      prefix: "[高优] ",
      reason: `${reasons.join(" + ")} (2 条件命中, 红卡提示)`,
    };
  }

  // normal: 1 条件命中
  if (gradeA || offerHigh || urgentFlag) {
    const reasons: string[] = [];
    if (gradeA) reasons.push("A 档");
    if (offerHigh) reasons.push(`Offer ${(input.offerProbability! * 100).toFixed(0)}% ≥ 60%`);
    if (urgentFlag) reasons.push("紧急指令");
    return {
      status: "done",  // 蓝卡
      priority: "normal",
      prefix: "",
      reason: `${reasons.join(" + ")} (1 条件命中, 蓝卡常规)`,
    };
  }

  // low: 全部无
  return {
    status: "done",  // 蓝卡
    priority: "low",
    prefix: "",
    reason: `grade=${input.grade || "n/a"} | offerProb=${input.offerProbability != null ? (input.offerProbability * 100).toFixed(0) + "%" : "n/a"} | urgent=${urgentFlag} (0 条件命中, 灰卡低优)`,
  };
}

const STATUS_LABEL: Record<ProgressStatus, string> = {
  done: "已完成",
  doing: "进行中",
  block: "需关注",
  next: "下一步",
};

const STATUS_TEMPLATE: Record<ProgressStatus, "green" | "blue" | "red" | "orange"> = {
  done: "green",
  doing: "blue",
  block: "red",
  next: "orange",
};

export function buildProgressCard(p: ProgressPayload): Record<string, unknown> {
  const elements: unknown[] = [
    {
      tag: "div",
      text: {
        tag: "lark_md",
        content: `**状态** · ${STATUS_LABEL[p.status]}\n\n${p.summary}`,
      },
    },
  ];
  if (p.bullets && p.bullets.length) {
    elements.push({ tag: "hr" });
    elements.push({
      tag: "div",
      text: {
        tag: "lark_md",
        content: "**关键点**\n" + p.bullets.map((b) => `- ${b}`).join("\n"),
      },
    });
  }
  if (p.nextSteps && p.nextSteps.length) {
    elements.push({ tag: "hr" });
    elements.push({
      tag: "div",
      text: {
        tag: "lark_md",
        content: "**下一步**\n" + p.nextSteps.map((n, i) => `${i + 1}. ${n}`).join("\n"),
      },
    });
  }
  if (p.url) {
    elements.push({ tag: "hr" });
    elements.push({
      tag: "action",
      actions: [
        {
          tag: "button",
          text: { tag: "plain_text", content: "查看详情" },
          type: "primary",
          url: p.url,
        },
      ],
    });
  }
  elements.push({ tag: "hr" });
  elements.push({
    tag: "note",
    elements: [{ tag: "plain_text", content: "AI Hunter · 小有 助理推送" }],
  });
  return {
    config: { wide_screen_mode: true },
    header: {
      template: STATUS_TEMPLATE[p.status],
      title: { tag: "plain_text", content: `AI Hunter · ${p.title}` },
    },
    elements,
  };
}

export async function notifyProgress(
  p: ProgressPayload
): Promise<FeishuNotifyResult> {
  const card = buildProgressCard(p);
  return sendNotifyCard(card);
}

// 联通测试 — 用于验证 App ID + Secret 配对有效
export async function pingFeishu(): Promise<FeishuNotifyResult> {
  return sendNotifyText(
    `[AI Hunter 联通测试] ${new Date().toLocaleString("zh-CN", { hour12: false })} · 小有准备好了`
  );
}

// 配置自检 — 用于打印当前通道配置(脱敏)
export function getNotifyConfig() {
  return {
    appId: getAppId(),
    hasSecret: Boolean(getAppSecret()),
    defaultReceiveId: getDefaultUserOpenId(),
    tokenCached: Boolean(tokenCache && tokenCache.expiresAt > Date.now()),
  };
}

// =========================================================
// 部署完成 / 上线通知
// =========================================================

export interface DeployDonePayload {
  env: "staging" | "production";
  version: string;            // "v0.1.0" / git SHA
  url: string;                // https://ai-hunter.xx.com
  mode: "docker" | "pm2";
  checks: { name: string; ok: boolean }[];  // 健康检查结果
  durationSec: number;        // 部署耗时
  nextSteps?: string[];
}

export function buildDeployDoneCard(p: DeployDonePayload): Record<string, unknown> {
  const headerColor =
    p.env === "production" ? "green" :
    p.env === "staging" ? "blue" : "orange";
  const allOk = p.checks.every((c) => c.ok);
  const statusLabel = allOk ? "全部通过" : "部分异常";
  const summary = allOk
    ? `${p.env === "production" ? "生产" : "预发"}环境已上线 · v${p.version} · ${p.url}`
    : `${p.env === "production" ? "生产" : "预发"}环境已部署但 ${p.checks.filter((c) => !c.ok).length} 项检查未通过,请排查`;

  const checkLines = p.checks.map((c) => `- ${c.ok ? "[OK]" : "[FAIL]"} ${c.name}`).join("\n");

  return {
    config: { wide_screen_mode: true },
    header: {
      template: allOk ? headerColor : "red",
      title: { tag: "plain_text", content: `AI Hunter · ${p.env === "production" ? "生产" : "预发"}上线` },
    },
    elements: [
      { tag: "div", text: { tag: "lark_md", content: `**状态** · ${statusLabel}\n\n${summary}` } },
      { tag: "hr" },
      { tag: "div", text: { tag: "lark_md", content: `**部署信息**\n- 模式: ${p.mode}\n- 版本: ${p.version}\n- 耗时: ${p.durationSec}s\n- URL: ${p.url}` } },
      { tag: "hr" },
      { tag: "div", text: { tag: "lark_md", content: `**健康检查**\n${checkLines}` } },
      ...(p.nextSteps && p.nextSteps.length ? [
        { tag: "hr" },
        { tag: "div", text: { tag: "lark_md", content: "**下一步**\n" + p.nextSteps.map((s, i) => `${i + 1}. ${s}`).join("\n") } },
      ] : []),
      { tag: "hr" },
      {
        tag: "action",
        actions: [{
          tag: "button",
          text: { tag: "plain_text", content: "打开系统" },
          type: "primary",
          url: p.url,
        }],
      },
      { tag: "hr" },
      { tag: "note", elements: [{ tag: "plain_text", content: "AI Hunter · 小有 助理推送" }] },
    ],
  };
}

export async function notifyDeployDone(p: DeployDonePayload): Promise<FeishuNotifyResult> {
  const card = buildDeployDoneCard(p);
  return sendNotifyCard(card);
}

// =========================================================
// 推荐报告卡片 (D1 #4 → 飞书)  T2.2
// =========================================================

export interface RecommendCardPayload {
  candidateName: string;
  candidateTitle: string;
  candidateCompany: string;
  projectTitle: string;
  projectClient: string;
  recommendations: Array<{
    dimension: string;
    reason: string;
    confidence: number;
    riskFlag?: string | null;
  }>;
  summary: string;
  suggestedFollowup: string[];
  /** 顾问 / 候选人 owner 的飞书 open_id (可选,不传则发默认接收人) */
  advisorFeishuId?: string;
}

export function buildRecommendCard(p: RecommendCardPayload): Record<string, unknown> {
  const top = (p.recommendations || []).slice(0, 5);
  const recLines = top.map((r, i) => {
    const confPct = Math.round((Number(r.confidence) || 0) * 100);
    const warn = r.riskFlag ? " ⚠️" : "";
    return `${i + 1}. **${r.dimension}** (置信度 ${confPct}%${warn})\n   ${r.reason}`;
  }).join("\n");
  const followupLines = (p.suggestedFollowup || []).slice(0, 3)
    .map((s) => `- ${s}`).join("\n");
  const generatedAt = new Date().toLocaleString("zh-CN", { hour12: false });
  return {
    config: { wide_screen_mode: true },
    header: {
      template: "blue",
      title: { tag: "plain_text", content: `🎯 候选人推荐 · ${p.candidateName}` },
    },
    elements: [
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content:
            `**候选人** · ${p.candidateName} · ${p.candidateTitle} @ ${p.candidateCompany}\n` +
            `**项目** · ${p.projectTitle} (${p.projectClient})\n` +
            `**生成时间** · ${generatedAt}`,
        },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: { tag: "lark_md", content: `📌 **一句话总结**\n${p.summary}` },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: { tag: "lark_md", content: `**分维度推荐**\n${recLines || "(无)"}` },
      },
      ...(followupLines ? [
        { tag: "hr" },
        { tag: "div", text: { tag: "lark_md", content: `**📋 后续建议**\n${followupLines}` } },
      ] : []),
      { tag: "hr" },
      { tag: "note", elements: [{ tag: "plain_text", content: "AI Hunter · D1 #4 推荐工具 · T2.2 自动推送" }] },
    ],
  };
}

export async function notifyRecommend(p: RecommendCardPayload): Promise<FeishuNotifyResult> {
  const card = buildRecommendCard(p);
  return sendNotifyCard(card, p.advisorFeishuId || getDefaultUserOpenId());
}

// =========================================================
// Offer 决策卡片 (D1 #6 → 飞书)  T2.2
// =========================================================

export interface OfferCardPayload {
  candidateName: string;
  projectTitle: string;
  clientBudget: number;       // 万
  candidateExpectation: number; // 万
  gap: number;                // 万
  recommendedOffer: number;   // 万
  ceiling: number;            // 万
  floor: number;              // 万
  joinProbability: number;    // 0-1
  riskFlags: string[];
  strategy: string;
  tradeoffs: string[];
  /** 顾问飞书 open_id (可选) */
  advisorFeishuId?: string;
}

export function buildOfferCard(p: OfferCardPayload): Record<string, unknown> {
  const joinPct = Math.round((Number(p.joinProbability) || 0) * 100);
  const riskLines = (p.riskFlags || []).slice(0, 5).map((r) => `- ${r}`).join("\n") || "- 暂无重大风险";
  const tradeoffLines = (p.tradeoffs || []).slice(0, 3).map((t) => `- ${t}`).join("\n") || "- (无)";
  const decision = p.gap > 0 ? "需加价" : "预算内";
  const decisionColor = p.gap > 0 ? "red" : "green";
  const decisionEmoji = p.gap > 0 ? "⚠️" : "✅";
  return {
    config: { wide_screen_mode: true },
    header: {
      template: decisionColor,
      title: { tag: "plain_text", content: `💰 Offer 决策 · ${p.candidateName}` },
    },
    elements: [
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content:
            `**候选人** · ${p.candidateName} (期望 ${p.candidateExpectation}万)\n` +
            `**项目** · ${p.projectTitle} (客户预算 ${p.clientBudget}万)\n` +
            `**缺口** · ${decisionEmoji} ${decision} (差 ${Math.abs(p.gap).toFixed(1)}万)`,
        },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content:
            `**推荐 Offer** · ${p.recommendedOffer}万 (区间 ${p.floor}-${p.ceiling}万)\n` +
            `**入职概率** · ${joinPct}%`,
        },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: { tag: "lark_md", content: `**🎯 谈判策略**\n${p.strategy}` },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: { tag: "lark_md", content: `**⚠️ 风险提示**\n${riskLines}` },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: { tag: "lark_md", content: `**📊 取舍**\n${tradeoffLines}` },
      },
      { tag: "hr" },
      { tag: "note", elements: [{ tag: "plain_text", content: "AI Hunter · D1 #6 Offer 决策 · T2.2 自动推送" }] },
    ],
  };
}

export async function notifyOffer(p: OfferCardPayload): Promise<FeishuNotifyResult> {
  const card = buildOfferCard(p);
  return sendNotifyCard(card, p.advisorFeishuId || getDefaultUserOpenId());
}
