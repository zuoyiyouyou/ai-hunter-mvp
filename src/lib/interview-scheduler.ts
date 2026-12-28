// AI Hunter · 工具 #7: 智能面试安排 (D1 P1, 2026-07-14)
// 规格: 7-ai-tools-spec/7-interview-scheduler.md (v1.0)
//
// 设计要点 (维护者敲定):
//   1) 自然语言输入 → LLM 解析为结构化面试
//   2) 飞书通知接收人: **只推顾问(候选人 owner) + 项目负责人(project owner) 2 方**
//      **不推候选人 + 面试官** (由顾问手动通知)
//   3) 飞书通知时机: 提前 24h + 2h 各一次
//
// 复用:
//   - llm.ts:  llmChat + safeJsonParse (不修改)
//   - feishu-notify.ts: sendNotifyCard (不修改)
//
// 数据存储 (DB):
//   按规格 v1 复用 **Communication 表** (type="interview"),
//   **不新增 InterviewSchedule model**, 不动 prisma/schema.prisma
//     - subject:     "面试 - {position} {interviewRound}"
//     - content:     LLM 解析的结构化 JSON (InterviewParsed JSON 字符串)
//     - type:        "interview"
//     - occurredAt:  scheduledAt (面试时间, ISO 8601)
//     - durationSec: durationMinutes * 60
//     - candidateId: 候选人 ID (从姓名匹配)
//     - audioUrl:    视频/会议链接 (借字段存 meetingUrl)
//     - transcript:  飞书通知历史 (JSON: { "24h": {sentAt, messageId}, "2h": {...}})

import { assertWorkspaceByIds } from "@/lib/workspace-guard";
import { prisma } from "./prisma.ts";
import { llmChat, safeJsonParse, getUsageSnapshot } from "./llm.ts";
import { sendNotifyCard, type FeishuNotifyResult } from "./feishu-notify.ts";
import {
  syncInterviewToCalendar,
  type SyncInterviewToCalendarResult,
} from "./interview-calendar-sync.ts";
import { resolveDefaultWorkspaceIdSync } from "@/lib/workspace-default";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";

// ============== Session user 类型 (D1 #7 v0.8.27 增量, 跟 recommend.ts / profile-scorer.ts / offer-advisor.ts 一致) ==============

/** 调用方身份 (route 层从 cookie 拿, 业务层做 workspace 隔离) */
export interface SessionUser {
  id: string;
  role: string;
  name?: string;
}

// ============== 类型定义 ==============

export type InterviewType = "phone" | "video" | "onsite";

export interface InterviewAttendee {
  name: string;
  /** 面试官 / 候选人 / 观察者 */
  role: "interviewer" | "candidate" | "observer";
  /** 公司 (面试官时常用, 如 "字节") */
  company?: string;
}

/** LLM 解析后的结构化面试 */
export interface InterviewParsed {
  /** 候选人姓名 (LLM 提取) */
  candidateName: string;
  /** 项目/岗位名 (LLM 提取) */
  projectName: string;
  /** 面试时间 ISO 8601 (带时区) */
  scheduledAt: string;
  /** 时长(分钟), 默认 60 */
  durationMinutes: number;
  /** 线上 / 线下 */
  location: "online" | "offline";
  /** 会议链接 (飞书 / 腾讯会议 / Zoom / 钉钉) */
  meetingUrl?: string;
  /** 参会人列表 */
  attendees: InterviewAttendee[];
  /** 面试形式 */
  interviewType: InterviewType;
  /** 面试轮次 (初试/复试/终试/HR面/...) */
  interviewRound?: string;
  /** 岗位名称 */
  position?: string;
  /** 备注 (LLM 提取) */
  notes?: string;
  /** 0-1, LLM 解析置信度 */
  confidence: number;
}

/** 入参 (路由调用 parseInterviewFromText) */
export interface ScheduleInterviewInput {
  /** 原始自然语言 */
  rawText: string;
  /** 当前时间(ISO),用于 LLM 推算 "下周三" "明天下午" 等相对时间, 默认 new Date().toISOString() */
  nowIso?: string;
  /** 上下文(用于匹配): 候选人详情页自动带入 */
  defaultCandidateId?: string;
  defaultProjectId?: string;
  /** workspaceId (跨表查询, 默认从 defaultCandidateId/candidate 反查) */
  workspaceId?: string;
}

/** 内部 (LLM 解析 + 系统匹配后) 完整结果 */
export interface ResolvedInterview {
  parsed: InterviewParsed;
  /** 匹配到的 candidate (可能 undefined, 等用户后续补) */
  candidate: { id: string; name: string; matchType: "exact" | "fuzzy" } | null;
  /** 匹配到的 project (可能 undefined) */
  project: { id: string; title: string; matchType: "exact" | "fuzzy" } | null;
  /** 需要人工确认的歧义 (如 多个候选人匹配 / 找不到项目) */
  warnings: string[];
}

/** 入参校验后输出 */
export interface ValidatedScheduleInput {
  rawText: string;
  nowIso: string;
  defaultCandidateId: string | null;
  defaultProjectId: string | null;
  workspaceId: string;
}

// ============== 错误类 ==============

export class InterviewSchedulerError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status: number = 400) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = "InterviewSchedulerError";
  }
}

// ============== 入参校验 ==============

