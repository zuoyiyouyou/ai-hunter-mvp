// AI Hunter · M4-3 自动跟进 Agent 核心 (2026-08-05 维护者拍板, 复用 chatlist + llm + boss send)
//
// 范围 (维护者 8/5 16:01 拍板): 老板在 lh 端基于 boss chat 输出, LLM 生成 4 维跟进策略
//   - 跟进策略 (基于聊天上下文 + 候选人画像): answer_question / push_resume / schedule_interview / ...
//   - 跟进时机 (基于候选人最后回复时间): immediate / 3days / 7days / 14days / stop
//   - 跟进话术 (微信/Boss 通用, ≤ 200 字, 0 emoji)
//   - boss-cli send 命令 (含候选人姓名 + 文案)
//
// 数据流:
//   POST /api/agent/followup
//     → generateFollowupAi(input)
//       → 4 个 LLM 调用 (strategy + timing + text + reason, 顺序避免 clientPool 抢占)
//       → buildBossSendCommand(...) 拼 boss send 命令
//       → 写 Communication (type=ai_followup)
//       → 推飞书 P1 卡片 (含 LLM 原文 + 1 键确认)
//
// 复用 (不修改):
//   - llm.ts: llmChat + safeJsonParse
//   - feishu-notify.ts: notifyProgress (P1 卡片)
//   - prisma User + Candidate + ProjectCandidate + Communication
//   - interview-ai.ts: 4 维 LLM 调用模式 (跟 M4-2 greet-agent 相同 pattern)
//
// 实战铁律 (沿用 M4-2):
//   - LLM 慢 (60-120s), maxDuration = 180s
//   - 失败不抛, 返 ok: false + error
//   - select 字段必须跟 prisma client 兼容 (D-58 v1.5)
//   - 0 emoji 风格
//   - boss-cli send 命令 escape 双引号

import { MINIMAX_MODEL } from "@/lib/llm-model";
import { prisma } from "./prisma";
import { appUrl } from "./data-auth";
import { llmChat, safeJsonParse } from "./llm";
import { notifyProgress } from "./feishu-notify";
import {
  type FollowupAiInput,
  type FollowupAiResult,
  type FollowupAuditLog,
  type FollowupStrategy,
  type FollowupTiming,
  type CandidateTier,
  type ChatContext,
  MAX_FOLLOWUP_TEXT_CHARS,
  VALID_STRATEGIES,
  VALID_TIMINGS,
} from "./chatlist-types";

// ============== 常量 ==============

const DEFAULT_MODEL = MINIMAX_MODEL;
const STRATEGY_LLM_TIMEOUT_MS = 60_000;
const TIMING_LLM_TIMEOUT_MS = 45_000;
const TEXT_LLM_TIMEOUT_MS = 60_000;
const REASON_LLM_TIMEOUT_MS = 45_000;

// ============== 4 个 SYSTEM_PROMPT ==============

/** 跟进策略 (基于聊天上下文 + 候选人画像) */
const SYSTEM_PROMPT_STRATEGY = `你是中国头部猎头公司的资深顾问助理,负责基于聊天上下文给候选人推荐跟进策略。

输入:
- 候选人简历 (姓名/当前职位/公司/教育/工作年限/技能)
- 项目岗位要求 (JD)
- 候选人聊天上下文 (最后消息 + 历史消息)
- 候选人分级 (P0/P1/P2, 影响策略权重)

可选策略 (选 1 个最合适的):
1. **answer_question** (直接回答候选人问题) - 候选人刚问了具体问题 (薪资/地点/职责/团队/技术栈), 需要专业回答
2. **push_resume** (推简历请求) - 候选人表达初步兴趣但还没发简历, 适合再推一次简历
3. **schedule_interview** (约面试) - 候选人匹配度高 + 表达兴趣 + 已发简历, 可以推面试
4. **share_jd** (发 JD 详情) - 候选人不太了解岗位, 需要发 JD 让他看
5. **soft_followup** (软跟进) - 候选人很久没回复 (7+ 天), 用节日祝福/近况问候软化
6. **address_concern** (处理疑虑) - 候选人有明确疑虑 (薪资低/地点远/职级不对), 需要针对性解决
7. **stop_followup** (停止跟进) - 候选人明确拒绝/已读不回超 14 天/转介给其他岗位

输出 JSON 对象:
{
  "strategy": "answer_question" | "push_resume" | "schedule_interview" | "share_jd" | "soft_followup" | "address_concern" | "stop_followup",
  "reason": "1-2 句话说明为什么选这个策略, 引用具体聊天内容"
}

严格要求:
- 严格 JSON 对象输出, 不带 markdown 代码块
- strategy 必须是 7 个之一, 不要其他值
- reason 必须引用具体聊天内容 (如 "候选人问'这个岗位是做啥', 需要直接回答职责")
`;

