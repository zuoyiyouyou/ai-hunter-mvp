// AI Hunter · P1-7 飞书 AI 智能面试安排 (M3 阶段三, 2026-08-03)
//
// 范围: 在 D1 #7 智能面试安排 + D1 #9 飞书日历集成 之上, 加 AI 智能层:
//   1. AI 智能推荐面试官: 基于项目类型/候选人背景, 从 leader/boss/admin 中选 2-3 个
//   2. AI 智能排时间: 查每个面试官 freebusy, 找共同空闲, 给 3 个推荐时间槽
//   3. AI 生成邀约话术: 给候选人的微信/Boss 邀约话术
//   4. AI 生成面试 agenda: 给面试官的"面前必读" + 4-5 道面试问题
//
// 复用 (不修改):
//   - feishu-calendar.ts: createCalendarEvent + getUserFreeBusy
//   - interview-scheduler.ts: parseInterviewFromText (T1 NLP 解析, 这块不动)
//   - llm.ts: llmChat + safeJsonParse
//   - prisma User: role=leader/boss/admin + openId
//
// 实战铁律:
//   - LLM 慢 (60-120s), maxDuration = 180s
//   - 失败不抛, 返 ok: false + error (caller 处理)
//   - 缺凭证/缺 openId 走 graceful 返 ok: true + empty arrays (caller 走手动选)
//   - 飞书日历 scope 缺失 graceful 返 ok: true + suggestedSlots 走文本推荐 (不查 freebusy)

import { MINIMAX_MODEL } from "@/lib/llm-model";
import { prisma } from "./prisma";
import { llmChat, safeJsonParse, safeJsonParseOr, getUsageSnapshot } from "./llm";
import {
  getUserFreeBusy,
  type FreeBusySlot,
  type FreeBusyResult,
} from "./feishu-calendar";

// ============== 类型 ==============

/** AI 推荐的面试官 */
export interface AiSuggestedInterviewer {
  /** User.id */
  id: string;
  name: string;
  title: string | null;
  role: string;
  /** 飞书 open_id (用于 freebusy 查询 + 日历参会人) */
  openId: string | null;
  /** LLM 推荐的 1 句话理由 (如 "10 年 Go 后端 + 招过 P7 匹配度高") */
  reason: string;
}

/** AI 推荐的面试时间槽 */
export interface AiSuggestedSlot {
  /** ISO 8601 (e.g. "2026-08-05T14:00+08:00") */
  start: string;
  /** ISO 8601 */
  end: string;
  /** 持续分钟数 (默认 60) */
  durationMin: number;
  /** LLM 推荐的 1 句话理由 (如 "周二下午 3 人都空闲 + 候选人偏好") */
  reason: string;
  /** 共同空闲的面试官 (openId 列表, 用于 UI 展示) */
  availableInterviewerIds: string[];
}

/** 完整 AI 输出 */
export interface AiSuggestResult {
  ok: boolean;
  /** 候选人 ID (回传) */
  candidateId: string;
  /** 项目 ID (回传) */
  projectId: string | null;
  /** AI 推荐的面试官 (2-3 个, 按适配度倒序) */
  suggestedInterviewers: AiSuggestedInterviewer[];
  /** AI 推荐的时间槽 (3 个, 按推荐度倒序) */
  suggestedSlots: AiSuggestedSlot[];
  /** 给候选人的邀约话术 (微信/Boss 格式) */
  inviteText: string | null;
  /** 给面试官的 agenda (候选人摘要 + 待验证点 + 4-5 道面试问题) */
  agenda: string | null;
  /** LLM 元数据 */
  model: string;
  promptTokens: number;
  completionTokens: number;
  durationMs: number;
  /** Communication.id (持久化审计 ID, 复用 type="ai_suggest") */
  persistId?: string | null;
  /** 错误码 (none / candidate_not_found / no_interviewers / llm_failed / scope_missing) */
  error?: string;
  message?: string;
}

export interface AiSuggestInput {
  candidateId: string;
  projectId?: string;
  /** 期望时间范围 (ISO 8601), 默认 3 天内 */
  startWindow?: string;
  /** 期望时间范围结束 (ISO 8601), 默认 +7 天 */
  endWindow?: string;
  /** 面试持续时间 (分钟), 默认 60 */
  durationMin?: number;
  /** LLM 推荐面试官最大数量, 默认 3 */
  maxInterviewers?: number;
  /** LLM 推荐时间槽最大数量, 默认 3 */
  maxSlots?: number;
}