export function validateInput(input: any): ValidatedScheduleInput {
  if (!input || typeof input !== "object") {
    throw new InterviewSchedulerError("invalid_input", "请求体必须为 JSON 对象");
  }
  // rawText 必须是字符串 (防止 number 强转通过)
  if (input.rawText !== undefined && input.rawText !== null && typeof input.rawText !== "string") {
    throw new InterviewSchedulerError("invalid_raw_text", `rawText 必须是字符串, 实际 ${typeof input.rawText}`, 400);
  }
  const rawText = String(input.rawText || "").trim();
  if (!rawText) {
    throw new InterviewSchedulerError("missing_raw_text", "rawText 必填, 自然语言面试描述", 400);
  }
  if (rawText.length > 2000) {
    throw new InterviewSchedulerError("raw_text_too_long", `rawText 不能超过 2000 字, 实际 ${rawText.length}`, 400);
  }
  // 现在时间: 用于 LLM 推算 "下周三" / "明天下午" 等相对时间
  let nowIso = String(input.nowIso || "").trim();
  if (!nowIso) {
    nowIso = new Date().toISOString();
  } else {
    // 简单校验 ISO
    if (Number.isNaN(Date.parse(nowIso))) {
      throw new InterviewSchedulerError("invalid_now_iso", `nowIso 无法解析: ${nowIso}`, 400);
    }
    nowIso = new Date(nowIso).toISOString();
  }
  const defaultCandidateId = input.defaultCandidateId
    ? String(input.defaultCandidateId).trim()
    : null;
  const defaultProjectId = input.defaultProjectId
    ? String(input.defaultProjectId).trim()
    : null;
  const workspaceId = String(input.workspaceId || "").trim() || resolveDefaultWorkspaceIdSync();
  return { rawText, nowIso, defaultCandidateId, defaultProjectId, workspaceId };
}

// ============== LLM Prompt ==============

const SYSTEM_PROMPT_INTERVIEW_PARSE = `你是一位资深猎头助理,擅长从自然语言面试安排中提取结构化信息。
场景: 猎头顾问协调候选人面试, 用户在粘贴面试安排。
请严格按 JSON Schema 输出,不要输出 JSON 之外的任何文字。
所有时间字段输出 ISO 8601 字符串(带时区, 默认 +08:00 北京时区),数字字段必须是 number,字符串字段为 null 表示不确定。`;

interface LlmInterviewJson {
  candidateName?: string;
  projectName?: string;
  scheduledAt?: string; // ISO 8601
  durationMinutes?: number;
  location?: "online" | "offline";
  meetingUrl?: string;
  attendees?: Array<{ name: string; role?: string; company?: string }>;
  interviewType?: "phone" | "video" | "onsite";
  interviewRound?: string;
  position?: string;
  notes?: string;
  confidence?: number;
}

const INTERVIEW_PARSE_PROMPT = (rawText: string, nowIso: string) => `
从以下面试安排的自然语言描述中提取结构化信息。

## 场景
猎头顾问协调候选人面试的内部安排: "和X面试" 中的 X **是候选人** (即客户公司组织面试的对象, 不是面试官)。

## 文本
"""
${rawText}
"""

## 参考当前时间(用于推算 "下周三"/"明天下午" 等相对时间)
${nowIso}

## 解析规则
- **候选人姓名 (candidateName)**: "和 X 面试" / "约 X 面试" / "X 来面试" / "给 X 安排面试" → X 是候选人
  - 典型角色: 求职方、应聘者、被推荐人
  - 命名: 2-3 字中文姓名 (如 "高晶" / "张总测试" / "王晓明")
  - 优先级: 先识别"主语/宾语中的求职者"角色
- **项目名 (projectName)**: 岗位/职位关键词 (如 "AI应用负责人" / "架构师" / "前端P6" / "UI设计师")
  - 从 "X 岗位"/"X 职位"/"X 方向"等提取
- **面试官 (attendees 中 role=interviewer)**:
  - 通常带 "总" / "经理" / "X总" / "X老师" 后缀
  - 例: "字节架构师张总" 张总如果是项目方, 是 interviewer; 如果文意是"候选人张总", 是 candidate
  - **歧义时优先级**: 文本中独立出现的 "X 客户 CTO" "X 公司 X 经理" "X 面试官" 等描述 → interviewer
- 时间解析:
  - "下周三下午 3 点" → 推算到下一个周三 15:00
  - "明天上午 10:30" → 当天+1 10:30
  - "7月20日周一14:00-15:00" → 2026-07-20T14:00:00+08:00
  - "今晚 7 点" → 当天 19:00
  - 时间缺省: 默认 14:00 (下午 2 点)
- 时长: "1小时" → 60, "30分钟" → 30, "1.5h" → 90, 默认 60
- 形式 (interviewType):
  - "视频面试" / "腾讯会议" / "飞书会议" / "Zoom" → "video"
  - "现场面试" / "onsite" / "到 XX 办公室" → "onsite"
  - "电话面试" / "phone" → "phone"
- 位置 (location):
  - 会议/腾讯/飞书/Zoom → "online"
  - 现场/办公室/onsite → "offline"
- 备注 (notes): 自由文本, 如 "会和客户CTO一起"
- confidence: 0-1, 信息越完整越高 (0.9+ 信息完整, 0.5-0.9 部分推断, <0.5 信息缺失)

## 输出 JSON Schema
{
  "candidateName": "候选人姓名 (string, 不可推断时填 null)",
  "projectName": "项目/岗位名 (string, 不可推断时填 null)",
  "scheduledAt": "ISO 8601 with +08:00 timezone, e.g. 2026-07-20T15:00:00+08:00",
  "durationMinutes": 60,
  "location": "online | offline",
  "meetingUrl": "会议链接 (string|null)",
  "attendees": [
    { "name": "面试官姓名", "role": "interviewer", "company": "公司名" }
  ],
  "interviewType": "phone | video | onsite",
  "interviewRound": "初试/复试/终试/HR面 (string|null)",
  "position": "岗位 (string|null)",
  "notes": "备注 (string|null)",
  "confidence": 0.85
}`;

