// AI Hunter · 小有触达邮件 (M2 周任务 #3, v0.8.50+)
//
// 职责:
//   1) 根据候选人 + 项目 + 沟通历史 + 模板参考, LLM 自动生成邮件草稿
//   2) 复用 Communication 表 (type="email_draft") 落库, 不新建表
//   3) 7 种邮件类型: first_contact / interview_invite / followup / offer /
//                  onboarding / reject / thanks
//
// 跟 M2-#1 daily-report / M2-#2 notebook 区别:
//   M2-#1: 5 维数据 → 推 P1 卡片 (推送给顾问自己看)
//   M2-#2: 一句话文字 → 落 XiaoyouNote (顾问自己看)
//   M2-#3 (本): 候选人上下文 → 落 Communication.email_draft (顾问可手动复制发出去)
//
// 数据流:
//   1. 入参 { candidateId, projectId?, category, userId? }
//   2. 4 维上下文查询:
//      ① 候选人画像 (Candidate)
//      ② 项目 JD (Project, 可选)
//      ③ 沟通历史 (Communication, 最近 5 条)
//      ④ 模板参考 (EmailTemplate, 同 category top 3)
//   3. LLM 4 维 prompt → 1 维 JSON 输出 (subject/body/toneAnalysis/keyPoints/followupSuggestion)
//   4. prisma.communication.create({ type: "email_draft", subject, content, direction: "outbound", candidateId })
//   5. 返 { ok, draftId, subject, bodyPreview, toneAnalysis, keyPoints, followupSuggestion, templateIds, durationMs }
//
// 错误兜底 (跨项目铁律):
//   - DB 失败: 返 db_error
//   - LLM 失败: 返 llm_unavailable (但不阻断, 走 fallback subject + body)
//   - 候选人不存在: 返 candidate_not_found (400)
//   - 入参校验失败: 返 invalid_input (400)
//
// 复用 (不修改):
//   - src/lib/prisma.ts: prisma client
//   - src/lib/llm.ts: llmChat + safeJsonParse (clientPool + SmartFailover 走这里)
//   - prisma.communication: model (复用, type="email_draft" 是 v0.8.50 起的新值)
//   - prisma.emailTemplate: model (P2 #12 阶段已建, v0.8.42)
//   - 5 角色映射: 跟 daily-report.ts DAILY_REPORT_TARGETS 对齐

import { prisma } from "../prisma";
import { llmChat, safeJsonParse, safeJsonParseOr } from "../llm";

// ============== 类型定义 ==============

/** 7 种邮件类型 (跟 EmailTemplate.category 对齐) */
export type EmailCategory =
  | "first_contact"
  | "interview_invite"
  | "followup"
  | "offer"
  | "onboarding"
  | "reject"
  | "thanks";

export const EMAIL_CATEGORIES: EmailCategory[] = [
  "first_contact",
  "interview_invite",
  "followup",
  "offer",
  "onboarding",
  "reject",
  "thanks",
];

/** 7 种邮件类型中文标签 + 用途 */
export const EMAIL_CATEGORY_META: Record<EmailCategory, { label: string; purpose: string; tone: string }> = {
  first_contact: { label: "初次接触", purpose: "对潜在候选人的第一次自我介绍 + 机会介绍", tone: "友好专业" },
  interview_invite: { label: "面试邀约", purpose: "邀约候选人参加面试 (附 JD 摘要 + 时间建议)", tone: "热情正式" },
  followup: { label: "跟进催促", purpose: "对已发过消息未回复的候选人, 礼貌提醒 + 增补价值", tone: "温和不急" },
  offer: { label: "Offer 通知", purpose: "正式通知候选人 Offer (base/bonus/入职时间)", tone: "正式喜庆" },
  onboarding: { label: "入职准备", purpose: "入职前准备 (材料清单/IT 账号/导师介绍)", tone: "细致周到" },
  reject: { label: "婉拒通知", purpose: "礼貌告知候选人未通过某环节, 保留关系", tone: "真诚尊重" },
  thanks: { label: "感谢信", purpose: "面试后感谢 + 后续期待", tone: "真诚感激" },
};