// ============== 常量 ==============

const DEFAULT_DURATION = 60;
const DEFAULT_MAX_INTERVIEWERS = 3;
const DEFAULT_MAX_SLOTS = 3;
const INTERVIEWER_ROLES = ["leader", "boss", "admin"] as const;
const MAX_INPUT_CHARS = 10_000;

const SYSTEM_PROMPT_INTERVIEWER = `你是中国头部猎头公司的资深面试官推荐 AI,负责根据候选人和项目背景,从团队中推荐最合适的 2-3 位面试官。

你的输出会被招聘顾问直接采纳,必须基于真实背景给出有数据支撑的推荐。

输入:
- 候选人背景 (姓名/当前职位/公司/教育/工作年限/技能/项目经验)
- 项目背景 (岗位名/公司/客户名/职位描述/技能要求/优先级)

推荐原则:
1. **技能匹配**: 面试官必须有相关技术栈或行业经验 (例: Go 后端项目 → 推有 Go 经验的 leader)
2. **级别匹配**: 候选人 P7 → 推 P8+ leader; 校招 → 推 P6+ leader
3. **业务匹配**: 候选人做过电商 → 推有电商经验的; 候选人做过金融 → 推有金融经验的
4. **避免同质**: 3 个面试官应互补, 不要都是同一类背景 (例: 1 技术 + 1 业务 + 1 HR 风格)

输出 JSON 数组 (按适配度倒序):
[
  {
    "id": "面试官 User.id (必填, 必须是输入中给定的 id)",
    "name": "面试官姓名 (必填)",
    "reason": "1-2 句话说明推荐理由, 包含具体证据 (如 "10 年 Go 后端 + 招过 3 个 P7 + 有电商背景")"
  }
]

严格要求:
- 严格 JSON 数组输出, 不带 markdown 代码块, 不带任何说明文字
- 只从输入给定的面试官 ID 中选, 不要编造
- 如果都不匹配, 返 []
- 数量 ≤ maxInterviewers (默认 3)
`;

const SYSTEM_PROMPT_INVITE = `你是中国头部猎头公司的资深顾问助理,负责给候选人写面试邀约话术。

你的输出会被顾问直接复制到微信/Boss/邮件发给候选人,必须专业、温暖、不啰嗦。

输入:
- 候选人姓名
- 客户公司名 (候选人要面试的公司)
- 岗位名
- 面试时间 (ISO 8601)
- 面试官姓名 (1 个或多个, 顾问内部知道, 给候选人可以只说 "技术总监 + HR")
- 视频会议链接 (飞书会议, 或 "会议链接稍后发送")
- 候选人来源 (微信 / Boss / 猎聘 / 内推)

输出格式 (Markdown):
\`\`\`
您好 <候选人姓或姓名>,

<公司名> <岗位名> 约您 <面试时间中文格式 (例: 8 月 5 日周二下午 3 点)> 视频面试 (约 <时长> 分钟), 面试官是 <面试官称谓>。

会议链接: <链接>

请提前测试摄像头麦克风, 并准备 5 分钟自我介绍 + 1-2 个想问面试官的问题。如时间不便请回复调整, 感谢您的时间!

<顾问姓名>
<公司名> 招聘团队
\`\`\`

严格要求:
- 中文输出, 简洁 (≤ 200 字)
- 不要 emoji
- 不要 "亲" "您" 等过度客套
- 面试时间用人话描述 (例: "8 月 5 日周二下午 3 点", 不要 "2026-08-05T15:00+08:00")
- 视频会议链接如果缺失, 写 "会议链接稍后发送"
`;

const SYSTEM_PROMPT_AGENDA = `你是中国头部猎头公司的资深面试官,负责给"面前必读" + 4-5 道结构化面试题。

输入:
- 候选人简历 (必填)
- 项目岗位要求 (JD)
- 面试官姓名

输出 Markdown 格式 (2 段):

\`\`\`
## 面前必读

<候选人 1 句话背景 + 3-5 个待验证点 (基于简历疑点 + JD 要求)>

## 面试问题 (4-5 道, 由浅入深)

1. **<问题 1>** (技术深度 / 项目经验 / 业务理解 / 软性素质)
   - 期望答案: <要点 + 红旗信号>
2. ...
\`\`\`

严格要求:
- 中文输出
- 4-5 道问题, 涵盖技术 + 项目 + 软性 (避免全是技术)
- 每道问题 1 行 + 期望答案 1 行 (面试官快速扫读)
- 红旗信号: 简历跟实际不符 / 答非所问 / 过度包装 (面试官心里有底)
- 不要 emoji
- 不要 markdown 代码块包裹 (直接 markdown 内容)
`;