// ============== LLM 解析 ==============

export async function callLlmParseInterview(
  rawText: string,
  nowIso: string
): Promise<{ data: LlmInterviewJson; raw: string }> {
  // M3 偶发返回空 content, 加最多 3 次重试 + 短暂 backoff
  const MAX_ATTEMPTS = 3;
  let lastRaw = "";
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const raw = await llmChat(
      SYSTEM_PROMPT_INTERVIEW_PARSE,
      INTERVIEW_PARSE_PROMPT(rawText, nowIso),
      { jsonMode: true, temperature: 0.2 }
    );
    lastRaw = raw;
    // 至少要非空且能被解析
    if (raw && raw.length > 0) {
      try {
        const data = safeJsonParse<LlmInterviewJson>(raw);
        return { data, raw };
      } catch (e) {
        // 解析失败, 重试
        if (attempt < MAX_ATTEMPTS) {
          console.warn(`[interview-scheduler] LLM JSON parse 失败, 重试 (${attempt}/${MAX_ATTEMPTS})`);
          await new Promise((r) => setTimeout(r, 1000 * attempt));
          continue;
        }
        // 全部失败抛错
        throw e;
      }
    }
    // raw 为空
    if (attempt < MAX_ATTEMPTS) {
      console.warn(`[interview-scheduler] LLM 返回空字符串, 重试 (${attempt}/${MAX_ATTEMPTS})`);
      await new Promise((r) => setTimeout(r, 1500 * attempt));
      continue;
    }
  }
  throw new Error(
    `safeJsonParse: 输入为空或非字符串 (M3 重试 ${MAX_ATTEMPTS} 次仍空, raw 长度=${lastRaw?.length ?? 0})`
  );
}

// ============== LLM 解析后标准化 ==============

function normalizeInterviewParsed(
  llm: LlmInterviewJson,
  nowIso: string
): InterviewParsed {
  const now = new Date(nowIso);
  let scheduledAt = String(llm.scheduledAt || "").trim();
  if (!scheduledAt) {
    // 默认: 当前时间 + 1 天 + 14:00
    const tomorrow = new Date(now);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    tomorrow.setUTCHours(14, 0, 0, 0); // UTC 14:00 ≈ 北京 22:00, 改用 06:00 = 北京 14:00
    tomorrow.setUTCHours(6, 0, 0, 0);
    scheduledAt = tomorrow.toISOString();
  } else {
    // 校验 ISO, 无效回退
    if (Number.isNaN(Date.parse(scheduledAt))) {
      const tomorrow = new Date(now);
      tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
      tomorrow.setUTCHours(6, 0, 0, 0);
      scheduledAt = tomorrow.toISOString();
    } else {
      scheduledAt = new Date(scheduledAt).toISOString();
    }
  }
  const durationMinutes = Math.max(
    15,
    Math.min(480, Number(llm.durationMinutes) || 60)
  );
  const location =
    llm.location === "offline" ? "offline" : "online";
  const interviewType: InterviewType =
    llm.interviewType === "phone" || llm.interviewType === "onsite"
      ? llm.interviewType
      : "video";
  const attendees: InterviewAttendee[] = Array.isArray(llm.attendees)
    ? llm.attendees
        .filter((a) => a && typeof a === "object" && a.name)
        .map((a) => ({
          name: String(a.name).trim(),
          role:
            a.role === "candidate" || a.role === "observer"
              ? a.role
              : "interviewer",
          company: a.company ? String(a.company).trim() : undefined,
        }))
    : [];
  const confidence =
    typeof llm.confidence === "number" && Number.isFinite(llm.confidence)
      ? Math.max(0, Math.min(1, llm.confidence))
      : 0.5;

  return {
    candidateName: String(llm.candidateName || "").trim(),
    projectName: String(llm.projectName || "").trim(),
    scheduledAt,
    durationMinutes,
    location,
    meetingUrl: llm.meetingUrl ? String(llm.meetingUrl).trim() : undefined,
    attendees,
    interviewType,
    interviewRound: llm.interviewRound ? String(llm.interviewRound).trim() : undefined,
    position: llm.position ? String(llm.position).trim() : undefined,
    notes: llm.notes ? String(llm.notes).trim() : undefined,
    confidence,
  };
}

// ============== 候选人/项目匹配 ==============

interface CandidateMatchResult {
  candidate: { id: string; name: string; matchType: "exact" | "fuzzy" } | null;
  warning: string | null;
}