/** 候选人画像 (4 维上下文之 1) */
export interface CandidateContext {
  id: string;
  name: string;
  currentCompany: string | null;
  currentPosition: string | null;
  currentLevel: string | null;
  totalWorkYears: number | null;
  skills: string;
  expectedSalary: number | null;
  tags: string[];
}

/** 项目 JD 上下文 (4 维上下文之 2, 可选) */
export interface ProjectContext {
  id: string;
  title: string;
  clientName: string | null;
  industry: string | null;
  jobFunction: string | null;
  salaryMin: number | null;
  salaryMax: number | null;
  priority: string;
  jdText: string | null;
  highlight: string | null;
}

/** 沟通历史 (4 维上下文之 3) */
export interface CommHistoryItem {
  id: string;
  type: string;
  direction: string | null;
  subject: string | null;
  content: string | null;
  occurredAt: string;
}

/** 模板参考 (4 维上下文之 4) */
export interface TemplateContext {
  id: string;
  name: string;
  subject: string;
  body: string;
  industry: string | null;
  tags: string[];
  usageCount: number;
}

/** LLM 生成结果 */
export interface EmailDraft {
  subject: string;
  body: string;
  toneAnalysis: string;
  keyPoints: string[];
  followupSuggestion: string;
  source: "llm" | "fallback";
  model: string | null;
  /** 使用的模板 ID 列表 (审计用) */
  templateIds: string[];
  error?: string;
}

/** 落库结果 */
export interface CreateDraftResult {
  ok: boolean;
  draftId?: string;
  subject?: string;
  bodyPreview?: string;
  toneAnalysis?: string;
  keyPoints?: string[];
  followupSuggestion?: string;
  templateIds?: string[];
  candidateId?: string;
  projectId?: string | null;
  category?: EmailCategory;
  categoryLabel?: string;
  draft?: EmailDraft;
  durationMs?: number;
  errorKind?:
    | "invalid_input"
    | "candidate_not_found"
    | "project_not_found"
    | "db_error"
    | "llm_unavailable"
    | "unknown";
  error?: string;
}

// ============== 5 角色映射 (跟 daily-report / notebook 对齐) ==============

export interface EmailDraftUserTarget {
  userId: string;
  label: string;
}

export const EMAIL_DRAFT_USER_TARGETS: EmailDraftUserTarget[] = [
  { userId: "u-1", label: "顾问" },
  { userId: "u-7", label: "组长" },
  { userId: "u-8", label: "老板" },
  { userId: "u-9", label: "管理员" },
  { userId: "u-10", label: "财务" },
];

/** 默认 user (维护者 u-9 admin 兜底, 跟 M2-#1 / #2 一致) */
export const DEFAULT_EMAIL_DRAFT_USER = "u-9";

// ============== 统一品牌页眉 ==============

/** 对外邮件草稿统一页眉 (公司名 + 产品副标, 纯文本, 无 emoji) */
export const EMAIL_BRAND_HEADER = "左宜右有\nAI Hunter · 智能猎头系统";

/**
 * 幂等在邮件正文开头补上品牌页眉:
 *   - 正文已以「左宜右有」开头 (LLM 已带或重复调用) 时原样返回, 不重复加
 *   - 其余情况: 页眉 + 空行 + 正文
 */
export function withEmailBrandHeader(body: string): string {
  const trimmed = (body || "").trim();
  if (!trimmed) return EMAIL_BRAND_HEADER + "\n\n";
  if (/^(?:【)?左宜右有/.test(trimmed)) return trimmed;
  return EMAIL_BRAND_HEADER + "\n\n" + trimmed;
}

// ============== 4 维上下文查询 ==============

/** 1) 候选人画像 */
async function fetchCandidateContext(candidateId: string): Promise<CandidateContext | null> {
  const c = await (prisma as any).candidate.findUnique({
    where: { id: candidateId },
    select: {
      id: true,
      name: true,
      currentCompany: true,
      currentPosition: true,
      currentLevel: true,
      totalWorkYears: true,
      skills: true,
      expectedSalary: true,
      tags: true,
    },
  });
  if (!c) return null;
  return {
    id: c.id,
    name: c.name,
    currentCompany: c.currentCompany || null,
    currentPosition: c.currentPosition || null,
    currentLevel: c.currentLevel || null,
    totalWorkYears: c.totalWorkYears ?? null,
    skills: c.skills || "",
    expectedSalary: c.expectedSalary ?? null,
    tags: c.tags ? safeJsonParseOr<string[]>(c.tags, []) : [],
  };
}