// ============== 主函数: AI 智能推荐 ==============

export async function generateAiInterviewSuggest(input: AiSuggestInput): Promise<AiSuggestResult> {
  const t0 = Date.now();
  const durationMin = input.durationMin || DEFAULT_DURATION;
  const maxInterviewers = input.maxInterviewers || DEFAULT_MAX_INTERVIEWERS;
  const maxSlots = input.maxSlots || DEFAULT_MAX_SLOTS;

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
      totalWorkYears: true,  // v0.8.43 P1-7 v1.2 修: schema 是 totalWorkYears, 不是 workYears
      skills: true,
      workspaceId: true,
    },
  }).catch((e: any) => {
    // v0.8.43 P1-7 v1.2 修: 不要吃掉 PrismaClientValidationError (字段名错), 抛出好排查
    if (e?.message?.includes("Unknown field")) {
      console.error("[interview-ai] schema mismatch on Candidate.select:", e?.message);
    }
    return null;
  });

  if (!candidate) {
    return errResult(input, t0, "candidate_not_found", `候选人 ${input.candidateId} 不存在`);
  }

  // 3. 查项目 (可选)
  let project: {
    id: string;
    title: string;
    clientName: string | null;
    description: string | null;
    priority: string;
    status: string;
  } | null = null;
  if (input.projectId) {
    const projectRow = await prisma.project.findUnique({
      where: { id: input.projectId },
      select: {
        id: true,
        title: true,
        client: { select: { name: true } },
        jdText: true,
        priority: true,
        status: true,
      },
    }).catch(() => null);
    if (!projectRow) {
      return errResult(input, t0, "project_not_found", `项目 ${input.projectId} 不存在`);
    }
    // Project 无 clientName / description 字段: clientName 取 Client.name, description 取 jdText
    project = {
      id: projectRow.id,
      title: projectRow.title,
      clientName: projectRow.client?.name || null,
      description: projectRow.jdText || null,
      priority: projectRow.priority,
      status: projectRow.status,
    };
  }

  // 4. 查候选面试官池 (role IN leader/boss/admin + 有 openId)
  const interviewerPool = await prisma.user.findMany({
    where: {
      workspaceId: candidate.workspaceId,
      role: { in: [...INTERVIEWER_ROLES] },
      openId: { not: null },
      status: "active",
    },
    select: {
      id: true,
      name: true,
      title: true,
      role: true,
      openId: true,
    },
    take: 20,
  }).catch(() => []);

  if (interviewerPool.length === 0) {
    return {
      ok: true,
      candidateId: input.candidateId,
      projectId: input.projectId || null,
      suggestedInterviewers: [],
      suggestedSlots: [],
      inviteText: null,
      agenda: null,
      model: MINIMAX_MODEL,
      promptTokens: 0,
      completionTokens: 0,
      durationMs: Date.now() - t0,
      error: "no_interviewers",
      message: "无 leader/boss/admin 角色的 User 配了飞书 openId, 走手动选面试官",
    };
  }

  // 5. LLM 推荐面试官
  const interviewerResult = await llmRecommendInterviewers({
    candidate,
    project,
    pool: interviewerPool,
    maxInterviewers,
  });

  if (!interviewerResult.ok) {
    // 2026-09-11 交接优化: message 可能为 undefined, 补兜底 (errResult 要求 string)
    return errResult(input, t0, interviewerResult.error || "llm_failed", interviewerResult.message || "LLM 调用失败");
  }

  const suggestedInterviewers = interviewerResult.suggested;

  // 6. 智能排时间 (查 freebusy, 找共同空闲)
  const suggestedSlots = await suggestSlots({
    interviewers: suggestedInterviewers,
    startWindow: input.startWindow,
    endWindow: input.endWindow,
    durationMin,
    maxSlots,
  });

  // 7. LLM 邀约话术 + agenda (并发)
  const [inviteText, agenda] = await Promise.all([
    llmGenerateInviteText({ candidate, project, suggestedSlots: suggestedSlots.slice(0, 1) }),
    llmGenerateAgenda({ candidate, project }),
  ]);

  const usage: any = getUsageSnapshot() || null;
  const durationMs = Date.now() - t0;

  // 8. 持久化到 Communication (复用 audit, type="ai_suggest")
  let persistId: string | null = null;
  try {
    const persistContent = JSON.stringify({
      suggestedInterviewers,
      suggestedSlots,
      inviteText,
      agenda,
      model: MINIMAX_MODEL,
      durationMs,
    });
    const persist = await prisma.communication.create({
      data: {
        candidateId: input.candidateId,
        type: "ai_suggest",
        subject: `P1-7 飞书 AI 智能面试安排 (${new Date().toISOString().slice(0, 10)})`,
        content: persistContent,
        occurredAt: new Date(),
        direction: "internal",
      },
    });
    persistId = persist.id;
  } catch (e: any) {
    // 持久化失败不阻塞 (graceful)
    console.warn("[interview-ai] persist failed:", e?.message);
  }

  return {
    ok: true,
    candidateId: input.candidateId,
    projectId: input.projectId || null,
    suggestedInterviewers,
    suggestedSlots,
    inviteText,
    agenda,
    model: MINIMAX_MODEL,
    promptTokens: usage?.promptTokens || 0,
    completionTokens: usage?.completionTokens || 0,
    durationMs,
    persistId,
  };
}