async function matchCandidateByName(
  workspaceId: string,
  candidateName: string,
  fallbackId: string | null
): Promise<CandidateMatchResult> {
  // 1) fallback 优先 (UI 带入的 candidateId)
  if (fallbackId) {
    const c = await prisma.candidate.findFirst({
      where: { id: fallbackId, workspaceId },
    });
    if (c) {
      return {
        candidate: { id: c.id, name: c.name, matchType: "exact" },
        warning: null,
      };
    }
  }
  if (!candidateName) {
    return { candidate: null, warning: "未提供候选人姓名" };
  }
  // 2) 精确匹配
  const exact = await prisma.candidate.findMany({
    where: { workspaceId, name: candidateName },
    take: 5,
  });
  if (exact.length === 1) {
    return {
      candidate: { id: exact[0].id, name: exact[0].name, matchType: "exact" },
      warning: null,
    };
  }
  if (exact.length > 1) {
    return {
      candidate: { id: exact[0].id, name: exact[0].name, matchType: "fuzzy" },
      warning: `候选人 "${candidateName}" 在系统中有 ${exact.length} 个匹配, 已默认选第 1 个, 请确认是否正确`,
    };
  }
  // 3) 模糊 (LIKE)
  const fuzzy = await prisma.candidate.findMany({
    where: {
      workspaceId,
      name: { contains: candidateName },
    },
    take: 5,
  });
  if (fuzzy.length === 1) {
    return {
      candidate: { id: fuzzy[0].id, name: fuzzy[0].name, matchType: "fuzzy" },
      warning: null,
    };
  }
  if (fuzzy.length > 1) {
    return {
      candidate: { id: fuzzy[0].id, name: fuzzy[0].name, matchType: "fuzzy" },
      warning: `候选人 "${candidateName}" 模糊匹配到 ${fuzzy.length} 个, 已默认选第 1 个 (${fuzzy[0].name}), 请确认`,
    };
  }
  return { candidate: null, warning: `系统未找到候选人 "${candidateName}", 请先在系统创建` };
}

interface ProjectMatchResult {
  project: { id: string; title: string; matchType: "exact" | "fuzzy" } | null;
  warning: string | null;
}

async function matchProjectByName(
  workspaceId: string,
  projectName: string,
  fallbackId: string | null
): Promise<ProjectMatchResult> {
  if (fallbackId) {
    const p = await prisma.project.findFirst({
      where: { id: fallbackId, workspaceId },
    });
    if (p) {
      return {
        project: { id: p.id, title: p.title, matchType: "exact" },
        warning: null,
      };
    }
  }
  if (!projectName) {
    return { project: null, warning: "未提供项目/岗位名" };
  }
  // 精确
  const exact = await prisma.project.findMany({
    where: { workspaceId, title: projectName },
    take: 5,
  });
  if (exact.length === 1) {
    return {
      project: { id: exact[0].id, title: exact[0].title, matchType: "exact" },
      warning: null,
    };
  }
  if (exact.length > 1) {
    return {
      project: { id: exact[0].id, title: exact[0].title, matchType: "fuzzy" },
      warning: `项目 "${projectName}" 有 ${exact.length} 个匹配, 已默认选第 1 个`,
    };
  }
  // 模糊 (contains)
  const fuzzy = await prisma.project.findMany({
    where: { workspaceId, title: { contains: projectName } },
    take: 5,
  });
  if (fuzzy.length >= 1) {
    return {
      project: { id: fuzzy[0].id, title: fuzzy[0].title, matchType: "fuzzy" },
      warning:
        fuzzy.length > 1
          ? `项目 "${projectName}" 模糊匹配 ${fuzzy.length} 个, 已默认选 ${fuzzy[0].title}`
          : null,
    };
  }
  return { project: null, warning: `系统未找到项目 "${projectName}"` };
}

// ============== 核心入口: parseInterviewFromText ==============

/**
 * D1 #7 v0.8.27 增量: workspace 隔离 (跟 src/lib/recommend.ts / profile-scorer.ts / offer-advisor.ts checkWorkspaceForCaller 行为一致)
 *   - admin 例外 (可跨 workspace, 后台管理)
 *   - 其他角色: user.workspaceId 必须 == input.workspaceId
 *   - 没传 sessionUser 时跳过 (单测/inline 模式)
 *   - 后续 LLM 匹配 (matchCandidateByName / matchProjectByName) 用 input.workspaceId 查, 自动 scope 到该 workspace
 *   - (跟 offer-advisor 不同点: offer-advisor 的 candidateId/projectId 是 explicit 必填, interview-scheduler 的
 *      defaultCandidateId/defaultProjectId 是 optional hint, LLM 可能解析出不同 candidate; 但因为 LLM 内部 match
 *      都用 input.workspaceId 查, 所以检查 input.workspaceId 是否属于 sessionUser 就够了, 不需要查 candidate/project)
 *
 * @throws InterviewSchedulerError workspace_forbidden (403) | workspace_mismatch (403) | user_not_found (404)
 */
async function checkWorkspaceForCaller(
  sessionUser: SessionUser | undefined,
  inputWorkspaceId: string,
): Promise<void> {
  // 2026-11-26: 收敛到公共守卫 src/lib/workspace-guard.ts
  await assertWorkspaceByIds(
    sessionUser,
    [{ kind: "inputWorkspaceId", workspaceId: inputWorkspaceId }],
    (code, message, status) => new InterviewSchedulerError(code, message, status),
    (callerWsId, targets) =>
      `workspace 隔离: user=${callerWsId}, inputWorkspaceId=${targets[0].workspaceId}`,
  );
}

