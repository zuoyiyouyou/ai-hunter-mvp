// AI Hunter · 工具 #8: 入职后智能跟进
// post-hire-llm.ts (D-12 refactor 阶段 3, 2026-08-18)
//
// 原 post-hire.ts L688-2164 拆分 (4 LLM 入口 + 飞书通知分发 + 跑批)
// 内容:
//   - 4 个 LLM 入口: generateFollowupPlan / persistFollowupPlan / detectRiskAndEscalate / markOnboardingComplete
//   - 2 个通知分发: escalateNotifications / sendCheckinNotifications
//   - 1 个跑批: runPostHireReminders
//   - 1 个单次推送: sendFollowupReminder
//
// 关联:
//   - post-hire-prompts.ts: 3 对 SYSTEM_PROMPT + PROMPT 模板
//   - post-hire-cards.ts: 6 个 build*Card 函数
//   - post-hire-types.ts: 全部 type/interface
//   - post-hire.ts: 主入口 re-export

import { MINIMAX_MODEL } from "@/lib/llm-model";
import { prisma } from "./prisma.ts";
import { llmChat, safeJsonParse, getUsageSnapshot } from "./llm.ts";
import { sendNotifyCard, type FeishuNotifyResult } from "./feishu-notify.ts";
import { syncPostHireCheckinToCalendar, type CheckinKind } from "./post-hire-calendar-sync.ts";
import {
  type SessionUser,
  type RiskLevel,
  type FollowupPlanItem,
  type FollowupPlanOutput,
  type RiskDetectionOutput,
  type OnboardingCheckinOutput,
  type GenerateFollowupPlanInput,
  type PersistFollowupPlanInput,
  type PersistFollowupPlanResult,
  type DetectRiskInput,
  type DetectRiskResult,
  type MarkOnboardingCheckinInput,
  type MarkOnboardingCheckinResult,
  type DayMilestone,
  PostHireError,
  validateGenerateFollowupPlanInput,
  validateDetectRiskInput,
  validateOnboardingCheckinInput,
} from "./post-hire-types.ts";
import {
  SYSTEM_PROMPT_FOLLOWUP_PLAN,
  FOLLOWUP_PLAN_PROMPT,
  type LlmFollowupJson,
  SYSTEM_PROMPT_RISK_DETECT,
  RISK_DETECT_PROMPT,
  type LlmRiskJson,
  SYSTEM_PROMPT_CHECKIN,
  CHECKIN_PROMPT,
  type LlmCheckinJson,
  decodeArr,
  normalizeRiskLevel,
} from "./post-hire-prompts.ts";
import {
  buildAdvisorRiskCard,
  buildProjectOwnerRiskCard,
  buildHrbpRiskCard,
  buildAdvisorFollowupCard,
  buildProjectOwnerFollowupCard,
  buildAdvisorCheckinCard,
  buildProjectOwnerCheckinCard,
  type SendCheckinCardInput,
} from "./post-hire-cards.ts";

// ============== 工具函数: 加载候选人/项目上下文 ==============

async function loadCandidateContext(candidateId: string, workspaceId: string) {
  const c = await prisma.candidate.findFirst({
    where: { id: candidateId, workspaceId },
    include: {
      owner: { select: { id: true, name: true, feishuUserId: true } },
    },
  });
  if (!c) {
    throw new PostHireError("candidate_not_found", `候选人不存在: ${candidateId}`, 404);
  }
  return c;
}

/**
 * 加载项目上下文 (v0.8.25 D-3 改: 允许跨 workspace 加载)
 */
async function loadProjectContext(projectId: string, workspaceId: string) {
  void workspaceId;  // 显式标记未使用
  const p = await prisma.project.findFirst({
    where: { id: projectId },
    include: {
      client: { select: { id: true, name: true, industry: true, size: true } },
      owner: { select: { id: true, name: true, feishuUserId: true } },
    },
  });
  if (!p) {
    throw new PostHireError("project_not_found", `项目不存在: ${projectId}`, 404);
  }
  return p;
}

async function loadRecentComms(candidateId: string, limit: number = 20) {
  return prisma.communication.findMany({
    where: { candidateId },
    orderBy: { occurredAt: "desc" },
    take: limit,
  });
}

/** 日期 helper (ISO + months) */
export function addMonthsIso(isoDate: string, months: number): string {
  const d = new Date(isoDate);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString();
}

// ============== 核心: generateFollowupPlan ==============