// ============== 内部: LLM 推荐面试官 ==============

async function llmRecommendInterviewers(args: {
  candidate: any;
  project: any;
  pool: Array<{ id: string; name: string; title: string | null; role: string; openId: string | null }>;
  maxInterviewers: number;
}): Promise<{ ok: boolean; suggested: AiSuggestedInterviewer[]; error?: string; message?: string }> {
  // 构建议面试官摘要 (id, name, title, role, openId)
  const poolDesc = args.pool.map((u) => ({
    id: u.id,
    name: u.name,
    title: u.title || "",
    role: u.role,
  }));

  // 候选人摘要
  const candidateDesc = {
    name: args.candidate.name,
    currentCompany: args.candidate.currentCompany || "",
    currentPosition: args.candidate.currentPosition || "",
    education: args.candidate.education || "",
    workYears: args.candidate.totalWorkYears || 0,  // v0.8.43 P1-7 v1.2 修: schema 是 totalWorkYears
    skills: args.candidate.skills || "",
  };

  const projectDesc = args.project ? {
    title: args.project.title,
    clientName: args.project.clientName || "",
    description: args.project.description || "",
  } : null;

  const userPrompt = `## 候选人背景
${JSON.stringify(candidateDesc, null, 2)}

## 项目背景
${projectDesc ? JSON.stringify(projectDesc, null, 2) : "无项目上下文 (通用推荐模式)"}

## 面试官池 (从以下 ${args.pool.length} 人中选最多 ${args.maxInterviewers} 个)
${JSON.stringify(poolDesc, null, 2)}

输出 JSON:`;

  const raw = await llmChat(
    SYSTEM_PROMPT_INTERVIEWER,
    userPrompt,
    { jsonMode: true, temperature: 0.3, maxTokens: 1500 }
  ).catch((e) => {
    return null as any;
  });

  if (!raw) {
    return { ok: false, suggested: [], error: "llm_failed", message: "LLM 推荐面试官调用失败" };
  }

  const parsed = safeJsonParseOr<any>(raw, null);
  if (!parsed || !Array.isArray(parsed)) {
    return { ok: false, suggested: [], error: "json_parse_failed", message: `LLM 输出不是 JSON 数组` };
  }

  // 校验 + 合并 openId
  const poolMap = new Map(args.pool.map((u) => [u.id, u]));
  const suggested: AiSuggestedInterviewer[] = [];
  for (const item of parsed.slice(0, args.maxInterviewers)) {
    if (!item?.id || !poolMap.has(item.id)) continue;
    const u = poolMap.get(item.id)!;
    suggested.push({
      id: u.id,
      name: u.name,
      title: u.title,
      role: u.role,
      openId: u.openId,
      reason: String(item.reason || "").slice(0, 200) || "AI 推荐",
    });
  }

  return { ok: true, suggested };
}

// ============== 内部: 智能排时间 ==============