export async function parseInterviewFromText(
  input: ScheduleInterviewInput,
  sessionUser?: SessionUser,
): Promise<ResolvedInterview> {
  const validated = validateInput(input);
  const { rawText, nowIso, defaultCandidateId, defaultProjectId, workspaceId } = validated;

  // D1 #7 v0.8.27 增量: workspace 隔离 (DB 模式从 prisma 查, inline 模式跳过)
  await checkWorkspaceForCaller(sessionUser, workspaceId);

  // 1) LLM 解析
  const { data: llmData } = await callLlmParseInterview(rawText, nowIso);

  // 2) 标准化
  const parsed = normalizeInterviewParsed(llmData, nowIso);

  // 3) 候选人/项目匹配
  const [candMatch, projMatch] = await Promise.all([
    matchCandidateByName(workspaceId, parsed.candidateName, defaultCandidateId),
    matchProjectByName(workspaceId, parsed.projectName, defaultProjectId),
  ]);

  const warnings: string[] = [];
  if (candMatch.warning) warnings.push(candMatch.warning);
  if (projMatch.warning) warnings.push(projMatch.warning);
  if (parsed.confidence < 0.5) {
    warnings.push(`LLM 解析置信度 ${parsed.confidence} 较低, 请人工确认面试信息`);
  }

  return {
    parsed,
    candidate: candMatch.candidate,
    project: projMatch.project,
    warnings,
  };
}

// ============== 持久化: persistInterview ==============

export interface PersistInterviewInput {
  candidateId: string;
  projectId?: string;
  parsed: InterviewParsed;
  /** 通知配置 (记录到 transcript 字段, 默认 24h + 2h) */
  reminderConfig?: {
    advanceHours: number[]; // 默认 [24, 2]
    notifyRoles: Array<"advisor" | "project_owner">; // 默认 ["advisor", "project_owner"]
  };
}

export interface PersistInterviewResult {
  id: string;            // Communication.id
  subject: string;
  scheduledAt: string;
  candidateId: string;
  projectId: string | null;
  createdAt: string;
}

export async function persistInterview(
  input: PersistInterviewInput
): Promise<PersistInterviewResult> {
  const { candidateId, projectId, parsed, reminderConfig } = input;
  const advanceHours = reminderConfig?.advanceHours || [24, 2];
  const notifyRoles = reminderConfig?.notifyRoles || ["advisor", "project_owner"];
  const subject = `面试 - ${parsed.position || parsed.projectName || "未命名岗位"}${parsed.interviewRound ? " " + parsed.interviewRound : ""}`;
  // transcript 存通知状态 (借 Communication.transcript 字段)
  const feishuRemindersInit: Record<string, { sentAt: string | null; messageId: string | null; status: "pending" | "sent" | "failed" }> = {};
  for (const h of advanceHours) {
    feishuRemindersInit[`${h}h`] = { sentAt: null, messageId: null, status: "pending" };
  }
  const transcript = JSON.stringify({
    interviewType: parsed.interviewType,
    location: parsed.location,
    meetingUrl: parsed.meetingUrl || null,
    attendees: parsed.attendees,
    notes: parsed.notes || null,
    position: parsed.position || null,
    interviewRound: parsed.interviewRound || null,
    confidence: parsed.confidence,
    projectName: parsed.projectName,
    feishuReminders: {
      config: { advanceHours, notifyRoles },
      history: feishuRemindersInit,
    },
  });
  const created = await prisma.communication.create({
    data: {
      candidateId,
      type: "interview",
      subject,
      content: JSON.stringify(parsed),
      occurredAt: new Date(parsed.scheduledAt),
      durationSec: parsed.durationMinutes * 60,
      audioUrl: parsed.meetingUrl || null, // 借字段存会议链接
      transcript,
    },
  });
  return {
    id: created.id,
    subject,
    scheduledAt: created.occurredAt.toISOString(),
    candidateId,
    projectId: projectId || null,
    createdAt: created.createdAt.toISOString(),
  };
}

// ============== 飞书通知卡片构造 ==============

export interface InterviewForCard {
  /** Communication.id (interview) */
  id: string;
  subject: string;
  candidateId: string;
  candidateName: string;
  candidatePhone?: string | null;
  candidateEmail?: string | null;
  projectId: string | null;
  projectTitle: string;
  advisorName: string;       // 顾问名 (候选人 owner)
  advisorFeishuId: string;
  projectOwnerName: string;  // 项目负责人名
  projectOwnerFeishuId: string;
  scheduledAt: string;       // ISO
  durationMinutes: number;
  interviewType: InterviewType;
  interviewRound?: string;
  position?: string;
  location: "online" | "offline";
  meetingUrl?: string;
  attendees: InterviewAttendee[];
  notes?: string;
}

