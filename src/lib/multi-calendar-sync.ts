// AI Hunter · 多候选人批量日历同步 (D1 #9 v2.1 升级 / T2.2 飞书做深)
// 规格: 7-ai-tools-spec/9-feishu-calendar-sync.md (v2.1)
//
// 背景 (维护者敲定 2026-07-17, T2.2):
//   D1 #7 智能面试已经有 batch 模式 (串行处理 N 个候选人 + 推飞书卡片),
//   但**不自动创建日历事件** — 缺"批量给 N 个候选人排面试日历"的能力。
//
// 业务场景 (16-30 人猎头公司):
//   1) HR 给 5 个候选人同时安排"AI 架构师 P7 终面" (同一时间)
//   2) 顾问 1 键批量给 3 个候选人排"客户来访面谈" (同一项目, 不同时间)
//   3) 项目负责人批量把 10 个"初面通过"的候选人加进面试日程
//
// 设计要点:
//   1) **并行调 createCalendarEvent (Promise.all)** — 不串行, 节省 LLM 等待时间
//   2) **缺 scope 不阻塞** — 单个失败返 scope_missing, 但其他成功的事件继续创
//   3) **attendee 包含**:
//      - 候选人 (candidate.feishuUserId, 可能有, 飞书是公司协同工具, 候选人通常不在)
//      - FEISHU_AI_HUNTER_USER_OPEN_ID (兜底, 永远加, 保证 bot 创建的日历能进维护者自己日历)
//      - 顾问 (candidate.owner.feishuUserId, 可选)
//      - 项目负责人 (project.owner.feishuUserId, 可选)
//   4) **结果分桶**: 成功 / 失败 / 跳过(scope_missing), 每条带 candidateId + eventId / error
//   5) **rate-limit 友好**: N 个候选人并发, 不批量限速 (N 通常 <= 10)
//
// 数据流:
//   /api/calendar/batch (POST { projectId, candidateIds, startTime, endTime, location? })
//     → multi-calendar-sync.ts: syncBatchInterviews(candidates, projectId, startTime, endTime)
//     → Promise.all(candidates.map(c => createCalendarEvent({...})))
//     → { success: N, failed: M, events: [{candidateId, eventId, error?}] }
//
// 与 D1 #7 interview-scheduler.batch 的区别:
//   - D1 #7 batch: **LLM 解析 + 落库 + 推飞书卡片** (基于 rawText 解析出时间)
//   - 本模块 batch: **直接给 N 个候选人创建日历事件** (时间由 caller 显式传入, 不调 LLM)
//   - 两者可叠加: 先用 D1 #7 batch 解析+落库, 再用本模块批量创建日历
//
// 复用:
//   - feishu-calendar.ts: createCalendarEvent, ScopeMissingResult (不修改)
//   - prisma.ts: 查 candidate / project / owner (不修改)

import { prisma } from "./prisma.ts";
import {
  createCalendarEvent,
  type CreateCalendarEventInput,
  type CalendarResult,
  type CreateCalendarEventResult,
  type ScopeMissingResult,
} from "./feishu-calendar.ts";

// ============== 类型 ==============

/** 单个候选人的元信息 (供批量调 createCalendarEvent) */
export interface CandidateMeta {
  id: string;
  name: string;
  /** 候选人飞书 open_id (可选, 通常候选人不在飞书) */
  feishuUserId?: string;
  /** 候选人 owner (顾问) 飞书 open_id (可选) */
  ownerFeishuUserId?: string;
  /** 候选人 owner name (用于描述) */
  ownerName?: string;
}

/** 单个候选人日历创建结果 */
export interface BatchEventResult {
  /** 候选人 ID */
  candidateId: string;
  candidateName: string;
  /** 飞书日历事件 ID (成功时) */
  eventId?: string;
  /** 飞书日历事件 URL (成功时) */
  eventUrl?: string;
  /** 状态: created / scope_missing / failed */
  status: "created" | "scope_missing" | "failed" | "skipped";
  /** 错误码 (failed / scope_missing 时) */
  error?: string;
  /** 错误描述 */
  errorMessage?: string;
  /** 缺 scope 时的操作指引 */
  scopeMissing?: ScopeMissingResult;
  /** 创建时间 (成功时) */
  createdAt?: string;
}

/** 批量同步结果 */
export interface SyncBatchInterviewsResult {
  /** 候选人数 (入参) */
  total: number;
  /** 成功数 */
  success: number;
  /** 失败数 (failed + scope_missing + skipped) */
  failed: number;
  /** 各候选人结果 */
  events: BatchEventResult[];
  /** 项目 ID (echo) */
  projectId: string;
  /** 项目 title (echo) */
  projectTitle?: string;
  /** 项目负责人飞书 open_id (echo) */
  projectOwnerFeishuId?: string;
  /** 总耗时 (ms) */
  durationMs: number;
}

// ============== 工具: 描述构造 ==============