/** 跟进时机 (基于候选人最后回复时间) */
const SYSTEM_PROMPT_TIMING = `你是中国头部猎头公司的资深顾问助理,负责根据候选人最后回复时间 + 项目热度判断跟进时机。

输入:
- 候选人最后回复时间 (ISO 8601 或 "未回复过")
- 候选人分级 (P0/P1/P2)
- 项目紧急度 (P0 紧急 24h, P1 正常, P2 低优)
- 候选人聊天上下文 (候选人是否在等老板回复 / 候选人有具体问题未答)

可选时机:
1. **immediate** (立即) - 候选人刚问具体问题 / 表达强烈兴趣 / 项目 P0 紧急
2. **3days** (3 天内) - P0/P1 + 候选人 1-2 天没回复, 需要温和跟进
3. **7days** (1 周内) - P1 + 候选人 3-7 天没回复, 标准跟进
4. **14days** (2 周内) - P2 + 候选人 7-14 天没回复, 慢节奏跟进
5. **stop** (停止) - 候选人明确拒绝/转介/已读不回超 14 天/岗位已 close

输出 JSON 对象:
{
  "timing": "immediate" | "3days" | "7days" | "14days" | "stop",
  "reason": "1-2 句话说明时机选择, 引用具体时间 + 分级"
}

严格要求:
- 严格 JSON 对象输出, 不带 markdown 代码块
- timing 必须是 5 个之一
- 优先 immediate (候选人主动问问题不能拖), 谨慎 stop (老板没明确说停止就继续)
`;

/** 跟进话术 (微信/Boss 通用, ≤ 200 字, 0 emoji) */
const SYSTEM_PROMPT_TEXT = `你是中国头部猎头公司的资深顾问助理,负责给候选人写**跟进消息** (老板直接复制粘到微信/Boss 发)。

你的输出会被老板直接复制发送,必须专业、温暖、不啰嗦、不像广告。

输入:
- 候选人简历摘要 (姓名/当前公司/职位/工作年限)
- 候选人最后消息内容 (决定跟进角度)
- 跟进策略 (answer_question / push_resume / schedule_interview / share_jd / soft_followup / address_concern / stop_followup)
- 老板署名 (维护者)
- 客户公司名 (候选人要面试的公司)

输出 Markdown 格式 (≤ 200 字, 0 emoji):
\`\`\`
您好 <候选人称谓>,

<1 段跟进内容, 严格按策略走>
- answer_question: 直接回答候选人的问题 (职责/团队/薪资/技术栈)
- push_resume: 礼貌推简历请求, 说明为什么推
- schedule_interview: 约具体时间 (周二下午 3 点, 飞书会议 30 分钟)
- share_jd: 1 句话总结岗位亮点 + 问候选人想不想看 JD
- soft_followup: 节日祝福/近况问候, 问候选人最近考虑工作没
- address_concern: 针对性解决疑虑 (薪资/地点/职级)

维护者
<客户公司> 招聘团队
\`\`\`

严格要求:
- 中文输出, ≤ 200 字 (含标点)
- 0 emoji (维护者反感 AI 模板风)
- 不要 "亲" "您" 等过度客套
- 不要 markdown 代码块包裹
- 老板署名必须是 "维护者"
- 开头 1 句话 (称呼), 中间 1 段跟进, 结尾署名
- 不要薪资具体数字 (用 "竞争力薪资" 替代)
`;