export async function generateFollowupPlan(
  input: GenerateFollowupPlanInput,
  sessionUser?: SessionUser,
): Promise<FollowupPlanOutput> {
  const validated = validateGenerateFollowupPlanInput(input);
  const { candidateId, hireDate, projectId, contractMonths, workspaceId } = validated;

  // 1) 加载候选人 + 项目 + 沟通历史
  const candidateRow = await prisma.candidate.findFirst({
    where: { id: candidateId },
    select: { id: true, workspaceId: true },
  });
  if (!candidateRow) {
    throw new PostHireError("candidate_not_found", `candidateId 找不到对应候选人: ${candidateId}`, 404);
  }
  const { checkWorkspaceForCaller } = await import("./post-hire.ts");
  await checkWorkspaceForCaller(sessionUser, candidateRow.workspaceId);

  const [candidate, project, recentComms] = await Promise.all([
    loadCandidateContext(candidateId, workspaceId),
    loadProjectContext(projectId, workspaceId),
    loadRecentComms(candidateId, 20),
  ]);

  // 2) 组装 LLM 输入
  const projectForLlm = {
    title: project.title,
    clientName: project.client?.name,
    clientIndustry: project.client?.industry,
    clientSize: project.client?.size,
    stage: project.stage,
    budget: project.budget,
    jdText: project.jdText,
    position: (() => {
      if (project.jdParsed) {
        try {
          const p = JSON.parse(project.jdParsed);
          return p.title || p.position;
        } catch {}
      }
      return undefined;
    })(),
  };

  // 3) 调 LLM
  const prompt = FOLLOWUP_PLAN_PROMPT(
    candidate,
    projectForLlm,
    recentComms,
    hireDate,
    contractMonths,
  );
  let raw: string;
  let llm: LlmFollowupJson;
  try {
    raw = await llmChat(SYSTEM_PROMPT_FOLLOWUP_PLAN, prompt, {
      jsonMode: true,
      temperature: 0.4,
      maxTokens: 4000,
    });
    llm = safeJsonParse<LlmFollowupJson>(raw);
  } catch (e: any) {
    console.warn(`[post-hire] generateFollowupPlan 第一次解析失败, retry: ${e?.message?.slice(0, 100)}`);
    const retryPrompt = prompt +
      `\n\n【重试 - 严格 JSON】请严格只输出 JSON,不要用 \`\`\` 包裹。**字符串值内禁止使用未转义的双引号**,如需引用用「」或中文单引号代替。所有数组用简短中文短语,避免长句嵌套。`;
    raw = await llmChat(SYSTEM_PROMPT_FOLLOWUP_PLAN, retryPrompt, {
      jsonMode: true,
      temperature: 0.2,
      maxTokens: 4000,
    });
    llm = safeJsonParse<LlmFollowupJson>(raw);
  }

  // 4) 标准化
  const rawItems = Array.isArray(llm.followupPlan) ? llm.followupPlan : [];
  const followupPlan: FollowupPlanItem[] = [];
  for (let i = 0; i < contractMonths; i++) {
    const rawItem = rawItems[i] || {};
    followupPlan.push({
      month: i + 1,
      topics: Array.isArray(rawItem.topics) ? rawItem.topics.map((t) => String(t)) : [],
      riskLevel: normalizeRiskLevel(rawItem.riskLevel),
      talkingPoints: Array.isArray(rawItem.talkingPoints)
        ? rawItem.talkingPoints.map((t) => String(t))
        : [],
      escalationTriggers: Array.isArray(rawItem.escalationTriggers)
        ? rawItem.escalationTriggers.map((t) => String(t))
        : [],
    });
  }

  const usage = getUsageSnapshot();
  const totalPrompt =
    usage.primary.promptTokens + usage.secondary.promptTokens;
  const totalCompletion =
    usage.primary.completionTokens + usage.secondary.completionTokens;

  return {
    followupPlan,
    overallAssessment: String(llm.overallAssessment || "").trim(),
    keyRiskSignals: Array.isArray(llm.keyRiskSignals)
      ? llm.keyRiskSignals.map((s) => String(s))
      : [],
    coreWatchpoints: Array.isArray(llm.coreWatchpoints)
      ? llm.coreWatchpoints.map((s) => String(s))
      : [],
    confidence:
      typeof llm.confidence === "number" && Number.isFinite(llm.confidence)
        ? Math.max(0, Math.min(1, llm.confidence))
        : 0.5,
    model: MINIMAX_MODEL,
    promptTokens: totalPrompt,
    completionTokens: totalCompletion,
  };
}

// ============== 持久化: persistFollowupPlan ==============

