// AI Hunter · 工具 #7 API
// POST /api/interview/schedule
// Body: { rawText, nowIso?, defaultCandidateId?, defaultProjectId?, workspaceId?, persist? }
//      T2.2 batch 模式: { rawText, candidateIds: string[], defaultProjectId?, workspaceId?, persist?, notify? }
// Response (单候选人): { ok: true, parsed, candidate, project, warnings, persisted? } | { error, message }
// Response (batch):     { ok: true, batch: true, count, results: [...] } | { error, message }
//
// 流程:
//   1) 校验入参
//   2) **T2.2 batch 模式**: 若 candidateIds 数组非空, 串行处理每个候选人, 立刻推飞书
//   3) 单候选人模式: 调 parseInterviewFromText (LLM 解析 + 候选人/项目匹配)
//   4) 如 persist=true 且 candidate 匹配, 落库 (Communication 表 type="interview")
//   5) 返回 JSON
//
// v0 决策: 不做面试官/候选人通知 (顾问手动通知), 顾问/项目负责人通知由 /api/interview/notify 触发
// T2.2 升级: batch 模式自动立刻推飞书 (不阻塞 24h/2h 定时器)

import { NextRequest, NextResponse } from "next/server";
import {
  parseInterviewFromText,
  persistInterview,
  validateInput as validateSchedulerInput,
  InterviewSchedulerError,
  getLlmUsageSnapshot,
  sendInterviewInstantNotification,
  type ScheduleInterviewInput,
  type ValidatedScheduleInput,
  type SessionUser,
} from "@/lib/interview-scheduler";
import { getSession } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { normalizeReviewStatus } from "@/lib/review-shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120; // T2.2 batch 多候选人, 给足时间 (默认 1 个候选人 60s, 3 个 = 180s)

// 简单 rate-limit (与 jd/parse 一致)
const RATE_LIMIT_WINDOW = 60_000;
const RATE_LIMIT_MAX = 30;
const buckets = new Map<string, number[]>();

function checkRate(ip: string): boolean {
  const now = Date.now();
  const arr = buckets.get(ip) || [];
  const fresh = arr.filter((t) => now - t < RATE_LIMIT_WINDOW);
  if (fresh.length >= RATE_LIMIT_MAX) {
    buckets.set(ip, fresh);
    return false;
  }
  fresh.push(now);
  buckets.set(ip, fresh);
  return true;
}