/** 2) 项目 JD (可选) */
async function fetchProjectContext(projectId: string | null | undefined): Promise<ProjectContext | null> {
  if (!projectId) return null;
  const p = await (prisma as any).project.findUnique({
    where: { id: projectId },
    select: {
      id: true,
      title: true,
      industry: true,
      jobFunction: true,
      salaryMin: true,
      salaryMax: true,
      priority: true,
      jdText: true,
      highlight: true,
      client: { select: { name: true } },
    },
  });
  if (!p) return null;
  return {
    id: p.id,
    title: p.title,
    clientName: p.client?.name || null,
    industry: p.industry || null,
    jobFunction: p.jobFunction || null,
    salaryMin: p.salaryMin ?? null,
    salaryMax: p.salaryMax ?? null,
    priority: p.priority || "P1",
    jdText: p.jdText || null,
    highlight: p.highlight || null,
  };
}

/** 3) 沟通历史 (最近 5 条, 按 occurredAt desc) */
async function fetchCommHistory(candidateId: string): Promise<CommHistoryItem[]> {
  const rows = await (prisma as any).communication.findMany({
    where: { candidateId },
    orderBy: { occurredAt: "desc" },
    take: 5,
    select: {
      id: true,
      type: true,
      direction: true,
      subject: true,
      content: true,
      occurredAt: true,
    },
  });
  return rows.map((c: any) => ({
    id: c.id,
    type: c.type,
    direction: c.direction || null,
    subject: c.subject || null,
    content: c.content || null,
    occurredAt: c.occurredAt.toISOString(),
  }));
}

/** 4) 模板参考 (同 category, 按 usageCount desc 取 top 3) */
async function fetchTemplateRefs(
  workspaceId: string,
  category: EmailCategory,
  industry: string | null,
): Promise<TemplateContext[]> {
  // 同 category 优先, 排除 email_draft (即排除之前生成的草稿, 只用人工模板)
  const rows = await (prisma as any).emailTemplate.findMany({
    where: {
      workspaceId,
      category,
      isActive: true,
    },
    orderBy: { usageCount: "desc" },
    take: 3,
    select: {
      id: true,
      name: true,
      subject: true,
      body: true,
      industry: true,
      tags: true,
      usageCount: true,
    },
  });
  return rows.map((t: any) => ({
    id: t.id,
    name: t.name,
    subject: t.subject,
    body: t.body,
    industry: t.industry || null,
    tags: t.tags ? safeJsonParseOr<string[]>(t.tags, []) : [],
    usageCount: t.usageCount,
  }));
}

// ============== LLM Prompt 设计 (4 维上下文 → 1 维 JSON) ==============

const SYSTEM_PROMPT_EMAIL_DRAFT = `你是 AI Hunter 的"小有"智能助理,负责帮猎头顾问起草发给候选人的触达邮件。

任务: 基于 4 维上下文 (候选人画像 / 项目 JD / 沟通历史 / 模板参考), 生成一封专业、真诚、有温度的邮件草稿。

风格要求:
- 中文输出, 客观真诚, 不浮夸, 不用 emoji (维护者 7/30 拍板严禁 emoji)
- 称呼尊重, 自我介绍简短, 价值主张清晰
- 邮件类型决定语气 (初次接触=友好专业 / Offer=正式喜庆 / 婉拒=真诚尊重)
- 长度 300-500 字正文, 不啰嗦
- 占位符用 {{candidateName}} {{company}} {{jobTitle}} {{senderName}} 等 (顾问发送前替换)

严格按 JSON Schema 输出 (jsonMode=true, 不要 JSON 外的任何文字, 不要 markdown 代码块):
{
  "subject": "≤50 字邮件主题, 具体有吸引力, 避免'你好'等空泛词",
  "body": "邮件正文 markdown, 300-500 字, 称呼+自我介绍+价值+CTA+落款",
  "toneAnalysis": "≤30 字, 邮件语气分析 (例: '专业但不失温度, 适合初次接触')",
  "keyPoints": ["3-5 个核心要点, 顾问可对照检查"],
  "followupSuggestion": "≤50 字, 建议下一步跟进动作 (例: '3 天后未回则换微信加好友')"
}`;