export async function persistFollowupPlan(
  input: PersistFollowupPlanInput
): Promise<PersistFollowupPlanResult> {
  const { candidateId, projectId, hireDate, contractMonths, output, workspaceId } = input;
  const subject = `入职回访计划 · ${contractMonths} 个月 · 生成于 ${new Date().toISOString().slice(0, 10)}`;

  const contentPayload = {
    plan: output.followupPlan,
    overallAssessment: output.overallAssessment,
    keyRiskSignals: output.keyRiskSignals,
    coreWatchpoints: output.coreWatchpoints,
    confidence: output.confidence,
    hireDate,
    contractMonths,
    projectId,
  };

  const transcript = JSON.stringify({
    schedule: {
      contractMonths,
      hireDate,
      nextMilestoneMonth: 1,
      nextMilestoneAt: addMonthsIso(hireDate, 1),
      pushedMonths: [],
    },
    llm: {
      model: output.model,
      promptTokens: output.promptTokens,
      completionTokens: output.completionTokens,
    },
  });

  const created = await prisma.communication.create({
    data: {
      candidateId,
      type: "followup",
      subject,
      content: JSON.stringify(contentPayload),
      occurredAt: new Date(hireDate),
      transcript,
    },
  });

  // D-Day 入职日历事件
  try {
    const [candidate, project] = await Promise.all([
      prisma.candidate.findUnique({
        where: { id: candidateId },
        select: { name: true, owner: { select: { feishuUserId: true } } },
      }),
      projectId
        ? prisma.project.findUnique({
            where: { id: projectId },
            select: { title: true, owner: { select: { feishuUserId: true } } },
          })
        : Promise.resolve(null),
    ]);
    if (candidate) {
      const eventStart = new Date(hireDate);
      const eventEnd = new Date(eventStart.getTime() + 60 * 60 * 1000);
      const attendees: string[] = [];
      if (candidate.owner?.feishuUserId) attendees.push(candidate.owner.feishuUserId);
      if (project?.owner?.feishuUserId) attendees.push(project.owner.feishuUserId);

      const calResult = await syncPostHireCheckinToCalendar({
        candidateId,
        candidateName: candidate.name,
        projectTitle: project?.title || null,
        communicationId: created.id,
        kind: "onboarding_d0",
        eventDate: eventStart.toISOString(),
        advisorFeishuId: candidate.owner?.feishuUserId || null,
        projectOwnerFeishuId: project?.owner?.feishuUserId || null,
        summary: `合同期 ${contractMonths} 个月, 保证期 ${Math.floor(contractMonths * 0.5)} 个月`,
      });
      if (!calResult.ok && calResult.status === "failed") {
        console.warn(`[post-hire] persistFollowupPlan D-Day calendar sync failed:`, calResult.errorMessage);
      }
    }
  } catch (e) {
    console.warn(`[post-hire] persistFollowupPlan D-Day calendar sync exception:`, e);
  }

  return {
    id: created.id,
    candidateId,
    projectId,
    hireDate,
    contractMonths,
    createdAt: created.createdAt.toISOString(),
  };
}

// ============== 风险检测: detectRiskAndEscalate ==============