function getClientIp(req: NextRequest): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "unknown"
  );
}

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);
  if (!checkRate(ip)) {
    return NextResponse.json(
      { error: "rate_limited", message: "请求过于频繁,请稍后再试" },
      { status: 429, headers: { "Retry-After": "60" } }
    );
  }

  // 1. 解析 JSON
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "invalid_json", message: "请求体格式错误 (需要 application/json)" },
      { status: 400 }
    );
  }

  // ====== T2.2: 提前检测 batch 模式 (在 validateInput 之前) ======
  // batch 模式: { rawText, candidateIds: ["c-1", "c-2", ...], defaultProjectId?, ... }
  // rawText 共享 (同一场面试安排), candidateIds 数组是要通知的多个候选人
  // 检测到 candidateIds 字段 (即使空数组) → 走 batch 分支 (空数组返 400)
  if (Array.isArray(body?.candidateIds)) {
    return await handleBatchSchedule(req, body);
  }

  // 2. 入参校验 (单候选人模式)
  //    D1 #7 v0.8.27 修: 用 duck typing 抓 InterviewSchedulerError (跨模块边界 instanceof 不稳)
  let validated: ValidatedScheduleInput;
  try {
    validated = validateSchedulerInput(body);
  } catch (e: any) {
    if (e?.name === "InterviewSchedulerError" && e?.code && e?.status) {
      return NextResponse.json(
        { error: e.code, message: e.message },
        { status: e.status }
      );
    }
    throw e;
  }

  // 2.5 鉴权 (D1 #7 v0.8.27 增量, 走 cookie session → SessionUser)
  //   - middleware 已强制未登录 401 (无 cookie 早被拦)
  //   - 这里拿真实 user, 业务层走 workspace 隔离
  //   - getSession 永远返 User (fallback u-1), 不会 throw, 但保险起见还是 try/catch
  const session = getSession(req);
  if (!session) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });
  const sessionUser: SessionUser = {
    id: session.id,
    role: session.role,
    name: session.name,
  };

  const persist = body?.persist !== false; // 默认 true
  const reminderConfig = body?.reminderConfig; // { advanceHours, notifyRoles }
  const schedulerInput: ScheduleInterviewInput = {
    rawText: validated.rawText,
    nowIso: validated.nowIso,
    defaultCandidateId: validated.defaultCandidateId || undefined,
    defaultProjectId: validated.defaultProjectId || undefined,
    workspaceId: validated.workspaceId,
  };

  // 3. LLM 解析 + 匹配
  //    D1 #7 v0.8.27 增量: 传 sessionUser 触发 workspace 隔离
  let resolved;
  try {
    resolved = await parseInterviewFromText(schedulerInput, sessionUser);
  } catch (e: any) {
    console.error("[interview/schedule] 解析失败:", e);
    const msg = e?.message || "未知错误";
    // D1 #7 v0.8.27 修: 用 duck typing 抓 InterviewSchedulerError (workspace_mismatch 等业务错)
    if (e?.name === "InterviewSchedulerError" && e?.code && e?.status) {
      return NextResponse.json(
        { error: e.code, message: e.message },
        { status: e.status }
      );
    }
    if (/所有 key 都失败|insufficient|quota|exceeded/i.test(msg)) {
      return NextResponse.json(
        { error: "llm_unavailable", message: "AI 服务暂不可用,请稍后再试或联系管理员" },
        { status: 503 }
      );
    }
    if (e instanceof SyntaxError || /JSON|safeJsonParse|所有 fallback/i.test(msg)) {
      return NextResponse.json(
        { error: "llm_invalid_response", message: "AI 输出无法解析,请重试" },
        { status: 502 }
      );
    }
    return NextResponse.json(
      { error: "internal_error", message: msg },
      { status: 500 }
    );
  }

  // 4. 可选: 落库
  let persisted: any = null;
  if (persist) {
    if (!resolved.candidate) {
      return NextResponse.json({
        ok: true,
        parsed: resolved.parsed,
        candidate: null,
        project: resolved.project,
        warnings: [...resolved.warnings, "未匹配到候选人, 跳过落库 (请先创建候选人)"],
        persisted: null,
        _usage: getLlmUsageSnapshot(),
      });
    }
    // 2026-12-15: 项目职位未通过审核时禁止约面试落库 (解析结果 projectId 优先, 其次 defaultProjectId)
    const gateProjectId = resolved.project?.id || validated.defaultProjectId || null;
    if (gateProjectId) {
      const gateProject = await prisma.project
        .findUnique({
          where: { id: gateProjectId },
          select: { id: true, title: true, reviewStatus: true },
        })
        .catch(() => null);
      if (gateProject && normalizeReviewStatus(gateProject.reviewStatus) !== "approved") {
        return NextResponse.json(
          {
            ok: false,
            error: "project_not_approved",
            message: `项目「${gateProject.title}」尚未通过审核，审核通过后才能继续操作`,
          },
          { status: 409 }
        );
      }
    }
    try {
      persisted = await persistInterview({
        candidateId: resolved.candidate.id,
        projectId: resolved.project?.id,
        parsed: resolved.parsed,
        reminderConfig: reminderConfig
          ? {
              advanceHours: Array.isArray(reminderConfig.advanceHours)
                ? reminderConfig.advanceHours
                : [24, 2],
              notifyRoles: Array.isArray(reminderConfig.notifyRoles)
                ? reminderConfig.notifyRoles
                : ["advisor", "project_owner"],
            }
          : undefined,
      });
    } catch (e: any) {
      console.error("[interview/schedule] 落库失败:", e);
      return NextResponse.json(
        { error: "db_error", message: `落库失败: ${e?.message?.slice(0, 200)}` },
        { status: 500 }
      );
    }
  }

  return NextResponse.json({
    ok: true,
    batch: false,
    parsed: resolved.parsed,
    candidate: resolved.candidate,
    project: resolved.project,
    warnings: resolved.warnings,
    persisted,
    _usage: getLlmUsageSnapshot(),
  });
}