/** 构造日历事件 description (Markdown 飞书语法) */
function buildEventDescription(
  candidate: CandidateMeta,
  projectTitle: string,
  projectClient: string,
  startTimeIso: string,
  endTimeIso: string,
  location?: string,
  position?: string
): string {
  const lines: string[] = [];
  lines.push(`**${candidate.name}** · ${position || projectTitle}`);
  lines.push("");
  lines.push(`**项目** · ${projectTitle} (${projectClient})`);
  if (candidate.ownerName) {
    lines.push(`**顾问** · ${candidate.ownerName}`);
  }
  lines.push(`**时间** · ${formatDateTime(startTimeIso)} - ${formatTimeOnly(endTimeIso)}`);
  if (location) {
    lines.push(`**地点** · ${location}`);
  }
  lines.push("");
  lines.push(`_AI Hunter · 多候选人批量排面试 · T2.2 飞书做深_`);
  return lines.join("\n");
}

/** ISO 8601 → "7月20日 (周一) 15:00" */
function formatDateTime(iso: string): string {
  const d = new Date(iso);
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const weekday = ["日", "一", "二", "三", "四", "五", "六"][d.getDay()];
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${month}月${day}日 (周${weekday}) ${hh}:${mm}`;
}

/** ISO 8601 → "16:00" */
function formatTimeOnly(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

// ============== 工具: 候选人元信息加载 ==============

/**
 * 从 DB 加载 N 个候选人的元信息 (含 owner.feishuUserId)
 * 一次查询,避免 N+1
 */
export async function loadCandidatesMeta(candidateIds: string[]): Promise<CandidateMeta[]> {
  if (!Array.isArray(candidateIds) || candidateIds.length === 0) {
    return [];
  }
  const rows = await prisma.candidate.findMany({
    where: { id: { in: candidateIds } },
    include: { owner: { select: { feishuUserId: true, name: true } } },
  });
  // 保持入参顺序
  type RowT = (typeof rows)[number];
  const map = new Map<string, RowT>(rows.map((c) => [c.id, c as RowT]));
  return candidateIds
    .map((id) => map.get(id))
    .filter((c): c is NonNullable<typeof c> => c != null)
    .map((c) => ({
      id: c.id,
      name: c.name,
      feishuUserId: (c as any).feishuUserId || undefined,
      ownerFeishuUserId: c.owner?.feishuUserId || undefined,
      ownerName: c.owner?.name || undefined,
    }));
}

// ============== 工具: 单候选人事件入参构造 ==============

/**
 * 构造单候选人 createCalendarEvent 的入参
 * attendees 自动包含: 候选人 + owner + 项目负责人 + 维护者自己 (兜底)
 */
export function buildEventInput(args: {
  candidate: CandidateMeta;
  projectTitle: string;
  projectClient: string;
  projectOwnerFeishuId?: string;
  startTime: string;
  endTime: string;
  position?: string;
  location?: string;
  /** 时间偏移 (分钟) — 多候选人排同一项目的不同时间窗: 给候选人 i 加 i*offsetMinutes */
  offsetMinutes?: number;
}): CreateCalendarEventInput {
  const offset = args.offsetMinutes || 0;
  const startMs = new Date(args.startTime).getTime() + offset * 60_000;
  const endMs = new Date(args.endTime).getTime() + offset * 60_000;
  const startIso = new Date(startMs).toISOString();
  const endIso = new Date(endMs).toISOString();

  // attendees 拼接: 候选人 + owner + 项目负责人 + 维护者 (兜底)
  const attendeesSet = new Set<string>();
  if (args.candidate.feishuUserId) attendeesSet.add(args.candidate.feishuUserId);
  if (args.candidate.ownerFeishuUserId) attendeesSet.add(args.candidate.ownerFeishuUserId);
  if (args.projectOwnerFeishuId) attendeesSet.add(args.projectOwnerFeishuId);
  if (process.env.FEISHU_AI_HUNTER_USER_OPEN_ID) {
    attendeesSet.add(process.env.FEISHU_AI_HUNTER_USER_OPEN_ID);
  }
  const attendees = Array.from(attendeesSet);

  const summary = `面试 · ${args.candidate.name} · ${args.position || args.projectTitle}`.slice(0, 200);

  return {
    summary,
    description: buildEventDescription(
      args.candidate,
      args.projectTitle,
      args.projectClient,
      startIso,
      endIso,
      args.location,
      args.position
    ),
    startTime: startIso,
    endTime: endIso,
    location: args.location,
    attendees: attendees.length > 0 ? attendees : undefined,
    calendarId: "primary",
    timezone: "Asia/Shanghai",
    reminders: [1440, 120], // 24h + 2h
    freeBusyStatus: "busy",
  };
}

// ============== 主入口: syncBatchInterviews ==============

/**
 * 批量创建 N 个候选人的飞书日历事件
 *
 * 流程:
 *   1) 加载项目上下文 (title / client / owner.feishuUserId)
 *   2) 加载候选人元信息 (loadCandidatesMeta, 1 次查询)
 *   3) 并行调 createCalendarEvent (Promise.all)
 *   4) 收集结果: success / failed / scope_missing 分桶
 *
 * @param candidates 候选人元信息列表 (id 必填, name 可选 — 内部会查)
 * @param projectId 项目 ID
 * @param startTime 起始时间 ISO 8601
 * @param endTime 结束时间 ISO 8601
 * @param opts.position 岗位 (可选, 用于 summary)
 * @param opts.location 地点 (可选)
 * @param opts.offsetMinutes 候选人之间的时间间隔 (默认 0, 同一时间面试)
 *
 * @returns { total, success, failed, events: BatchEventResult[] }
 */
export async function syncBatchInterviews(
  candidates: CandidateMeta[],
  projectId: string,
  startTime: string,
  endTime: string,
  opts: {
    position?: string;
    location?: string;
    offsetMinutes?: number;
  } = {}
): Promise<SyncBatchInterviewsResult> {
  const t0 = Date.now();

  // 1. 入参校验
  if (!Array.isArray(candidates) || candidates.length === 0) {
    return {
      total: 0,
      success: 0,
      failed: 0,
      events: [],
      projectId,
      durationMs: Date.now() - t0,
    };
  }
  if (candidates.length > 30) {
    // 安全阀: 单次不超过 30 个候选人, 避免 Promise.all 过载
    return {
      total: candidates.length,
      success: 0,
      failed: candidates.length,
      events: candidates.map((c) => ({
        candidateId: c.id,
        candidateName: c.name,
        status: "skipped" as const,
        error: "too_many",
        errorMessage: `单次最多 30 个候选人, 实际 ${candidates.length}`,
      })),
      projectId,
      durationMs: Date.now() - t0,
    };
  }
  if (!startTime || !endTime) {
    return {
      total: candidates.length,
      success: 0,
      failed: candidates.length,
      events: candidates.map((c) => ({
        candidateId: c.id,
        candidateName: c.name,
        status: "skipped" as const,
        error: "missing_time",
        errorMessage: "startTime / endTime 必填 (ISO 8601)",
      })),
      projectId,
      durationMs: Date.now() - t0,
    };
  }
  if (Number.isNaN(Date.parse(startTime)) || Number.isNaN(Date.parse(endTime))) {
    return {
      total: candidates.length,
      success: 0,
      failed: candidates.length,
      events: candidates.map((c) => ({
        candidateId: c.id,
        candidateName: c.name,
        status: "skipped" as const,
        error: "invalid_time",
        errorMessage: "startTime / endTime 无法解析",
      })),
      projectId,
      durationMs: Date.now() - t0,
    };
  }

  // 2. 加载项目上下文
  let projectTitle = "(未关联项目)";
  let projectClient = "";
  let projectOwnerFeishuId: string | undefined;
  try {
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      include: {
        owner: { select: { feishuUserId: true, name: true } },
        client: { select: { name: true } },
      },
    });
    if (project) {
      projectTitle = project.title || projectTitle;
      projectClient = project.client?.name || "";
      projectOwnerFeishuId = project.owner?.feishuUserId || undefined;
    }
  } catch (e: any) {
    console.warn(`[multi-calendar-sync] 加载项目失败: ${e?.message?.slice(0, 200)}`);
  }

  // 3. 并行调 createCalendarEvent (Promise.all, 不串行)
  // 缺 scope 时单个返 ScopeMissingResult, 不阻塞其他
  const promises = candidates.map(async (c, idx): Promise<BatchEventResult> => {
    const eventInput = buildEventInput({
      candidate: c,
      projectTitle,
      projectClient,
      projectOwnerFeishuId,
      startTime,
      endTime,
      position: opts.position,
      location: opts.location,
      offsetMinutes: (opts.offsetMinutes || 0) * idx, // 候选人 i 加 i*offsetMinutes
    });
    try {
      const result: CalendarResult<CreateCalendarEventResult> = await createCalendarEvent(eventInput);
      if (result.ok) {
        return {
          candidateId: c.id,
          candidateName: c.name,
          eventId: result.data.eventId,
          eventUrl: result.data.url,
          status: "created",
          createdAt: new Date().toISOString(),
        };
      }
      // 缺 scope
      if (result.error === "calendar_scope_missing") {
        return {
          candidateId: c.id,
          candidateName: c.name,
          status: "scope_missing",
          error: result.error,
          errorMessage: result.message,
          scopeMissing: result,
        };
      }
      // 其他失败
      return {
        candidateId: c.id,
        candidateName: c.name,
        status: "failed",
        error: result.error,
        errorMessage: result.message,
      };
    } catch (e: any) {
      return {
        candidateId: c.id,
        candidateName: c.name,
        status: "failed",
        error: "exception",
        errorMessage: e?.message?.slice(0, 200) || String(e),
      };
    }
  });

  const events = await Promise.all(promises);

  // 4. 分桶
  const success = events.filter((e) => e.status === "created").length;
  const failed = events.length - success;

  return {
    total: events.length,
    success,
    failed,
    events,
    projectId,
    projectTitle,
    projectOwnerFeishuId,
    durationMs: Date.now() - t0,
  };
}