export async function detectRiskAndEscalate(
  input: DetectRiskInput,
  sessionUser?: SessionUser,
): Promise<DetectRiskResult> {
  const validated = validateDetectRiskInput(input);
  const { candidateId, feedback, feedbackSource, projectId, workspaceId } = validated;

  const candidateRow = await prisma.candidate.findFirst({
    where: { id: candidateId },
    select: { id: true, workspaceId: true },
  });
  if (!candidateRow) {
    throw new PostHireError("candidate_not_found", `candidateId 找不到对应候选人: ${candidateId}`, 404);
  }
  const { checkWorkspaceForCaller } = await import("./post-hire.ts");
  await checkWorkspaceForCaller(sessionUser, candidateRow.workspaceId);

  const [candidate, recentComms] = await Promise.all([
    loadCandidateContext(candidateId, workspaceId),
    loadRecentComms(candidateId, 10),
  ]);

  let project = null;
  if (projectId) {
    try {
      project = await loadProjectContext(projectId, workspaceId);
    } catch (e) {
      project = null;
    }
  }

  // 算剩余保证期
  let contractMonthsLeft: number | null = null;
  const recentPlan = await prisma.communication.findFirst({
    where: { candidateId, type: "followup" },
    orderBy: { createdAt: "desc" },
  });
  if (recentPlan?.transcript) {
    try {
      const t = JSON.parse(recentPlan.transcript);
      const hireDate = t?.schedule?.hireDate;
      const months = t?.schedule?.contractMonths;
      if (hireDate && months) {
        const elapsed =
          (Date.now() - new Date(hireDate).getTime()) / (1000 * 60 * 60 * 24 * 30);
        contractMonthsLeft = Math.max(0, Math.round(months - elapsed));
      }
    } catch {}
  }

  // 调 LLM
  const prompt = RISK_DETECT_PROMPT(
    candidate,
    feedback,
    feedbackSource,
    recentComms,
    contractMonthsLeft,
  );
  let raw: string;
  let llm: LlmRiskJson;
  try {
    raw = await llmChat(SYSTEM_PROMPT_RISK_DETECT, prompt, {
      jsonMode: true,
      temperature: 0.2,
      maxTokens: 2000,
    });
    llm = safeJsonParse<LlmRiskJson>(raw);
  } catch (e: any) {
    console.warn(`[post-hire] detectRiskAndEscalate 第一次解析失败, retry: ${e?.message?.slice(0, 100)}`);
    const retryPrompt = prompt +
      `\n\n【重试 - 严格 JSON】请严格只输出 JSON,不要用 \`\`\` 包裹。**字符串值内禁止使用未转义的双引号**,如需引用用「」或中文单引号代替。所有数组用简短中文短语。`;
    raw = await llmChat(SYSTEM_PROMPT_RISK_DETECT, retryPrompt, {
      jsonMode: true,
      temperature: 0.1,
      maxTokens: 2000,
    });
    llm = safeJsonParse<LlmRiskJson>(raw);
  }

  const riskLevel = normalizeRiskLevel(llm.riskLevel);
  const shouldEscalateToOwner =
    Boolean(llm.shouldEscalateToOwner) ||
    riskLevel === "high" ||
    riskLevel === "critical";
  const shouldEscalateToHrbp = riskLevel === "critical";

  // 写 Communication
  const subject = `入职反馈 [${riskLevel.toUpperCase()}] · ${candidate.name} · ${new Date().toISOString().slice(0, 10)}`;
  const contentPayload = {
    feedback,
    feedbackSource,
    riskLevel,
    reasoning: String(llm.reasoning || "").trim(),
    recommendedActions: Array.isArray(llm.recommendedActions)
      ? llm.recommendedActions.map((s) => String(s))
      : [],
    detectedIssues: Array.isArray(llm.detectedIssues)
      ? llm.detectedIssues.map((s) => String(s))
      : [],
    shouldEscalateToOwner,
    shouldEscalateToHrbp,
    confidence:
      typeof llm.confidence === "number" && Number.isFinite(llm.confidence)
        ? Math.max(0, Math.min(1, llm.confidence))
        : 0.5,
    projectId: projectId || null,
  };
  const transcript = JSON.stringify({
    feedbackSource,
    riskLevel,
    contractMonthsLeft,
    llm: {
      model: MINIMAX_MODEL,
    },
  });
  const feedbackComm = await prisma.communication.create({
    data: {
      candidateId,
      type: "post_hire_feedback",
      subject,
      content: JSON.stringify(contentPayload),
      transcript,
    },
  });

  // 飞书通知
  const notifications = await escalateNotifications({
    candidate,
    project,
    riskLevel,
    reasoning: String(llm.reasoning || "").trim(),
    detectedIssues: Array.isArray(llm.detectedIssues) ? llm.detectedIssues.map(String) : [],
    recommendedActions: Array.isArray(llm.recommendedActions) ? llm.recommendedActions.map(String) : [],
    feedback,
    feedbackSource,
    shouldEscalateToOwner,
    shouldEscalateToHrbp,
  });

  const usage = getUsageSnapshot();
  const totalPrompt =
    usage.primary.promptTokens + usage.secondary.promptTokens;
  const totalCompletion =
    usage.primary.completionTokens + usage.secondary.completionTokens;

  return {
    candidateId,
    feedbackId: feedbackComm.id,
    riskLevel,
    reasoning: String(llm.reasoning || "").trim(),
    recommendedActions: Array.isArray(llm.recommendedActions)
      ? llm.recommendedActions.map((s) => String(s))
      : [],
    shouldEscalateToOwner,
    shouldEscalateToHrbp,
    detectedIssues: Array.isArray(llm.detectedIssues)
      ? llm.detectedIssues.map((s) => String(s))
      : [],
    confidence:
      typeof llm.confidence === "number" && Number.isFinite(llm.confidence)
        ? Math.max(0, Math.min(1, llm.confidence))
        : 0.5,
    notifications,
    model: MINIMAX_MODEL,
    promptTokens: totalPrompt,
    completionTokens: totalCompletion,
  };
}

// ============== 飞书通知分发: 按 riskLevel 决定接收人 ==============

interface EscalateNotificationsInput {
  candidate: any;
  project: any;
  riskLevel: RiskLevel;
  reasoning: string;
  detectedIssues: string[];
  recommendedActions: string[];
  feedback: string;
  feedbackSource: string;
  shouldEscalateToOwner: boolean;
  shouldEscalateToHrbp: boolean;
}

interface EscalateNotificationsResult {
  advisor: FeishuNotifyResult;
  projectOwner: FeishuNotifyResult;
  hrbp: FeishuNotifyResult;
}