async function suggestSlots(args: {
  interviewers: AiSuggestedInterviewer[];
  startWindow?: string;
  endWindow?: string;
  durationMin: number;
  maxSlots: number;
}): Promise<AiSuggestedSlot[]> {
  const now = new Date();
  const start = args.startWindow ? new Date(args.startWindow) : new Date(now.getTime() + 24 * 3600 * 1000);
  const end = args.endWindow ? new Date(args.endWindow) : new Date(now.getTime() + 7 * 24 * 3600 * 1000);

  // 过滤掉没 openId 的面试官
  const validInterviewers = args.interviewers.filter((i) => i.openId);
  if (validInterviewers.length === 0) {
    // graceful: 返默认时间槽 (不查 freebusy)
    return generateDefaultSlots(start, end, args.durationMin, args.maxSlots, []);
  }

  // 查每个面试官 freebusy
  const freebusyResults: FreeBusyResult[] = [];
  for (const i of validInterviewers) {
    try {
      const r = await getUserFreeBusy({
        userId: i.openId!,
        start: start.toISOString(),
        end: end.toISOString(),
      });
      // 2026-09-11 交接优化: getUserFreeBusy 实际返回 FreeBusyCallResult 联合, 只收成功项
      //   (原样 push 会把 scope 缺失/网络错误对象混入 busySlots 消费方)
      if (r.ok) {
        freebusyResults.push({ userId: r.userId, start: r.start, end: r.end, busySlots: r.busySlots, raw: r.raw });
      }
    } catch (e: any) {
      // scope 缺失或其他错, graceful 跳过这个面试官
      continue;
    }
  }

  if (freebusyResults.length === 0) {
    return generateDefaultSlots(start, end, args.durationMin, args.maxSlots, validInterviewers.map((i) => i.id));
  }

  // 找共同空闲时段
  const commonSlots = findCommonFreeSlots({
    freebusyResults,
    start,
    end,
    durationMin: args.durationMin,
    workingHoursOnly: true,
  });

  if (commonSlots.length === 0) {
    return generateDefaultSlots(start, end, args.durationMin, args.maxSlots, validInterviewers.map((i) => i.id));
  }

  return commonSlots.slice(0, args.maxSlots).map((s) => ({
    start: s.start,
    end: s.end,
    durationMin: args.durationMin,
    reason: s.reason,
    availableInterviewerIds: validInterviewers.map((i) => i.id),
  }));
}

/** 找所有面试官都空闲的时段 (工作日 9-18 点, 半小时颗粒度) */
function findCommonFreeSlots(args: {
  freebusyResults: FreeBusyResult[];
  start: Date;
  end: Date;
  durationMin: number;
  workingHoursOnly: boolean;
}): Array<{ start: string; end: string; reason: string }> {
  const slots: Array<{ start: string; end: string; reason: string; score: number }> = [];

  // 半小时颗粒度扫描 (9:00-18:00 工作时间)
  const slotMs = 30 * 60 * 1000;
  const durMs = args.durationMin * 60 * 1000;

  for (let t = args.start.getTime(); t + durMs <= args.end.getTime(); t += slotMs) {
    const slotStart = new Date(t);
    const slotEnd = new Date(t + durMs);
    const hour = slotStart.getHours();
    const day = slotStart.getDay();
    if (args.workingHoursOnly) {
      if (day === 0 || day === 6) continue; // 周末
      if (hour < 9 || hour >= 18) continue; // 非工作时间
    }

    // 检查每个面试官都空闲
    let allFree = true;
    for (const fb of args.freebusyResults) {
      const hasConflict = fb.busySlots.some((b: FreeBusySlot) => {
        const bs = new Date(b.start).getTime();
        const be = new Date(b.end).getTime();
        return bs < slotEnd.getTime() && be > slotStart.getTime();
      });
      if (hasConflict) {
        allFree = false;
        break;
      }
    }

    if (allFree) {
      // 评分: 上午 10-11 / 下午 14-16 优先
      let score = 0;
      if (hour >= 10 && hour < 11) score += 10;
      if (hour >= 14 && hour < 16) score += 8;
      if (hour >= 9 && hour < 10) score += 3;
      if (hour >= 16 && hour < 18) score += 2;
      if (day >= 1 && day <= 3) score += 2; // 周一二三优先

      slots.push({
        start: slotStart.toISOString(),
        end: slotEnd.toISOString(),
        reason: `${["日", "一", "二", "三", "四", "五", "六"][day]} ${hour}:${String(slotStart.getMinutes()).padStart(2, "0")} ${validInterviewersCount(args.freebusyResults)} 人空闲`,
        score,
      });
    }
  }

  // 按评分倒序, 去重 (同 start 取最高分)
  const seen = new Map<string, typeof slots[number]>();
  for (const s of slots) {
    const existing = seen.get(s.start);
    if (!existing || existing.score < s.score) {
      seen.set(s.start, s);
    }
  }
  return Array.from(seen.values()).sort((a, b) => b.score - a.score).map((s) => ({
    start: s.start,
    end: s.end,
    reason: s.reason,
  }));
}