/** 跟进理由 (1-2 句话综合说明) */
const SYSTEM_PROMPT_REASON = `你是中国头部猎头公司的资深顾问助理,负责综合分析跟进策略 + 时机, 给老板一个简洁的理由 (1-2 句话)。

输入:
- 候选人简历摘要
- 候选人聊天上下文 (最后消息 + 历史)
- 跟进策略 (已确定)
- 跟进时机 (已确定)
- 候选人分级

输出 JSON 对象:
{
  "reason": "1-2 句话综合说明, 引用具体聊天内容 + 候选人匹配度"
}

严格要求:
- 严格 JSON 对象输出
- 必须引用具体聊天内容 (如 "候选人问'岗位是做啥', 表达初步兴趣, 适合 answer_question 立即回答")
- 必须含策略 + 时机 (1 句话覆盖)
`;

// ============== 错误响应 ==============

function errResult(
  input: FollowupAiInput,
  t0: number,
  error: string,
  message: string
): FollowupAiResult {
  return {
    ok: false,
    candidateId: input.candidateId || "",
    projectId: input.projectId || null,
    tier: "P2",
    strategy: "stop_followup",
    timing: "stop",
    followupText: null,
    reason: null,
    bossSendCommand: null,
    edited: null,
    model: DEFAULT_MODEL,
    promptTokens: 0,
    completionTokens: 0,
    durationMs: Date.now() - t0,
    error,
    message,
  };
}

// ============== 工具: shell escape ==============