async function escalateNotifications(
  input: EscalateNotificationsInput
): Promise<EscalateNotificationsResult> {
  const {
    candidate, project, riskLevel, reasoning, detectedIssues,
    recommendedActions, feedback, feedbackSource,
    shouldEscalateToOwner, shouldEscalateToHrbp,
  } = input;

  // 顾问
  const advisor = candidate.owner?.feishuUserId
    ? await sendNotifyCard(
        buildAdvisorRiskCard({
          candidate, riskLevel, reasoning, detectedIssues, recommendedActions,
          feedback, feedbackSource, shouldEscalateToOwner, shouldEscalateToHrbp,
        }),
        candidate.owner.feishuUserId,
      )
    : { ok: false, error: "advisor feishuUserId missing" };

  // 项目负责人
  let projectOwner: FeishuNotifyResult = { ok: false, error: "skipped (low/medium risk)" };
  if (shouldEscalateToOwner && project?.owner?.feishuUserId) {
    projectOwner = await sendNotifyCard(
      buildProjectOwnerRiskCard({
        candidate, project, riskLevel, reasoning, detectedIssues,
        recommendedActions, feedback,
      }),
      project.owner.feishuUserId,
    );
  } else if (shouldEscalateToOwner && !project?.owner?.feishuUserId) {
    projectOwner = { ok: false, error: "project owner feishuUserId missing" };
  }

  // HRBP / 部门负责人 (维护者本人 = 兜底)
  let hrbp: FeishuNotifyResult = { ok: false, error: "skipped (not critical)" };
  if (shouldEscalateToHrbp) {
    const hrbpId = process.env.FEISHU_AI_HUNTER_USER_OPEN_ID || "";
    if (!hrbpId) {
      hrbp = { ok: false, error: "FEISHU_AI_HUNTER_USER_OPEN_ID not set" };
    } else {
      hrbp = await sendNotifyCard(
        buildHrbpRiskCard({
          candidate, project, riskLevel, reasoning, detectedIssues, recommendedActions, feedback,
        }),
        hrbpId,
      );
    }
  }

  return { advisor, projectOwner, hrbp };
}

// ============== 入职检查节点: markOnboardingComplete ==============

export async function markOnboardingComplete(
  input: MarkOnboardingCheckinInput,
  sessionUser?: SessionUser,
): Promise<MarkOnboardingCheckinResult> {
  const validated = validateOnboardingCheckinInput(input);
  const { candidateId, dayMilestone, projectId, workspaceId } = validated;

  const candidateRow = await prisma.candidate.findFirst({
    where: { id: candidateId },
    select: { id: true, workspaceId: true },
  });
  if (!candidateRow) {
    throw new PostHireError("candidate_not_found", `candidateId 找不到对应候选人: ${candidateId}`, 404);
  }
  const { checkWorkspaceForCaller } = await import("./post-hire.ts");
  await checkWorkspaceForCaller(sessionUser, candidateRow.workspaceId);

  const candidate = await loadCandidateContext(candidateId, workspaceId);
  let project: Awaited<ReturnType<typeof loadProjectContext>> | null = null;
  if (projectId) {
    try {
      project = await loadProjectContext(projectId, workspaceId);
    } catch {
      project = null;
    }
  } else {
    const pc = await prisma.projectCandidate.findFirst({
      where: { candidateId },
      orderBy: { updatedAt: "desc" },
      include: { project: { include: { client: true, owner: true } } },
    });
    if (pc?.project) project = pc.project;
  }

  const recentComms = await loadRecentComms(candidateId, 10);

  // 调 LLM
  const prompt = CHECKIN_PROMPT(candidate, project, dayMilestone, recentComms);
  let raw: string;
  let llm: LlmCheckinJson;
  try {
    raw = await llmChat(SYSTEM_PROMPT_CHECKIN, prompt, {
      jsonMode: true,
      temperature: 0.3,
      maxTokens: 2000,
    });
    llm = safeJsonParse<LlmCheckinJson>(raw);
  } catch (e: any) {
    console.warn(`[post-hire] markOnboardingComplete 第一次解析失败, retry: ${e?.message?.slice(0, 100)}`);
    const retryPrompt = prompt +
      `\n\n【重试 - 严格 JSON】请严格只输出 JSON,不要用 \`\`\` 包裹。**字符串值内禁止使用未转义的双引号**,如需引用用「」或中文单引号代替。所有数组用简短中文短语,3-15 字。`;
    raw = await llmChat(SYSTEM_PROMPT_CHECKIN, retryPrompt, {
      jsonMode: true,
      temperature: 0.2,
      maxTokens: 2000,
    });
    llm = safeJsonParse<LlmCheckinJson>(raw);
  }

  const riskLevel = normalizeRiskLevel(llm.riskLevel);

  // 写 Communication
  const subject = `${dayMilestone} 天检查节点 · ${candidate.name} · ${new Date().toISOString().slice(0, 10)}`;
  const contentPayload = {
    dayMilestone,
    focusAreas: Array.isArray(llm.focusAreas) ? llm.focusAreas.map(String) : [],
    advisorQuestions: Array.isArray(llm.advisorQuestions) ? llm.advisorQuestions.map(String) : [],
    clientQuestions: Array.isArray(llm.clientQuestions) ? llm.clientQuestions.map(String) : [],
    riskLevel,
    stageSummary: String(llm.stageSummary || "").trim(),
    confidence:
      typeof llm.confidence === "number" && Number.isFinite(llm.confidence)
        ? Math.max(0, Math.min(1, llm.confidence))
        : 0.5,
    projectId: project?.id || null,
  };
  const transcript = JSON.stringify({
    dayMilestone,
    riskLevel,
    llm: { model: MINIMAX_MODEL },
  });
  const checkin = await prisma.communication.create({
    data: {
      candidateId,
      type: "onboarding_checkin",
      subject,
      content: JSON.stringify(contentPayload),
      transcript,
    },
  });

  // 飞书通知
  const notifications = await sendCheckinNotifications({
    candidate, project, dayMilestone, content: contentPayload,
  });

  // 日历同步
  try {
    const checkinKindMap: Record<number, CheckinKind> = {
      30: "checkin_d30",
      60: "checkin_d60",
      90: "checkin_d90",
      180: "checkin_d90",
    };
    const calResult = await syncPostHireCheckinToCalendar({
      candidateId: candidate.id,
      candidateName: candidate.name,
      projectTitle: project?.title || null,
      communicationId: checkin.id,
      kind: checkinKindMap[dayMilestone] || "checkin_d30",
      eventDate: new Date().toISOString(),
      advisorFeishuId: candidate.owner?.feishuUserId || null,
      projectOwnerFeishuId: project?.owner?.feishuUserId || null,
      riskLevel: riskLevel,
      summary: contentPayload.stageSummary,
    });
    if (!calResult.ok && calResult.status === "failed") {
      console.warn(`[post-hire] markOnboardingComplete ${dayMilestone}d calendar sync failed:`, calResult.errorMessage);
    }
  } catch (e) {
    console.warn(`[post-hire] markOnboardingComplete calendar sync exception:`, e);
  }

  return {
    checkinId: checkin.id,
    candidateId,
    dayMilestone,
    riskLevel,
    stageSummary: contentPayload.stageSummary,
    notifications,
  };
}