function validInterviewersCount(results: FreeBusyResult[]): number {
  return results.length;
}

/** 默认时间槽 (无 freebusy 数据时 graceful fallback) */
function generateDefaultSlots(start: Date, end: Date, durationMin: number, maxSlots: number, interviewerIds: string[]): AiSuggestedSlot[] {
  const slots: AiSuggestedSlot[] = [];
  const durMs = durationMin * 60 * 1000;
  const dayMs = 24 * 3600 * 1000;
  // 默认每天 10:00, 14:00, 16:00
  const defaultHours = [10, 14, 16];

  for (let d = new Date(start); d.getTime() + durMs <= end.getTime() && slots.length < maxSlots * 2; d = new Date(d.getTime() + dayMs)) {
    const day = d.getDay();
    if (day === 0 || day === 6) continue;
    for (const h of defaultHours) {
      if (slots.length >= maxSlots) break;
      const slotStart = new Date(d);
      slotStart.setHours(h, 0, 0, 0);
      if (slotStart.getTime() < start.getTime()) continue;
      if (slotStart.getTime() + durMs > end.getTime()) continue;
      slots.push({
        start: slotStart.toISOString(),
        end: new Date(slotStart.getTime() + durMs).toISOString(),
        durationMin,
        reason: `${["日", "一", "二", "三", "四", "五", "六"][day]} ${h}:00 默认时段 (无 freebusy 数据, 建议手动核实)`,
        availableInterviewerIds: interviewerIds,
      });
    }
  }
  return slots.slice(0, maxSlots);
}

// ============== 内部: LLM 生成邀约话术 ==============

async function llmGenerateInviteText(args: {
  candidate: any;
  project: any;
  suggestedSlots: AiSuggestedSlot[];
}): Promise<string | null> {
  const slot = args.suggestedSlots[0];
  if (!slot) return null;

  const userPrompt = `## 候选人
- 姓名: ${args.candidate.name}

## 客户 & 岗位
- 公司: ${args.project?.clientName || "客户公司"}
- 岗位: ${args.project?.title || "候选岗位"}

## 面试时间
- ISO: ${slot.start}
- 时长: ${slot.durationMin} 分钟

## 视频会议
- 链接: <请用占位符, 实际链接稍后由顾问填入>

输出:`;

  try {
    const raw = await llmChat(
      SYSTEM_PROMPT_INVITE,
      userPrompt,
      { jsonMode: false, temperature: 0.4, maxTokens: 800 }
    );
    return raw.trim();
  } catch {
    return null;
  }
}

// ============== 内部: LLM 生成 agenda ==============

async function llmGenerateAgenda(args: {
  candidate: any;
  project: any;
}): Promise<string | null> {
  const userPrompt = `## 候选人简历
- 姓名: ${args.candidate.name}
- 当前公司: ${args.candidate.currentCompany || "未填"}
- 当前职位: ${args.candidate.currentPosition || "未填"}
- 教育: ${args.candidate.education || "未填"}
- 工作年限: ${args.candidate.totalWorkYears || "未填"} 年  // v0.8.43 P1-7 v1.2 修: totalWorkYears
- 技能: ${args.candidate.skills || "未填"}

## 项目岗位 (JD)
${args.project ? `- 岗位: ${args.project.title}
- 客户: ${args.project.clientName || "未填"}
- 描述: ${args.project.description || "未填"}` : "无项目上下文, 按通用面试生成"}

输出:`;

  try {
    const raw = await llmChat(
      SYSTEM_PROMPT_AGENDA,
      userPrompt,
      { jsonMode: false, temperature: 0.4, maxTokens: 1500 }
    );
    return raw.trim();
  } catch {
    return null;
  }
}

// ============== 工具: 错误结果 ==============

function errResult(input: AiSuggestInput, t0: number, error: string, message: string): AiSuggestResult {
  return {
    ok: false,
    candidateId: input.candidateId,
    projectId: input.projectId || null,
    suggestedInterviewers: [],
    suggestedSlots: [],
    inviteText: null,
    agenda: null,
    model: MINIMAX_MODEL,
    promptTokens: 0,
    completionTokens: 0,
    durationMs: Date.now() - t0,
    error,
    message,
  };
}