/**
 * LLM 多维生成邮件草稿
 * 失败降级: subject="关于 {{jobTitle}} 的沟通" + body=通用模板 + followupSuggestion="请人工编辑"
 */
export async function generateEmailDraft(
  candidate: CandidateContext,
  project: ProjectContext | null,
  history: CommHistoryItem[],
  templates: TemplateContext[],
  category: EmailCategory,
): Promise<EmailDraft> {
  // 1) 拼 4 维上下文
  const ctxLines: string[] = [];
  ctxLines.push(`## 1) 候选人画像`);
  ctxLines.push(`- 姓名: ${candidate.name}`);
  if (candidate.currentCompany) ctxLines.push(`- 现公司: ${candidate.currentCompany}`);
  if (candidate.currentPosition) ctxLines.push(`- 现职位: ${candidate.currentPosition}`);
  if (candidate.currentLevel) ctxLines.push(`- 职级: ${candidate.currentLevel}`);
  if (candidate.totalWorkYears !== null) ctxLines.push(`- 工作年限: ${candidate.totalWorkYears} 年`);
  if (candidate.skills) ctxLines.push(`- 技能: ${candidate.skills.slice(0, 200)}`);
  if (candidate.expectedSalary !== null) ctxLines.push(`- 期望薪资: ${candidate.expectedSalary} 万`);
  if (candidate.tags.length > 0) ctxLines.push(`- 标签: ${candidate.tags.slice(0, 5).join(", ")}`);

  if (project) {
    ctxLines.push("");
    ctxLines.push(`## 2) 项目 JD`);
    ctxLines.push(`- 项目名: ${project.title}`);
    if (project.clientName) ctxLines.push(`- 客户: ${project.clientName}`);
    if (project.industry) ctxLines.push(`- 行业: ${project.industry}`);
    if (project.jobFunction) ctxLines.push(`- 职能: ${project.jobFunction}`);
    if (project.salaryMin !== null && project.salaryMax !== null) {
      ctxLines.push(`- 薪资范围: ${project.salaryMin}-${project.salaryMax} 万`);
    } else if (project.salaryMin !== null) {
      ctxLines.push(`- 薪资下限: ${project.salaryMin} 万`);
    }
    ctxLines.push(`- 优先级: ${project.priority}`);
    if (project.highlight) ctxLines.push(`- 项目亮点: ${project.highlight.slice(0, 200)}`);
    if (project.jdText) ctxLines.push(`- JD 摘要: ${project.jdText.slice(0, 300)}`);
  }

  if (history.length > 0) {
    ctxLines.push("");
    ctxLines.push(`## 3) 沟通历史 (最近 ${history.length} 条, 按时间倒序)`);
    for (const c of history) {
      const timeStr = c.occurredAt.slice(0, 10);
      const dir = c.direction === "inbound" ? "← 候选人来" : "→ 顾问去";
      ctxLines.push(`- [${timeStr}] ${dir} ${c.type}${c.subject ? ` - ${c.subject}` : ""}`);
      if (c.content) {
        ctxLines.push(`  ${c.content.slice(0, 150).replace(/\n/g, " ")}${c.content.length > 150 ? "..." : ""}`);
      }
    }
  } else {
    ctxLines.push("");
    ctxLines.push(`## 3) 沟通历史: 无 (这是第一次接触候选人)`);
  }

  if (templates.length > 0) {
    ctxLines.push("");
    ctxLines.push(`## 4) 模板参考 (同 category top ${templates.length}, 按 usageCount desc)`);
    for (const t of templates) {
      ctxLines.push(`### 模板: ${t.name} (使用 ${t.usageCount} 次)`);
      ctxLines.push(`**Subject**: ${t.subject}`);
      ctxLines.push(`**Body**:\n${t.body.slice(0, 400)}${t.body.length > 400 ? "..." : ""}`);
      ctxLines.push("");
    }
  } else {
    ctxLines.push("");
    ctxLines.push(`## 4) 模板参考: 无 (无历史模板, 完全自由发挥)`);
  }

  const userPrompt = `## 邮件类型
${category} (${EMAIL_CATEGORY_META[category].label}) - ${EMAIL_CATEGORY_META[category].purpose}
语气建议: ${EMAIL_CATEGORY_META[category].tone}

## 4 维上下文
${ctxLines.join("\n")}

## 输出要求
严格按 JSON Schema 输出, 邮件主题 ≤50 字, 正文 300-500 字, keyPoints 3-5 个, followupSuggestion ≤50 字。
不要重复上下文信息, 直接给可用的邮件草稿。`;

  try {
    const raw = await llmChat(SYSTEM_PROMPT_EMAIL_DRAFT, userPrompt, {
      temperature: 0.6,  // 邮件生成要稍微有温度, 0.6 比 daily-report 的 0.4 高
      jsonMode: true,
      maxTokens: 1500,   // 邮件 + 4 维 JSON 输出需要够多 token
    });
    const parsed = safeJsonParse<Partial<EmailDraft>>(raw);

    // 校验兜底
    const subject = (parsed.subject || "").trim().slice(0, 50) || `关于${project?.title || candidate.currentPosition || "机会"}的沟通`;
    const body = withEmailBrandHeader(
      (parsed.body || "").trim() || "您好, 我是 {{senderName}}, 想跟您聊聊 {{jobTitle}} 这个机会, 您方便时回复我。",
    );
    const toneAnalysis = (parsed.toneAnalysis || "").slice(0, 30) || "专业真诚";
    const keyPoints = Array.isArray(parsed.keyPoints)
      ? parsed.keyPoints.filter((p: any) => typeof p === "string").slice(0, 5)
      : [];
    const followupSuggestion = (parsed.followupSuggestion || "").slice(0, 50) || "3 天后未回则换微信加好友";

    return {
      subject,
      body,
      toneAnalysis,
      keyPoints,
      followupSuggestion,
      source: "llm",
      model: "minimax-failover",
      templateIds: templates.map((t) => t.id),
    };
  } catch (e: any) {
    console.error("[email-draft] LLM 生成失败, 降级 fallback:", e?.message || e);
    return {
      subject: `关于${project?.title || "机会"}的沟通`,
      body: withEmailBrandHeader(`您好 {{candidateName}},\n\n我是 {{senderName}}, 看到您的背景跟我们当前在做的{{project?.title || "项目"}}非常匹配, 想跟您简单聊聊。\n\n方便的话, 请回复个时间, 我来约个 15 分钟电话。\n\n谢谢\n{{senderName}}`),
      toneAnalysis: "通用模板 (LLM 失败降级)",
      keyPoints: ["自我介绍", "价值主张", "CTA 邀约"],
      followupSuggestion: "3 天后未回则换微信加好友",
      source: "fallback",
      model: null,
      templateIds: templates.map((t) => t.id),
      error: e?.message || String(e),
    };
  }
}