// ============== 飞书通知: 检查节点 ==============

async function sendCheckinNotifications(
  input: {
    candidate: any;
    project: any;
    dayMilestone: DayMilestone;
    content: SendCheckinCardInput["content"];
  }
): Promise<{
  advisor: FeishuNotifyResult;
  projectOwner: FeishuNotifyResult;
}> {
  const { candidate, project, dayMilestone, content } = input;

  const advisor: FeishuNotifyResult = candidate.owner?.feishuUserId
    ? await sendNotifyCard(
        buildAdvisorCheckinCard({ candidate, project, dayMilestone, content }),
        candidate.owner.feishuUserId,
      )
    : { ok: false, error: "advisor feishuUserId missing" };

  const projectOwner: FeishuNotifyResult = project?.owner?.feishuUserId
    ? await sendNotifyCard(
        buildProjectOwnerCheckinCard({ candidate, project, dayMilestone, content }),
        project.owner.feishuUserId,
      )
    : { ok: false, error: "project owner feishuUserId missing or no project" };

  // 写 Notification 日志
  try {
    await prisma.feishuNotification.create({
      data: {
        workspaceId: candidate.workspaceId,
        userId: candidate.owner?.id || null,
        type: `post_hire_checkin_${dayMilestone}d`,
        payload: JSON.stringify({
          candidateId: candidate.id,
          dayMilestone,
          riskLevel: content.riskLevel,
          advisor: { sent: advisor.ok, messageId: advisor.messageId, error: advisor.error },
          projectOwner: { sent: projectOwner.ok, messageId: projectOwner.messageId, error: projectOwner.error },
        }),
        status: advisor.ok || projectOwner.ok ? "sent" : "failed",
        feishuMsgId: advisor.messageId || projectOwner.messageId || null,
        errorMsg: advisor.error || projectOwner.error || null,
        sentAt: new Date(),
      },
    });
  } catch (e) {
    console.warn("[post-hire] 写 Notification 日志失败:", e);
  }

  return { advisor, projectOwner };
}

// ============== 月度回访推送 (单次) ==============

export interface SendFollowupReminderResult {
  followupPlanId: string;
  month: number;
  advisorSent: FeishuNotifyResult;
  projectOwnerSent: FeishuNotifyResult;
  persistedAt: string;
}