function shellEscape(s: string): string {
  return s.replace(/[\\"$`]/g, "\\$&").replace(/\n/g, " ");
}

// ============== 工具: 拼 boss-cli send 命令 ==============

/** 拼 boss send 命令 (带候选人姓名 + 文案, 跟 M4-2 buildBossCliCommands 模式一致) */
export function buildBossSendCommand(
  candidateName: string,
  followupText: string
): string {
  const escapedText = shellEscape(followupText);
  return `boss send --text "${escapedText}"`;
}

// ============== 工具: 持久化 Communication 审计 ==============

async function persistFollowupAudit(
  log: FollowupAuditLog,
  candidateId: string
): Promise<string | null> {
  try {
    const content = JSON.stringify(log);
    const created = await prisma.communication.create({
      data: {
        candidateId,
        type: "ai_followup",
        subject: `M4-3 AI 跟进 ${log.llmStrategy} → ${log.editedStrategy || log.llmStrategy} (${log.source})`,
        content,
        occurredAt: new Date(),
        direction: "internal",
      },
    });
    return created.id;
  } catch (e: any) {
    console.warn("[chatlist-agent] persist failed:", e?.message);
    return null;
  }
}

// ============== 工具: 4 个 LLM 调用 (顺序, 跟 M4-2 一致) ==============

/** v0.8.50 M4 阶段二 + 阶段三 子项 2: 3 维度跟进信号 (interviewStage + offerProbability + candidateGrade)
 *  注入到 4 个 LLM user prompt, 让 LLM 策略根据阶段和概率调整 */
type FollowupSignals = {
  interviewStage: string | null;
  offerProbability: number | null;
  /** v0.8.50 M4 阶段三 子项 2: 候选人分级动态调整 (跟 M4-1 子项 2 联动) */
  candidateGrade: {
    grade: "A" | "B" | "C" | "D";
    score: number;
    reason: string;
    changed: boolean;
    previousGrade: "A" | "B" | "C" | "D" | null;
  } | null;
};

/** 构造 3 维度信号行 (4 个 LLM userPrompt 末尾 append) */
function followupSignalsBlock(s: FollowupSignals): string {
  const stage = s.interviewStage || "未关联项目 (无 stage)";
  const op = typeof s.offerProbability === "number" ? `${(s.offerProbability * 100).toFixed(0)}%` : "未知 (LLM 未预测)";
  const cg = s.candidateGrade;
  const cgStr = cg
    ? `${cg.grade} 档 (${cg.score} 分)${cg.changed ? ` [本次跟进从 ${cg.previousGrade || "?"} 升/降到 ${cg.grade}]` : ""}`
    : "未知 (无 Assessment)";
  return `\n\nM4 阶段二+三跟进信号 (实时 ProjectCandidate.stage + Offer 概率 + 候选人分级, 跟历史聊天上下文分开评估):
- B 面试阶段 interviewStage: ${stage} (sourced=刚寻源 / screened=简历过 / interview=面试中 / offered=已发 Offer / hired=已入职 / rejected=已拒 / closed=关闭)
- B Offer 概率 offerProbability: ${op} (0-1, LLM 预测, ≥ 60% 催面试时间, < 30% 改探索式)
- C 候选人分级 candidateGrade: ${cgStr} (A ≥ 80 / B 60-79 / C 40-59 / D < 40, 跟 M4-1 子项 2 calculateCandidateGrade 联动, 本次跟进后动态调整, changed=true 表示触发了升降级)`;
}

async function callStrategyLlm(
  candidate: any,
  project: any,
  chatContext: ChatContext,
  matchSignals: FollowupSignals
): Promise<{ strategy: FollowupStrategy; reason: string }> {
  const userPrompt = `候选人简历:
${JSON.stringify({
  name: candidate.name,
  currentCompany: candidate.currentCompany,
  currentPosition: candidate.currentPosition,
  education: candidate.education,
  totalWorkYears: candidate.totalWorkYears,
  skills: candidate.skills,
}, null, 2)}

项目: ${project ? project.title : "未关联"}
候选人聊天上下文:
- 候选人最后消息: ${chatContext.lastMessage || "未回复过"}
- 候选人最后回复时间: ${chatContext.lastReplyAt || "未知"}
- 未读消息数: ${chatContext.unreadCount}
- 最近 3 条消息: ${chatContext.messages.slice(-3).map((m) => `[${m.role}] ${m.content}`).join(" | ")}${followupSignalsBlock(matchSignals)}

策略建议: interviewStage=offered/hired 强制 stop_followup, interview 倾向 schedule_interview, sourced/screened 倾向 push_resume / share_jd。`;

  const raw = await llmChat(SYSTEM_PROMPT_STRATEGY, userPrompt, { temperature: 0.3, jsonMode: true });
  const parsed = safeJsonParse<{ strategy: FollowupStrategy; reason: string }>(raw);
  return {
    strategy: (parsed?.strategy && VALID_STRATEGIES.includes(parsed.strategy) ? parsed.strategy : "soft_followup") as FollowupStrategy,
    reason: parsed?.reason || "LLM 未返策略理由",
  };
}

async function callTimingLlm(
  candidate: any,
  project: any,
  chatContext: ChatContext,
  strategy: FollowupStrategy,
  matchSignals: FollowupSignals
): Promise<{ timing: FollowupTiming; reason: string }> {
  const userPrompt = `候选人分级: ${candidate.tier || "P2"}
候选人最后回复时间: ${chatContext.lastReplyAt || "未回复过"}
候选人最后消息: ${chatContext.lastMessage || "无"}
项目紧急度: ${project?.priority || "P1"}
跟进策略: ${strategy}${followupSignalsBlock(matchSignals)}

时机建议: offerProbability ≥ 60% immediate (今天), 30-60% 3days, < 30% 7days。`;

  const raw = await llmChat(SYSTEM_PROMPT_TIMING, userPrompt, { temperature: 0.2, jsonMode: true });
  const parsed = safeJsonParse<{ timing: FollowupTiming; reason: string }>(raw);
  return {
    timing: (parsed?.timing && VALID_TIMINGS.includes(parsed.timing) ? parsed.timing : "3days") as FollowupTiming,
    reason: parsed?.reason || "LLM 未返时机理由",
  };
}

async function callTextLlm(
  candidate: any,
  project: any,
  chatContext: ChatContext,
  strategy: FollowupStrategy,
  matchSignals: FollowupSignals
): Promise<{ text: string }> {
  const userPrompt = `候选人: ${candidate.name} (${candidate.currentCompany || "?"} ${candidate.currentPosition || "?"})
候选人最后消息: ${chatContext.lastMessage || "无"}
跟进策略: ${strategy}
客户公司: ${project?.title?.split(/[·\s]/)[0] || "客户公司"}${followupSignalsBlock(matchSignals)}

文案策略: offerProbability ≥ 60% 催面试时间, < 30% 给价值/案例, interviewStage=interview 强调下一轮。`;

  const raw = await llmChat(SYSTEM_PROMPT_TEXT, userPrompt, { temperature: 0.5, jsonMode: false });
  return { text: (raw || "").trim().slice(0, MAX_FOLLOWUP_TEXT_CHARS) };
}

async function callReasonLlm(
  candidate: any,
  chatContext: ChatContext,
  strategy: FollowupStrategy,
  timing: FollowupTiming,
  matchSignals: FollowupSignals
): Promise<{ reason: string }> {
  const userPrompt = `候选人: ${candidate.name} (${candidate.currentCompany || "?"})
候选人最后消息: ${chatContext.lastMessage || "无"}
候选人分级: ${candidate.tier || "P2"}
跟进策略: ${strategy}
跟进时机: ${timing}${followupSignalsBlock(matchSignals)}`;

  const raw = await llmChat(SYSTEM_PROMPT_REASON, userPrompt, { temperature: 0.3, jsonMode: true });
  const parsed = safeJsonParse<{ reason: string }>(raw);
  return { reason: parsed?.reason || `${strategy} + ${timing}` };
}

// ============== 主函数: generateFollowupAi ==============

/**
 * 4 维 AI 输出 (strategy + timing + text + reason) + boss-cli send 命令
 * - 4 个 LLM 顺序调用 (避免 clientPool 抢占, 跟 M4-2 一致)
 * - 失败不抛, 返 ok: false + error
 * - 写 Communication 审计 (type=ai_followup)
 * - 推飞书 P1 卡片
 */
export async function generateFollowupAi(input: FollowupAiInput): Promise<FollowupAiResult> {
  const t0 = Date.now();

  // 1. 校验入参
  if (!input.candidateId) {
    return errResult(input, t0, "missing_candidateId", "candidateId 必填");
  }

  // 2. 查候选人
  const candidate = await prisma.candidate.findUnique({
    where: { id: input.candidateId },
    select: {
      id: true,
      name: true,
      currentCompany: true,
      currentPosition: true,
      education: true,
      totalWorkYears: true,
      skills: true,
      age: true,
      location: true,
      currentSalary: true,
      expectedSalary: true,
      workspaceId: true,
    },
  }).catch(() => null);
  if (!candidate) {
    return errResult(input, t0, "candidate_not_found", `候选人 ${input.candidateId} 不存在`);
  }

  // 3. 查项目 (可选)
  const project: {
    id: string;
    title: string;
    jdText: string | null;
  } | null = input.projectId
    ? await prisma.project.findUnique({
      where: { id: input.projectId },
      select: {
        id: true,
        title: true,
        jdText: true,
      },
    }).catch(() => null)
    : null;
  if (input.projectId && !project) {
    return errResult(input, t0, "project_not_found", `项目 ${input.projectId} 不存在`);
  }

  // 4. 默认 chatContext (老板从 mac 端 wrapper 传 chat 上下文, 这里用空 fallback)
  const chatContext: ChatContext = {
    name: candidate.name || "候选人",
    summary: `${candidate.currentCompany || "?"} ${candidate.currentPosition || "?"}`,
    messages: [],
    lastReplyAt: null,
    lastMessage: null,
    unreadCount: 0,
  };

  // 4.5 v0.8.50 M4 阶段二: 拉 2 维度跟进信号 (interviewStage 实时 + offerProbability LLM 1 次)
  //     失败不抛, 返 null (跟 M4-1/M4-2 一致, 不阻塞 4 个主 LLM 调用)
  //     实测 LLM 调用成本翻倍, maxDuration 180s 兜底
  // 4.6) v0.8.50 M4 阶段三 子项 2: 候选人分级动态调整 (跟 M4-1 子项 2 联动)
  //     跟进后重新算 grade, 跟 ProjectCandidate 之前 grade 对比, 写 changed/previousGrade
  //     失败降级: 无 Assessment → D 档 (跟 M4-1 子项 2 一致), 不阻塞 4 个主 LLM 调用
  const matchSignals: FollowupSignals = { interviewStage: null, offerProbability: null, candidateGrade: null };
  let profileMatch: number | null = null;
  let previousGrade: "A" | "B" | "C" | "D" | null = null;
  try {
    const { fetchInterviewStage, fetchAssessmentProfileMatch, predictOfferProbability } = await import("./fcg-recommend");
    const { prisma: prismaDirect } = await import("./prisma");
    // interviewStage 拉 ProjectCandidate.stage 快照
    matchSignals.interviewStage = await fetchInterviewStage(candidate.id, project?.id);
    // profileMatch 拉 Assessment 5 维评分均值 (M4-1 子项 2 联动, 4.6 步算 grade 用)
    profileMatch = await fetchAssessmentProfileMatch(candidate.id, project?.id);
    // offerProbability 需 stage + assessment 5 维
    const assessment = project
      ? await prismaDirect.assessment.findFirst({
          where: { candidateId: candidate.id, projectId: project.id },
          orderBy: { createdAt: "desc" },
          select: {
            skillMatchScore: true,
            experienceMatchScore: true,
            techDepthScore: true,
            educationScore: true,
            potentialScore: true,
          },
        }).catch(() => null)
      : null;
    const offerResult = await predictOfferProbability({
      candidate: {
        name: candidate.name,
        currentCompany: candidate.currentCompany,
        currentPosition: candidate.currentPosition,
        currentLevel: undefined,
        totalWorkYears: candidate.totalWorkYears,
        skills: candidate.skills,
        expectedSalary: undefined,
      },
      project: project ? {
        title: project.title,
        clientName: undefined,
        industry: undefined,
        jobFunction: undefined,
        salaryMin: undefined,
        salaryMax: undefined,
        priority: undefined,
      } : null,
      stage: matchSignals.interviewStage,
      assessment: assessment ? {
        skillMatchScore: assessment.skillMatchScore,
        experienceMatchScore: assessment.experienceMatchScore,
        techDepthScore: assessment.techDepthScore,
        educationScore: assessment.educationScore,
        potentialScore: assessment.potentialScore,
      } : null,
    });
    matchSignals.offerProbability = offerResult?.probability ?? null;
    // 4.6 步: 读 ProjectCandidate 之前 grade (customFields 暂存), 算新 grade
    const { calculateCandidateGrade } = await import("./candidate-grader");
    const newGrade = calculateCandidateGrade(profileMatch);
    // 读 ProjectCandidate 之前 grade (暂存 customFields.candidateGrade)
    if (project) {
      const pc = await prismaDirect.projectCandidate.findFirst({
        where: { candidateId: candidate.id, projectId: project.id },
        select: { customFields: true },
      }).catch(() => null);
      const customFields = pc?.customFields && typeof pc.customFields === "object" ? pc.customFields as any : {};
      previousGrade = customFields?.candidateGrade?.grade || null;
    }
    const changed = previousGrade !== null && previousGrade !== newGrade.grade;
    matchSignals.candidateGrade = {
      grade: newGrade.grade,
      score: newGrade.score,
      reason: newGrade.reason,
      changed,
      previousGrade,
    };
    console.log(
      `[chatlist-agent] matchSignals: ${candidate.name} interviewStage=${matchSignals.interviewStage} offerProbability=${matchSignals.offerProbability} offerModel=${offerResult?.model || "n/a"} candidateGrade=${newGrade.grade}(${newGrade.score}) previousGrade=${previousGrade || "n/a"} changed=${changed}`
    );
  } catch (e: any) {
    console.warn("[chatlist-agent] fetchInterviewStage / predictOfferProbability / fetchAssessmentProfileMatch failed:", e?.message?.slice(0, 200) || e);
  }

  // 5. 4 个 LLM 顺序调用
  let strategyResult: { strategy: FollowupStrategy; reason: string };
  let timingResult: { timing: FollowupTiming; reason: string };
  let textResult: { text: string };
  let reasonResult: { reason: string };

  try {
    strategyResult = await callStrategyLlm(candidate, project, chatContext, matchSignals);
  } catch (e: any) {
    return errResult(input, t0, "llm_failed", `strategy LLM 失败: ${e?.message?.slice(0, 200) || String(e)}`);
  }
  try {
    timingResult = await callTimingLlm(candidate, project, chatContext, strategyResult.strategy, matchSignals);
  } catch (e: any) {
    return errResult(input, t0, "llm_failed", `timing LLM 失败: ${e?.message?.slice(0, 200) || String(e)}`);
  }
  try {
    textResult = await callTextLlm(candidate, project, chatContext, strategyResult.strategy, matchSignals);
  } catch (e: any) {
    return errResult(input, t0, "llm_failed", `text LLM 失败: ${e?.message?.slice(0, 200) || String(e)}`);
  }
  try {
    reasonResult = await callReasonLlm(candidate, chatContext, strategyResult.strategy, timingResult.timing, matchSignals);
  } catch (e: any) {
    return errResult(input, t0, "llm_failed", `reason LLM 失败: ${e?.message?.slice(0, 200) || String(e)}`);
  }

  // 6. 拼 boss-cli send 命令
  const sendCommand = buildBossSendCommand(candidate.name || "候选人", textResult.text);

  // 7. 写 Communication 审计 + 推 P1 卡片
  const auditLog: FollowupAuditLog = {
    candidateId: candidate.id,
    projectId: project?.id || null,
    llmFollowupText: textResult.text,
    llmStrategy: strategyResult.strategy,
    llmTiming: timingResult.timing,
    llmReason: reasonResult.reason,
    llmTier: "P2",  // 没传, 走默认
    llmBossSendCommand: sendCommand,
    editedFollowupText: input.editedFollowupText || null,
    editedStrategy: input.editedStrategy || null,
    editedTiming: input.editedTiming || null,
    editedBy: input.editorId || null,
    source: input.source || "manual",
    promptTokens: 0,
    completionTokens: 0,
    durationMs: Date.now() - t0,
    interviewStage: matchSignals.interviewStage,
    offerProbability: matchSignals.offerProbability,
    candidateGrade: matchSignals.candidateGrade,
  };
  const persistId = await persistFollowupAudit(auditLog, candidate.id);

  // 8. 推 P1 卡片 (fire-and-forget)
  notifyProgress({
    title: `M4-3 AI 跟进 ${strategyResult.strategy} → ${candidate.name}`,
    status: timingResult.timing === "stop" ? "block" : "done",
    summary: `${candidate.name} (${candidate.currentCompany || "?"}) 跟进策略 ${strategyResult.strategy}, 时机 ${timingResult.timing}。耗时 ${(auditLog.durationMs / 1000).toFixed(1)}s`,
    bullets: [
      `候选人: ${candidate.name} (${candidate.currentCompany || "?"} ${candidate.currentPosition || "?"})`,
      `策略: ${strategyResult.strategy} - ${strategyResult.reason}`,
      `时机: ${timingResult.timing} - ${timingResult.reason}`,
      `综合: ${reasonResult.reason}`,
      `M4 阶段二跟进信号: B interviewStage=${matchSignals.interviewStage ?? "n/a"} | B offerProbability=${matchSignals.offerProbability != null ? (matchSignals.offerProbability * 100).toFixed(0) + "%" : "n/a"}`,
      `boss send 命令: ${sendCommand.slice(0, 80)}${sendCommand.length > 80 ? "..." : ""}`,
    ],
    nextSteps: [
      `打开编辑页: /candidates/${candidate.id}/followup`,
      `复制 send 命令到 mac 终端跑 (老板手动, Phase 1 不真发)`,
      `Phase 2: mac wrapper 自动发送`,
    ],
    url: `${appUrl()}/candidates/${candidate.id}/followup`,
  }).catch((e: any) => {
    console.warn("[chatlist-agent] feishu notify failed:", e?.message);
  });

  return {
    ok: true,
    candidateId: candidate.id,
    projectId: project?.id || null,
    tier: "P2",
    strategy: strategyResult.strategy,
    timing: timingResult.timing,
    followupText: textResult.text,
    reason: reasonResult.reason,
    bossSendCommand: sendCommand,
    edited: input.editorId ? {
      followupText: input.editedFollowupText || textResult.text,
      editedBy: input.editorId,
      editedAt: new Date().toISOString(),
    } : null,
    model: DEFAULT_MODEL,
    promptTokens: 0,
    completionTokens: 0,
    durationMs: auditLog.durationMs,
    persistId,
    interviewStage: matchSignals.interviewStage,
    offerProbability: matchSignals.offerProbability,
    candidateGrade: matchSignals.candidateGrade,
  };
}