export function formatInterviewTime(iso: string): string {
  const d = new Date(iso);
  // 格式: 7月20日 (周一) 14:00 - 15:00
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const weekday = ["日", "一", "二", "三", "四", "五", "六"][d.getDay()];
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${month}月${day}日 (周${weekday}) ${hh}:${mm}`;
}

function formatDuration(startIso: string, durationMinutes: number): string {
  const start = new Date(startIso);
  const end = new Date(start.getTime() + durationMinutes * 60 * 1000);
  const eh = String(end.getHours()).padStart(2, "0");
  const em = String(end.getMinutes()).padStart(2, "0");
  return `${formatInterviewTime(startIso)} - ${eh}:${em}`;
}

const TYPE_LABEL: Record<InterviewType, string> = {
  phone: "电话面试",
  video: "视频面试",
  onsite: "现场面试",
};

/**
 * 顾问侧卡片 (提醒顾问协调 + 转告候选人)
 */
export function buildAdvisorReminderCard(
  i: InterviewForCard,
  remindType: "24h_reminder" | "2h_reminder"
): Record<string, unknown> {
  const interviewers = i.attendees
    .filter((a) => a.role === "interviewer")
    .map((a) => `${a.name}${a.company ? ` (${a.company})` : ""}`)
    .join("、") || "未指定";
  const timeStr = formatDuration(i.scheduledAt, i.durationMinutes);
  const remindLabel = remindType === "24h_reminder" ? "24 小时后" : "2 小时后";

  return {
    config: { wide_screen_mode: true },
    header: {
      template: "blue",
      title: {
        tag: "plain_text",
        content: `📅 面试提醒 · ${remindLabel} · ${i.candidateName}`,
      },
    },
    elements: [
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `**${i.candidateName}** - ${i.position || i.projectTitle}${i.interviewRound ? " " + i.interviewRound : ""}\n\n⏰ **${timeStr}**\n📍 ${TYPE_LABEL[i.interviewType]}${i.location === "offline" ? " (线下)" : ""}`,
        },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `**项目** · ${i.projectTitle}\n**面试官** · ${interviewers}${i.meetingUrl ? `\n**会议链接** · ${i.meetingUrl}` : ""}${i.notes ? `\n**备注** · ${i.notes}` : ""}`,
        },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `**⏰ 你需要做的**\n1. 手动通知 ${i.candidateName} 参加面试 (建议 24h 前)\n2. ${i.meetingUrl ? "已发会议链接" : "发送视频会议链接"}\n3. 通知 ${interviewers} 准备面试\n\n${i.candidateName} 联系方式: ${i.candidatePhone || "-"}${i.candidateEmail ? " / " + i.candidateEmail : ""}`,
        },
      },
      { tag: "hr" },
      {
        tag: "note",
        elements: [
          { tag: "plain_text", content: "AI Hunter · 智能面试安排 · v1.0" },
        ],
      },
    ],
  };
}

/**
 * 项目负责人侧卡片 (通知)
 */
export function buildProjectOwnerReminderCard(
  i: InterviewForCard,
  remindType: "24h_reminder" | "2h_reminder"
): Record<string, unknown> {
  const timeStr = formatDuration(i.scheduledAt, i.durationMinutes);
  const remindLabel = remindType === "24h_reminder" ? "24 小时后" : "2 小时后";
  return {
    config: { wide_screen_mode: true },
    header: {
      template: "green",
      title: {
        tag: "plain_text",
        content: `📅 新面试安排 · ${remindLabel} · ${i.candidateName}`,
      },
    },
    elements: [
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `**${i.candidateName}** - ${i.interviewRound || "面试"}${i.position ? " (" + i.position + ")" : ""}\n\n⏰ **${timeStr}**\n📍 ${TYPE_LABEL[i.interviewType]}\n👔 顾问 · ${i.advisorName}`,
        },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `**项目** · ${i.projectTitle}${i.notes ? `\n**备注** · ${i.notes}` : ""}`,
        },
      },
      { tag: "hr" },
      {
        tag: "note",
        elements: [
          { tag: "plain_text", content: "AI Hunter · 智能面试安排 · v1.0" },
        ],
      },
    ],
  };
}

// ============== 加载面试完整信息(用于飞书通知) ==============

export async function loadInterviewForCard(
  interviewId: string
): Promise<InterviewForCard | null> {
  const interview = await prisma.communication.findUnique({
    where: { id: interviewId },
    include: {
      candidate: {
        include: {
          owner: { select: { id: true, name: true, feishuUserId: true } },
        },
      },
    },
  });
  if (!interview || interview.type !== "interview") return null;

  // 从 content 反解 LLM 解析的 JSON
  let parsed: InterviewParsed;
  try {
    parsed = JSON.parse(interview.content || "{}");
  } catch {
    return null;
  }

  // 从 candidate.owner (顾问) → 通过 ProjectCandidate 找 project + owner
  let projectId: string | null = null;
  let projectTitle = parsed.projectName || "未指定项目";
  let projectOwnerName = interview.candidate.owner?.name || "未指定";
  let projectOwnerFeishuId = interview.candidate.owner?.feishuUserId || "";

  if (interview.candidate) {
    // 找该 candidate 关联的 project (按 ProjectCandidate.stage="interview" 优先)
    const pc = await prisma.projectCandidate.findFirst({
      where: { candidateId: interview.candidateId },
      orderBy: { updatedAt: "desc" },
      include: {
        project: {
          include: {
            owner: { select: { id: true, name: true, feishuUserId: true } },
          },
        },
      },
    });
    if (pc?.project) {
      projectId = pc.project.id;
      projectTitle = pc.project.title;
      if (pc.project.owner) {
        projectOwnerName = pc.project.owner.name;
        projectOwnerFeishuId = pc.project.owner.feishuUserId || "";
      }
    }
  }

  const advisor = interview.candidate.owner;

  return {
    id: interview.id,
    subject: interview.subject || "面试",
    candidateId: interview.candidateId,
    candidateName: interview.candidate?.name || parsed.candidateName || "未指定",
    candidatePhone: interview.candidate?.phone,
    candidateEmail: interview.candidate?.email,
    projectId,
    projectTitle,
    advisorName: advisor?.name || "未指定",
    advisorFeishuId: advisor?.feishuUserId || "",
    projectOwnerName,
    projectOwnerFeishuId,
    scheduledAt: interview.occurredAt.toISOString(),
    durationMinutes: Math.round((interview.durationSec || 3600) / 60),
    interviewType: parsed.interviewType || "video",
    interviewRound: parsed.interviewRound,
    position: parsed.position,
    location: parsed.location || "online",
    meetingUrl: parsed.meetingUrl || interview.audioUrl || undefined,
    attendees: parsed.attendees || [],
    notes: parsed.notes,
  };
}

// ============== 飞书通知 (单次) ==============

export interface SendReminderResult {
  interviewId: string;
  remindType: "24h_reminder" | "2h_reminder";
  advisorSent: FeishuNotifyResult;
  projectOwnerSent: FeishuNotifyResult;
  persistedAt: string;
  /** 飞书日历同步结果(可选,缺 scope 时被跳过) */
  calendarSync?: SyncInterviewToCalendarResult;
}

// ============== 飞书通知 (T2.2: 立即通知 - batch 模式) ==============

/**
 * Batch 模式: 面试刚落库, 立刻给顾问 + 项目负责人各推一张"面试已安排"卡片
 * 与 sendInterviewReminder(24h/2h) 的差别:
 *   - 文案: "面试已安排 · 立即" vs "面试提醒 · 24h/2h 后"
 *   - 不会与定时器重复推 (instant 一次, 24h/2h 各一次 = 3 张)
 *
 * 飞书日历同步不自动触发 (由调用方在 batch 末尾调 syncInterviewToCalendar, 复用 D1 #9 通道)
 */
export function buildInstantInterviewCard(
  i: InterviewForCard
): Record<string, unknown> {
  const interviewers = i.attendees
    .filter((a) => a.role === "interviewer")
    .map((a) => `${a.name}${a.company ? ` (${a.company})` : ""}`)
    .join("、") || "未指定";
  const timeStr = formatDuration(i.scheduledAt, i.durationMinutes);
  return {
    config: { wide_screen_mode: true },
    header: {
      template: "orange",
      title: { tag: "plain_text", content: `📅 面试已安排 · ${i.candidateName}` },
    },
    elements: [
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content:
            `**${i.candidateName}** - ${i.position || i.projectTitle}${i.interviewRound ? " " + i.interviewRound : ""}\n\n` +
            `⏰ **${timeStr}**\n` +
            `📍 ${TYPE_LABEL[i.interviewType]}${i.location === "offline" ? " (线下)" : ""}`,
        },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content:
            `**项目** · ${i.projectTitle}\n` +
            `**面试官** · ${interviewers}\n` +
            (i.meetingUrl ? `**会议链接** · ${i.meetingUrl}\n` : "") +
            (i.notes ? `**备注** · ${i.notes}\n` : "") +
            `**顾问** · ${i.advisorName}`,
        },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content:
            `**⏰ 你需要做的**\n` +
            `1. 通知 ${i.candidateName} 参加面试 (建议 24h 前)\n` +
            `2. ${i.meetingUrl ? "已发会议链接" : "发送视频会议链接"}\n` +
            `3. 通知 ${interviewers} 准备面试\n\n` +
            `${i.candidateName} 联系方式: ${i.candidatePhone || "-"}${i.candidateEmail ? " / " + i.candidateEmail : ""}`,
        },
      },
      { tag: "hr" },
      { tag: "note", elements: [{ tag: "plain_text", content: "AI Hunter · 智能面试安排 (T2.2 batch 即时通知) · v2.0" }] },
    ],
  };
}

export interface SendInstantNotificationResult {
  interviewId: string;
  advisorSent: FeishuNotifyResult;
  projectOwnerSent: FeishuNotifyResult;
  persistedAt: string;
}

/**
 * 立即推飞书卡片 (顾问 + 项目负责人)
 * 用于 batch 模式 — 面试刚落库后立刻推送, 不等 24h/2h 定时器
 * 不会写 transcript.feishuReminders (那字段归 24h/2h 提醒用)
 */
export async function sendInterviewInstantNotification(
  interviewId: string
): Promise<SendInstantNotificationResult | null> {
  const interview = await loadInterviewForCard(interviewId);
  if (!interview) return null;
  const card = buildInstantInterviewCard(interview);
  // v0.8.12 D1 #9 v1.1: 飞书日历同步 (并行, 缺 scope 不阻塞主流程)
  const calendarSyncPromise = syncInterviewToCalendar(interviewId).catch((e) => {
    console.warn(`[interview-scheduler] syncInterviewToCalendar 异常:`, e);
    return { ok: false, interviewId, status: "failed" as const, error: "exception", errorMessage: String(e) };
  });
  const advisorResult: FeishuNotifyResult = interview.advisorFeishuId
    ? await sendNotifyCard(card, interview.advisorFeishuId)
    : { ok: false, error: "advisor feishuUserId missing" };
  const projectOwnerResult: FeishuNotifyResult = interview.projectOwnerFeishuId
    ? await sendNotifyCard(card, interview.projectOwnerFeishuId)
    : { ok: false, error: "project owner feishuUserId missing" };
  // 等日历同步完成 (不阻塞, 失败只 warn)
  const calendarSync = await calendarSyncPromise;
  if (calendarSync && !calendarSync.ok && calendarSync.status === "failed") {
    console.warn(`[interview-scheduler] instant calendar sync failed:`, calendarSync.errorMessage || calendarSync.error);
  }
  return {
    interviewId,
    advisorSent: advisorResult,
    projectOwnerSent: projectOwnerResult,
    persistedAt: new Date().toISOString(),
  };
}

export async function sendInterviewReminder(
  interviewId: string,
  remindType: "24h_reminder" | "2h_reminder"
): Promise<SendReminderResult | null> {
  const interview = await loadInterviewForCard(interviewId);
  if (!interview) return null;

  // 1) 顾问侧
  let advisorResult: FeishuNotifyResult = { ok: false, error: "advisor feishuUserId missing" };
  if (interview.advisorFeishuId) {
    const card = buildAdvisorReminderCard(interview, remindType);
    advisorResult = await sendNotifyCard(card, interview.advisorFeishuId);
  }

  // 2) 项目负责人侧
  let projectOwnerResult: FeishuNotifyResult = { ok: false, error: "project owner feishuUserId missing" };
  if (interview.projectOwnerFeishuId) {
    const card = buildProjectOwnerReminderCard(interview, remindType);
    projectOwnerResult = await sendNotifyCard(card, interview.projectOwnerFeishuId);
  }

  // 3) 写回 transcript (feishuReminders.history)
  const interviewRecord = await prisma.communication.findUnique({
    where: { id: interviewId },
  });
  if (interviewRecord?.transcript) {
    try {
      const t = JSON.parse(interviewRecord.transcript);
      const hourKey = remindType === "24h_reminder" ? "24h" : "2h";
      if (!t.feishuReminders) t.feishuReminders = { config: {}, history: {} };
      if (!t.feishuReminders.history) t.feishuReminders.history = {};
      t.feishuReminders.history[hourKey] = {
        sentAt: new Date().toISOString(),
        messageId:
          (advisorResult.messageId || projectOwnerResult.messageId) || null,
        status:
          advisorResult.ok || projectOwnerResult.ok ? "sent" : "failed",
      };
      await prisma.communication.update({
        where: { id: interviewId },
        data: { transcript: JSON.stringify(t) },
      });
    } catch (e) {
      console.warn("[interview-scheduler] 写回 transcript 失败:", e);
    }
  }

  // 4) 写 Notification 表日志 (通知历史)
  const persistAt = new Date().toISOString();
  try {
    await prisma.feishuNotification.create({
      data: {
        workspaceId: await resolveDefaultWorkspaceId(),
        userId: null,
        type: `interview_${remindType}`,
        payload: JSON.stringify({
          interviewId,
          advisor: { sent: advisorResult.ok, messageId: advisorResult.messageId, error: advisorResult.error },
          projectOwner: { sent: projectOwnerResult.ok, messageId: projectOwnerResult.messageId, error: projectOwnerResult.error },
        }),
        status:
          advisorResult.ok || projectOwnerResult.ok ? "sent" : "failed",
        feishuMsgId: advisorResult.messageId || projectOwnerResult.messageId || null,
        errorMsg:
          advisorResult.error || projectOwnerResult.error || null,
        sentAt: new Date(),
      },
    });
  } catch (e) {
    console.warn("[interview-scheduler] 写 Notification 失败:", e);
  }

  // 5) 飞书日历同步 (D1 #9 增强通道, **非阻塞** — 缺 scope 不影响主流程)
  //    在卡片已发之后追加,不修改已发卡片(避免 re-send)
  //    失败/scope 缺失 → 仅写 Notification 日志 + 控制台 warn
  let calendarSync: SyncInterviewToCalendarResult | undefined;
  try {
    calendarSync = await syncInterviewToCalendar(interviewId);
    // scope 缺失: 写一条 Notification 日志,管理员可后续追
    if (calendarSync && calendarSync.status !== "synced") {
      try {
        await prisma.feishuNotification.create({
          data: {
            workspaceId: await resolveDefaultWorkspaceId(),
            userId: null,
            type: `interview_calendar_sync_${remindType}`,
            payload: JSON.stringify({
              interviewId,
              status: calendarSync.status,
              error: calendarSync.error,
              errorMessage: calendarSync.errorMessage,
              eventId: calendarSync.eventId || null,
              alreadySynced: calendarSync.alreadySynced || false,
            }),
            // 进入这个分支时,calendarSync.status 已被 narrow 到 "failed" | "skipped"
            status: "failed",
            feishuMsgId: null,
            errorMsg: calendarSync.errorMessage || calendarSync.error || null,
            sentAt: new Date(),
          },
        });
      } catch (e) {
        console.warn("[interview-scheduler] 写 calendarSync Notification 失败:", e);
      }
    }
  } catch (e) {
    // 双保险: 万一 syncInterviewToCalendar 抛(理论上不会),也不阻塞主流程
    console.warn(`[interview-scheduler] syncInterviewToCalendar 异常:`, e);
    calendarSync = {
      ok: false,
      interviewId,
      status: "failed",
      error: "exception",
      errorMessage: e instanceof Error ? e.message : String(e),
    };
  }

  return {
    interviewId,
    remindType,
    advisorSent: advisorResult,
    projectOwnerSent: projectOwnerResult,
    persistedAt: persistAt,
    calendarSync,
  };
}

// ============== LLM 用量暴露 ==============

export function getLlmUsageSnapshot() {
  return getUsageSnapshot();
}