export async function sendFollowupReminder(
  followupPlanId: string,
  month: number
): Promise<SendFollowupReminderResult | null> {
  const planComm = await prisma.communication.findUnique({
    where: { id: followupPlanId },
  });
  if (!planComm || planComm.type !== "followup") return null;

  let planData: any;
  try {
    planData = JSON.parse(planComm.content || "{}");
  } catch {
    return null;
  }
  const candidate = await prisma.candidate.findUnique({
    where: { id: planComm.candidateId },
    include: { owner: { select: { id: true, name: true, feishuUserId: true } } },
  });
  if (!candidate) return null;

  let project: any = null;
  if (planData.projectId) {
    project = await prisma.project.findUnique({
      where: { id: planData.projectId },
      include: { client: true, owner: { select: { id: true, name: true, feishuUserId: true } } },
    });
  }

  const planItem = (planData.plan || []).find((p: any) => p.month === month);
  if (!planItem) return null;

  // 推顾问
  const advisorSent: FeishuNotifyResult = candidate.owner?.feishuUserId
    ? await sendNotifyCard(
        buildAdvisorFollowupCard({
          candidate,
          project,
          month,
          topics: planItem.topics || [],
          riskLevel: normalizeRiskLevel(planItem.riskLevel),
          talkingPoints: planItem.talkingPoints || [],
          escalationTriggers: planItem.escalationTriggers || [],
          overallAssessment: planData.overallAssessment || "",
          hireDate: planData.hireDate,
          contractMonths: planData.contractMonths,
        }),
        candidate.owner.feishuUserId,
      )
    : { ok: false, error: "advisor feishuUserId missing" };

  // 推项目负责人
  const projectOwnerSent: FeishuNotifyResult = project?.owner?.feishuUserId
    ? await sendNotifyCard(
        buildProjectOwnerFollowupCard({
          candidate, project, month,
          topics: planItem.topics || [],
          hireDate: planData.hireDate,
          contractMonths: planData.contractMonths,
        }),
        project.owner.feishuUserId,
      )
    : { ok: false, error: "project owner feishuUserId missing" };

  // 写回 transcript
  try {
    const t = planComm.transcript ? JSON.parse(planComm.transcript) : { schedule: {} };
    if (!t.schedule) t.schedule = {};
    const pushedMonths = Array.isArray(t.schedule.pushedMonths) ? t.schedule.pushedMonths : [];
    if (!pushedMonths.includes(month)) {
      pushedMonths.push(month);
      pushedMonths.sort((a: number, b: number) => a - b);
    }
    t.schedule.pushedMonths = pushedMonths;
    t.schedule.nextMilestoneMonth = month + 1;
    t.schedule.nextMilestoneAt = addMonthsIso(planData.hireDate, month);
    t.schedule.history = t.schedule.history || {};
    t.schedule.history[`month_${month}`] = {
      sentAt: new Date().toISOString(),
      advisorMessageId: advisorSent.messageId || null,
      projectOwnerMessageId: projectOwnerSent.messageId || null,
      status: advisorSent.ok || projectOwnerSent.ok ? "sent" : "failed",
    };
    await prisma.communication.update({
      where: { id: followupPlanId },
      data: { transcript: JSON.stringify(t) },
    });
  } catch (e) {
    console.warn("[post-hire] 写回 followup plan transcript 失败:", e);
  }

  // 日历同步
  try {
    const followupKindMap: Record<number, CheckinKind> = {
      1: "checkin_d30",
      2: "checkin_d60",
      3: "checkin_d90",
    };
    const calResult = await syncPostHireCheckinToCalendar({
      candidateId: candidate.id,
      candidateName: candidate.name,
      projectTitle: project?.title || null,
      communicationId: followupPlanId,
      kind: followupKindMap[month] || "checkin_d30",
      eventDate: addMonthsIso(planData.hireDate, month),
      advisorFeishuId: candidate.owner?.feishuUserId || null,
      projectOwnerFeishuId: project?.owner?.feishuUserId || null,
      riskLevel: normalizeRiskLevel(planItem.riskLevel),
      summary: (planItem.topics || []).slice(0, 3).join(", "),
    });
    if (!calResult.ok && calResult.status === "failed") {
      console.warn(`[post-hire] sendFollowupReminder month=${month} calendar sync failed:`, calResult.errorMessage);
    }
  } catch (e) {
    console.warn(`[post-hire] sendFollowupReminder month=${month} calendar sync exception:`, e);
  }

  // 写 Notification 日志
  const persistAt = new Date().toISOString();
  try {
    await prisma.feishuNotification.create({
      data: {
        workspaceId: candidate.workspaceId,
        userId: candidate.owner?.id || null,
        type: `post_hire_followup_month_${month}`,
        payload: JSON.stringify({
          followupPlanId,
          candidateId: candidate.id,
          month,
          advisor: { sent: advisorSent.ok, messageId: advisorSent.messageId, error: advisorSent.error },
          projectOwner: { sent: projectOwnerSent.ok, messageId: projectOwnerSent.messageId, error: projectOwnerSent.error },
        }),
        status: advisorSent.ok || projectOwnerSent.ok ? "sent" : "failed",
        feishuMsgId: advisorSent.messageId || projectOwnerSent.messageId || null,
        errorMsg: advisorSent.error || projectOwnerSent.error || null,
        sentAt: new Date(),
      },
    });
  } catch (e) {
    console.warn("[post-hire] 写 Notification 日志失败:", e);
  }

  return {
    followupPlanId,
    month,
    advisorSent,
    projectOwnerSent,
    persistedAt: persistAt,
  };
}