// ============== 主入口: 创建邮件草稿 ==============

export interface CreateEmailDraftInput {
  /** 候选人 ID (必填) */
  candidateId: string;
  /** 项目 ID (可选) */
  projectId?: string | null;
  /** 邮件类型 (7 选 1) */
  category: EmailCategory;
  /** 创建者 userId (默认 u-9 admin 兜底) */
  userId?: string;
}

export async function createEmailDraft(input: CreateEmailDraftInput): Promise<CreateDraftResult> {
  const start = Date.now();

  // 1) 入参校验
  if (!input.candidateId || typeof input.candidateId !== "string") {
    return {
      ok: false,
      errorKind: "invalid_input",
      error: "candidateId 必填",
      durationMs: Date.now() - start,
    };
  }
  if (!EMAIL_CATEGORIES.includes(input.category)) {
    return {
      ok: false,
      errorKind: "invalid_input",
      error: `category 必须是 ${EMAIL_CATEGORIES.join("/")} 之一`,
      durationMs: Date.now() - start,
    };
  }

  const userId = input.userId || DEFAULT_EMAIL_DRAFT_USER;

  // 2) 查 4 维上下文 (并行)
  const [candidate, project, history] = await Promise.all([
    fetchCandidateContext(input.candidateId),
    fetchProjectContext(input.projectId),
    fetchCommHistory(input.candidateId),
  ]);

  if (!candidate) {
    return {
      ok: false,
      errorKind: "candidate_not_found",
      error: `候选人不存在: ${input.candidateId}`,
      durationMs: Date.now() - start,
    };
  }

  if (input.projectId && !project) {
    return {
      ok: false,
      errorKind: "project_not_found",
      error: `项目不存在: ${input.projectId}`,
      durationMs: Date.now() - start,
    };
  }

  // 3) 查模板 (需要 workspaceId, 从 candidate 推)
  const candidateOwner = await (prisma as any).candidate.findUnique({
    where: { id: candidate.id },
    select: { owner: { select: { workspaceId: true } } },
  });
  const workspaceId = candidateOwner?.owner?.workspaceId;
  const templates = workspaceId
    ? await fetchTemplateRefs(workspaceId, input.category, project?.industry || null)
    : [];

  // 4) LLM 生成
  const draft = await generateEmailDraft(candidate, project, history, templates, input.category);

  // 5) 落库 (Communication 表, type="email_draft")
  try {
    const created = await (prisma as any).communication.create({
      data: {
        candidateId: candidate.id,
        type: "email_draft",  // v0.8.50 新增 type 值
        subject: draft.subject,
        content: draft.body,
        direction: "outbound",
        occurredAt: new Date(),
      },
    });

    // 6) 模板使用计数 +1
    if (templates.length > 0) {
      // 不阻塞主流程, 静默 try
      (prisma as any).emailTemplate.updateMany({
        where: { id: { in: templates.map((t) => t.id) } },
        data: { usageCount: { increment: 1 } },
      }).catch((e: any) => console.warn("[email-draft] template usageCount 计数失败:", e?.message));
    }

    return {
      ok: true,
      draftId: created.id,
      subject: draft.subject,
      bodyPreview: draft.body.slice(0, 200) + (draft.body.length > 200 ? "..." : ""),
      toneAnalysis: draft.toneAnalysis,
      keyPoints: draft.keyPoints,
      followupSuggestion: draft.followupSuggestion,
      templateIds: draft.templateIds,
      candidateId: candidate.id,
      projectId: project?.id || null,
      category: input.category,
      categoryLabel: EMAIL_CATEGORY_META[input.category].label,
      draft,
      durationMs: Date.now() - start,
    };
  } catch (e: any) {
    console.error("[email-draft] 落库失败:", e?.message || e);
    return {
      ok: false,
      errorKind: "db_error",
      error: e?.message || String(e),
      draft,
      durationMs: Date.now() - start,
    };
  }
}

// ============== 批量入口: 给 5 角色 (e2e 测试 + 未来批处理) ==============

export interface BatchEmailDraftResult {
  total: number;
  success: number;
  failed: number;
  results: (CreateDraftResult & { targetUserId: string; targetLabel: string })[];
  durationMs: number;
}

export async function createEmailDraftForAllRoles(
  candidateId: string,
  category: EmailCategory,
  projectId?: string,
): Promise<BatchEmailDraftResult> {
  const start = Date.now();
  const results: (CreateDraftResult & { targetUserId: string; targetLabel: string })[] = [];

  for (const target of EMAIL_DRAFT_USER_TARGETS) {
    const r = await createEmailDraft({ candidateId, projectId, category, userId: target.userId });
    results.push({ ...r, targetUserId: target.userId, targetLabel: target.label });
  }

  const success = results.filter((r) => r.ok).length;
  return {
    total: results.length,
    success,
    failed: results.length - success,
    results,
    durationMs: Date.now() - start,
  };
}