// ============== T2.2: Batch 模式 (多候选人同时发面试日历) ==============
// 流程:
//   1) 复用 validateSchedulerInput 校验 rawText/nowIso/workspaceId (candidateId 留空, 用 candidateIds 代替)
//   2) 对每个 candidateId 串行处理 (避免 LLM 并发过载):
//      a) parseInterviewFromText (LLM 解析时间, 各候选人独立)
//      b) persistInterview (落库 Communication)
//      c) 若 notify=true (默认), 调 sendInterviewInstantNotification 立即推飞书
//   3) 返回 { batch: true, count, results: [{candidateId, success, interviewId?, error?, instant?}] }
//
// 注意: LLM 解析是共享 rawText, 实际会让 M3 解析 N 次 — 这是浪费
// 优化方案 (后续): 解析一次后, 对每个 candidateId 复用 parsed + 调 persist + 推飞书
// T2.2 v1: 简单实现 — 每次重新解析, 16-30 人猎头公司 batch 3-5 个候选人, LLM 成本可接受
async function handleBatchSchedule(req: NextRequest, body: any) {
  const candidateIds: string[] = body.candidateIds
    .map((id: any) => String(id || "").trim())
    .filter((id: string) => id.length > 0);

  if (candidateIds.length === 0) {
    return NextResponse.json(
      { error: "invalid_candidate_ids", message: "candidateIds 数组不能为空 (至少 1 个)" },
      { status: 400 }
    );
  }
  if (candidateIds.length > 20) {
    return NextResponse.json(
      { error: "too_many_candidate_ids", message: `candidateIds 最多 20 个/批 (实际 ${candidateIds.length})` },
      { status: 400 }
    );
  }

  // 用第 1 个 candidateId 作为 rawText 校验的占位, 后面的循环才用真 candidateIds
  const probeBody = { ...body, defaultCandidateId: candidateIds[0] };
  let validated: ValidatedScheduleInput;
  try {
    validated = validateSchedulerInput(probeBody);
  } catch (e: any) {
    // D1 #7 v0.8.27 修: duck typing
    if (e?.name === "InterviewSchedulerError" && e?.code && e?.status) {
      return NextResponse.json(
        { error: e.code, message: e.message },
        { status: e.status }
      );
    }
    throw e;
  }

  // D1 #7 v0.8.27 增量: batch 模式也要鉴权 + workspace 隔离
  const session = getSession(req);
  if (!session) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });
  const sessionUser: SessionUser = {
    id: session.id,
    role: session.role,
    name: session.name,
  };

  const persist = body?.persist !== false;
  const notify = body?.notify !== false; // T2.2 默认 true — 立即推飞书
  const reminderConfig = body?.reminderConfig;

  const results: Array<{
    candidateId: string;
    success: boolean;
    interviewId?: string;
    parsed?: any;
    candidate?: { id: string; name: string; matchType: string } | null;
    project?: { id: string; title: string; matchType: string } | null;
    warnings?: string[];
    error?: string;
    instant?: {
      advisorSent: { ok: boolean; error?: string; messageId?: string };
      projectOwnerSent: { ok: boolean; error?: string; messageId?: string };
    } | null;
  }> = [];

  for (const cid of candidateIds) {
    const schedulerInput: ScheduleInterviewInput = {
      rawText: validated.rawText,
      nowIso: validated.nowIso,
      defaultCandidateId: cid,
      defaultProjectId: validated.defaultProjectId || undefined,
      workspaceId: validated.workspaceId,
    };
    try {
      // D1 #7 v0.8.27 增量: 传 sessionUser 触发 workspace 隔离
      const resolved = await parseInterviewFromText(schedulerInput, sessionUser);
      let interviewId: string | undefined;
      if (persist && resolved.candidate) {
        // 2026-12-15: 项目职位未通过审核时禁止约面试落库 (批量模式按候选人记为失败项)
        const gateProjectId = resolved.project?.id || validated.defaultProjectId || null;
        if (gateProjectId) {
          const gateProject = await prisma.project
            .findUnique({
              where: { id: gateProjectId },
              select: { id: true, title: true, reviewStatus: true },
            })
            .catch(() => null);
          if (gateProject && normalizeReviewStatus(gateProject.reviewStatus) !== "approved") {
            results.push({
              candidateId: cid,
              success: false,
              error: "project_not_approved",
              parsed: resolved.parsed,
              candidate: resolved.candidate,
              project: resolved.project,
              warnings: [`项目「${gateProject.title}」尚未通过审核，审核通过后才能继续操作`],
            });
            continue;
          }
        }
        const persisted = await persistInterview({
          candidateId: resolved.candidate.id,
          projectId: resolved.project?.id,
          parsed: resolved.parsed,
          reminderConfig: reminderConfig
            ? {
                advanceHours: Array.isArray(reminderConfig.advanceHours)
                  ? reminderConfig.advanceHours
                  : [24, 2],
                notifyRoles: Array.isArray(reminderConfig.notifyRoles)
                  ? reminderConfig.notifyRoles
                  : ["advisor", "project_owner"],
              }
            : undefined,
        });
        interviewId = persisted.id;
      }
      let instant: any = null;
      if (notify && interviewId) {
        const inst = await sendInterviewInstantNotification(interviewId);
        if (inst) {
          instant = {
            advisorSent: { ok: inst.advisorSent.ok, error: inst.advisorSent.error, messageId: inst.advisorSent.messageId },
            projectOwnerSent: { ok: inst.projectOwnerSent.ok, error: inst.projectOwnerSent.error, messageId: inst.projectOwnerSent.messageId },
          };
        }
      }
      results.push({
        candidateId: cid,
        success: true,
        interviewId,
        parsed: resolved.parsed,
        candidate: resolved.candidate,
        project: resolved.project,
        warnings: resolved.warnings,
        instant,
      });
    } catch (e: any) {
      const msg = e?.message || "未知错误";
      console.error(`[interview/schedule][batch] 候选人 ${cid} 失败:`, msg);
      // D1 #7 v0.8.27 修: 用 duck typing 抓 InterviewSchedulerError (workspace_mismatch 等业务错)
      let batchError = "internal_error";
      if (e?.name === "InterviewSchedulerError" && e?.code) {
        batchError = e.code;
      } else if (/所有 key 都失败|insufficient|quota|exceeded/i.test(msg)) {
        batchError = "llm_unavailable";
      } else if (/JSON|safeJsonParse|所有 fallback/i.test(msg)) {
        batchError = "llm_invalid_response";
      }
      results.push({
        candidateId: cid,
        success: false,
        error: batchError,
        warnings: [msg.slice(0, 200)],
      });
    }
  }

  const successCount = results.filter((r) => r.success).length;
  const failCount = results.length - successCount;
  return NextResponse.json({
    ok: failCount === 0,
    batch: true,
    count: results.length,
    successCount,
    failCount,
    results,
    _usage: getLlmUsageSnapshot(),
  });
}