// ============== 跑批: runPostHireReminders ==============

export interface RunPostHireRemindersResult {
  scanned: number;
  sent: number;
  skipped: number;
  failed: number;
  details: Array<{
    followupPlanId: string;
    month: number;
    candidateId: string;
    action: "sent" | "skipped" | "failed";
    reason?: string;
  }>;
}

export interface RunPostHireRemindersOptions {
  nowMs?: number;
  force?: boolean;
  onlyActive?: boolean;
}

export async function runPostHireReminders(
  opts: RunPostHireRemindersOptions = {}
): Promise<RunPostHireRemindersResult> {
  const nowMs = opts.nowMs ?? Date.now();
  const force = Boolean(opts.force);
  const onlyActive = opts.onlyActive !== false;

  const plans = await prisma.communication.findMany({
    where: { type: "followup" },
    orderBy: { createdAt: "asc" },
  });

  const result: RunPostHireRemindersResult = {
    scanned: plans.length,
    sent: 0,
    skipped: 0,
    failed: 0,
    details: [],
  };

  for (const plan of plans) {
    let planData: any;
    try {
      planData = JSON.parse(plan.content || "{}");
    } catch {
      result.failed++;
      result.details.push({
        followupPlanId: plan.id,
        month: 0,
        candidateId: plan.candidateId,
        action: "failed",
        reason: "plan content 损坏",
      });
      continue;
    }

    const hireDate = planData.hireDate;
    const contractMonths = planData.contractMonths;
    if (!hireDate || !contractMonths) {
      result.failed++;
      result.details.push({
        followupPlanId: plan.id,
        month: 0,
        candidateId: plan.candidateId,
        action: "failed",
        reason: "plan 缺 hireDate / contractMonths",
      });
      continue;
    }

    const hireMs = new Date(hireDate).getTime();
    const monthsElapsed = Math.floor((nowMs - hireMs) / (1000 * 60 * 60 * 24 * 30)) + 1;
    if (monthsElapsed < 1 || monthsElapsed > contractMonths) {
      continue;
    }
    if (onlyActive) {
      const monthsSinceEnd = monthsElapsed - contractMonths;
      if (monthsSinceEnd > 1) continue;
    }

    const planItem = (planData.plan || []).find((p: any) => p.month === monthsElapsed);
    if (!planItem) continue;

    let alreadySent = false;
    if (plan.transcript && !force) {
      try {
        const t = JSON.parse(plan.transcript);
        const pushedMonths = t?.schedule?.pushedMonths || [];
        if (pushedMonths.includes(monthsElapsed)) {
          alreadySent = true;
        }
      } catch {}
    }
    if (alreadySent) {
      result.skipped++;
      result.details.push({
        followupPlanId: plan.id,
        month: monthsElapsed,
        candidateId: plan.candidateId,
        action: "skipped",
        reason: `month ${monthsElapsed} already sent`,
      });
      continue;
    }

    try {
      const sendResult = await sendFollowupReminder(plan.id, monthsElapsed);
      if (!sendResult) {
        result.failed++;
        result.details.push({
          followupPlanId: plan.id,
          month: monthsElapsed,
          candidateId: plan.candidateId,
          action: "failed",
          reason: "sendFollowupReminder returned null",
        });
        continue;
      }
      const ok = sendResult.advisorSent.ok || sendResult.projectOwnerSent.ok;
      if (ok) {
        result.sent++;
        result.details.push({
          followupPlanId: plan.id,
          month: monthsElapsed,
          candidateId: plan.candidateId,
          action: "sent",
        });
      } else {
        result.failed++;
        const err = sendResult.advisorSent.error || sendResult.projectOwnerSent.error;
        result.details.push({
          followupPlanId: plan.id,
          month: monthsElapsed,
          candidateId: plan.candidateId,
          action: "failed",
          reason: err,
        });
      }
    } catch (e: any) {
      result.failed++;
      result.details.push({
        followupPlanId: plan.id,
        month: monthsElapsed,
        candidateId: plan.candidateId,
        action: "failed",
        reason: e?.message?.slice(0, 100),
      });
    }
  }

  return result;
}