export async function GET() {
  return NextResponse.json({
    status: "ok",
    tool: "interview-scheduler",
    version: "2.0.0",
    spec: "7-ai-tools-spec/7-interview-scheduler.md §工具 #7 (P1) + T2.2 batch 升级",
    modes: {
      single: "默认模式, 1 个候选人, 走完整 LLM 解析 + 落库, 飞书通知由定时器 (24h/2h) 触发",
      batch: "T2.2 新增, candidateIds 数组 (≤ 20 个), 每个候选人独立解析+落库+**立即推飞书**, 适合 16-30 人猎头公司多候选人同一场面试",
    },
    inputs: {
      rawText: "string (required, ≤ 2000 字) - 自然语言面试描述",
      nowIso: "string (optional, ISO 8601) - 用于 LLM 推算相对时间, 默认 new Date()",
      defaultCandidateId: "string (single 模式必填或 LLM 自动匹配) - 候选人详情页自动带入",
      defaultProjectId: "string (optional) - 项目详情页自动带入",
      candidateIds: "string[] (batch 模式必填, ≤ 20 个) - 多候选人 ID 数组",
      workspaceId: "string (optional, default 'ws-default-001')",
      persist: "boolean (optional, default true) - 是否落库 (Communication 表 type='interview')",
      notify: "boolean (batch 模式 only, default true) - 立即推飞书卡片给顾问 + 项目负责人",
      reminderConfig: {
        advanceHours: "number[] (optional, default [24, 2])",
        notifyRoles: '("advisor"|"project_owner")[] (optional, default ["advisor", "project_owner"])',
      },
    },
    outputs: {
      "single.parsed.candidateName": "string - LLM 提取的候选人姓名",
      "single.parsed.scheduledAt": "ISO 8601 - 面试时间",
      "single.parsed.durationMinutes": "number - 时长(分钟)",
      "single.parsed.interviewType": "phone|video|onsite",
      "single.parsed.location": "online|offline",
      "single.parsed.meetingUrl": "string|null - 会议链接",
      "single.parsed.attendees": "Array<{name, role, company?}>",
      "single.parsed.confidence": "0-1 - LLM 置信度",
      "single.candidate": '{id, name, matchType: "exact"|"fuzzy"} | null',
      "single.project": '{id, title, matchType} | null',
      "single.warnings": "string[] - 匹配/置信度警告",
      "single.persisted": "{id, subject, scheduledAt, candidateId, projectId, createdAt} | null",
      "batch": "true - batch 模式标记",
      "count": "number - 候选人数",
      "successCount": "number - 成功数",
      "failCount": "number - 失败数",
      "results": "Array<{candidateId, success, interviewId?, parsed?, candidate?, project?, warnings?, error?, instant?}>",
    },
    notes: [
      "飞书通知 (single 模式): 由 /api/interview/notify 触发 + 定时器 (24h/2h)",
      "飞书通知 (batch 模式): 立即推 instant 卡片 (顾问 + 项目负责人 2 方), 与定时器 24h/2h 不冲突",
      "v0 不推候选人/面试官 (由顾问手动通知)",
      "飞书日历同步 (D1 #9): 在 sendInterviewReminder 内自动尝试, 缺 scope 时不阻塞",
    ],
    rateLimit: `${RATE_LIMIT_MAX} req / ${RATE_LIMIT_WINDOW / 1000}s per IP`,
  });
}
