// AI Hunter · 小有日报 - 业务实现层 (M2 周任务 #1, v0.8.50+)
// D-12 阶段 3 续: daily-report.ts 841 行 拆 3 文件 - 2/3 (core 业务层)
//
// 职责:
//   1) 5 维数据查询 (按角色定制):
//      ① 我的项目进度 (sourced/interviewing/offered 阶段计数)
//      ② 我的候选人动态 (新增/更新/沟通, 24h 内)
//      ③ 待办 (跟进超时 + 沟通待回复)
//      ④ 团队总览 (boss/admin 视角: 全员 KPI)
//      ⑤ 今日建议 (1-2 句 AI 主动提示, 基于昨日数据)
//   2) LLM 总结 "今日建议" (走现有 clientPool + SmartFailover)
//   3) 飞书 P1 卡片推送 (走飞书 app im/v1/messages, markdown)
//
// 5 角色映射 (TEAM_MEMBERS / prisma user):
//   u-1 advisor  → 示例号, header 蓝 (#1e3a8a)
//   u-7 leader   → 示例号, header 橙 (#b45309)
//   u-8 boss     → 示例号, header 红 (#374151)
//   u-9 admin    → 示例号, header 绿 (#15803d)
//   u-10 finance → 示例号, header 紫 (#9333ea)
//
// 复用 (不修改):
//   - src/lib/prisma.ts: prisma client
//   - src/lib/llm.ts: llmChat + safeJsonParse (clientPool + SmartFailover 走这里)
//   - src/lib/feishu-notify.ts: sendNotifyCard (token 缓存 + 错误兜底)
//   - 现有 User / Candidate / Project / Communication / ProjectCandidate / ProjectCandidateStageEvent schema
//
// 错误兜底 (跨项目铁律):
//   - DB 失败: 返 db_error
//   - LLM 失败: 返 llm_unavailable (但不影响卡片生成, 今日建议降级为"待 LLM 恢复")
//   - 飞书推送失败: 返 feishu_notify_failed (但已生成的 report 仍返 ok + report)
//   - 无数据: 返 no_data (200 + 空卡片)
//
// 不依赖 ai-hunter agent 也不引新依赖; 仅 prisma + llm + feishu-notify 3 个 lib

import { prisma } from "../prisma";
import { reportHasData } from "./daily-report-data-check";
import { llmChat } from "../llm";
import { sendNotifyCard } from "../feishu-notify";
import {
  ROLE_LABEL,
  ROLE_HEADER_TEMPLATE,
  type ReportRole,
  type DailyReport,
  type MyProjectsSection,
  type CandidateDynamicsSection,
  type TodoSection,
  type TeamOverviewSection,
  type TeamOverviewItem,
  type ProjectProgressItem,
  type CandidateDynamicItem,
  type SuggestionsSection,
  type PushResult,
  type GenerateReportInput,
  type GenerateReportResult,
} from "./daily-report-types";

// ============== 角色 → 飞书 open_id 映射 (Mulan 视角) ==============

/** 默认飞书接收人 open_id (只从环境变量读取, 源码里不写死) */
function getDefaultMulanOpenId(): string {
  return process.env.MULAN_SUNSHENG_OPEN_ID || process.env.FEISHU_AI_HUNTER_USER_OPEN_ID || "";
}

// ============== 1 维: 项目进度查询 ==============

/**
 * 拉 advisor/leader 自己的项目 (ownerId = userId or mainConsultantId = userId).
 * finance 角色跟 advisor 同 scope (默认看自己).
 */
async function fetchMyProjects(userId: string, role: ReportRole): Promise<MyProjectsSection> {
  // finance / advisor / leader 视角
  const projects = await (prisma as any).project.findMany({
    where: {
      OR: [
        { ownerId: userId },
        { mainConsultantId: userId },
        ...(role === "leader" ? [{ members: { some: { userId } } }] : []),
      ],
      status: "active",
    },
    select: {
      id: true,
      title: true,
      client: { select: { name: true } },
      candidates: {
        select: {
          stage: true,
          candidate: { select: { id: true, name: true } },
        },
      },
    },
    take: 50,
  });

  const items: ProjectProgressItem[] = projects.map((p: any) => {
    const stageCount: Record<string, number> = {};
    let stalled = 0;
    for (const pc of p.candidates) {
      stageCount[pc.stage] = (stageCount[pc.stage] || 0) + 1;
    }
    return {
      projectId: p.id,
      projectTitle: p.title,
      clientName: p.client?.name || null,
      totalCandidates: p.candidates.length,
      stageCount,
      stalled,
    };
  });

  // totalsByStage 汇总
  const totalsByStage: Record<string, number> = {};
  let totalCandidates = 0;
  for (const it of items) {
    for (const [stage, n] of Object.entries(it.stageCount)) {
      totalsByStage[stage] = (totalsByStage[stage] || 0) + n;
    }
    totalCandidates += it.totalCandidates;
  }

  return {
    scope: "self",
    items: items.slice(0, 10),  // 最多展示 10 个项目
    totalsByStage,
    totalProjects: items.length,
    totalCandidates,
  };
}

// ============== 2 维: 候选人动态查询 (24h) ==============

async function fetchCandidateDynamics(userId: string, role: ReportRole): Promise<CandidateDynamicsSection> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);

  // 简化: 拉该 user owner 的 candidate (24h 内 createdAt / 阶段事件)
  const myCandIds = await (prisma as any).candidate.findMany({
    where: { ownerId: userId },
    select: { id: true, name: true, createdAt: true },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  const candIdSet = new Set(myCandIds.map((c: any) => c.id));

  // 1) 24h 新增 (候选人 createdAt >= since)
  const added = myCandIds.filter((c: any) => new Date(c.createdAt) >= since).length;

  // 2) 24h 阶段事件 (ProjectCandidateStageEvent)
  const stageEvents = candIdSet.size > 0
    ? await (prisma as any).projectCandidateStageEvent.findMany({
        where: {
          at: { gte: since },
          projectCandidate: { candidateId: { in: Array.from(candIdSet) } },
        },
        select: {
          at: true,
          fromStage: true,
          toStage: true,
          projectCandidate: {
            select: {
              candidate: { select: { id: true, name: true } },
              project: { select: { title: true } },
            },
          },
        },
        orderBy: { at: "desc" },
        take: 50,
      })
    : [];

  const updated = stageEvents.length;

  // 3) 24h 沟通 (Communication on 该 user owner candidate)
  const communications = candIdSet.size > 0
    ? await (prisma as any).communication.findMany({
        where: {
          candidateId: { in: Array.from(candIdSet) },
          occurredAt: { gte: since },
        },
        select: { candidateId: true, occurredAt: true, type: true, subject: true },
        orderBy: { occurredAt: "desc" },
        take: 100,
      })
    : [];
  const communicated = new Set(communications.map((c: any) => c.candidateId)).size;

  // 4) 最近 5 条动态 (混合 stage + comm)
  const recent: CandidateDynamicItem[] = [];
  for (const e of stageEvents.slice(0, 5)) {
    recent.push({
      candidateId: e.projectCandidate.candidate.id,
      candidateName: e.projectCandidate.candidate.name,
      projectTitle: e.projectCandidate.project?.title || null,
      changeType: "stage_changed",
      detail: `${e.fromStage || "(初始)"} → ${e.toStage}`,
      at: e.at.toISOString(),
    });
  }
  for (const c of communications.slice(0, 5)) {
    if (recent.length >= 5) break;
    const cand = myCandIds.find((x: any) => x.id === c.candidateId);
    recent.push({
      candidateId: c.candidateId,
      candidateName: cand?.name || "(未知)",
      projectTitle: null,
      changeType: "communicated",
      detail: `${c.type}${c.subject ? `: ${c.subject}` : ""}`,
      at: c.occurredAt.toISOString(),
    });
  }
  recent.sort((a, b) => b.at.localeCompare(a.at));
  recent.splice(5);

  return {
    windowHours: 24,
    added,
    updated,
    communicated,
    recent,
  };
}

// ============== 3 维: 待办查询 ==============

async function fetchTodos(userId: string, role: ReportRole): Promise<TodoSection> {
  // 1) stalledDays > 7 的 Project (跟 user 关联)
  const stalledProjects = await (prisma as any).project.findMany({
    where: {
      OR: [{ ownerId: userId }, { mainConsultantId: userId }],
      status: "active",
      stalledDays: { gt: 7 },
    },
    select: {
      id: true,
      title: true,
      stalledDays: true,
    },
    take: 20,
  });
  const stalledFollowups = stalledProjects.length;

  // 2) 沟通待回复 (简化口径: 该 user owner candidate, 最近 1 条 communication direction=outbound + 24h 内)
  // 2026-12-08 (第三批 · 性能): select 补 name —— 原来只取 id, 下面循环里又逐个
  //   findUnique 去取 name (名字本来就在同一张表里) ⇒ 白跑 N 次查询 (本地库 18 个候选人 = 18 次)。
  //   改为一次取回 id + name, 循环里直接用 c.name。查询次数 18 → 0。
  const myCandIds = await (prisma as any).candidate.findMany({
    where: { ownerId: userId },
    select: { id: true, name: true },
    take: 200,
  });
  const candIdArr = myCandIds.map((c: any) => c.id);
  const lastComms = candIdArr.length > 0
    ? await (prisma as any).communication.findMany({
        where: { candidateId: { in: candIdArr } },
        orderBy: { occurredAt: "desc" },
        take: candIdArr.length,
      })
    : [];

  // 按 candidate 分组, 取 last
  const lastByCand = new Map<string, any>();
  for (const c of lastComms) {
    if (!lastByCand.has(c.candidateId)) lastByCand.set(c.candidateId, c);
  }
  const now = Date.now();
  const pendingReplyCands: { id: string; name: string; hours: number }[] = [];
  for (const c of myCandIds) {
    const last = lastByCand.get(c.id);
    if (!last) continue;
    if (last.direction !== "outbound") continue;
    const hoursAgo = (now - new Date(last.occurredAt).getTime()) / (60 * 60 * 1000);
    if (hoursAgo > 24) {
      // 2026-12-08: 删掉这里的 candidate.findUnique —— name 已在上面一次查回
      pendingReplyCands.push({ id: c.id, name: c.name || "(未知)", hours: Math.round(hoursAgo) });
    }
  }
  pendingReplyCands.sort((a, b) => b.hours - a.hours);

  const overdueItems = pendingReplyCands.slice(0, 5).map((x) => ({
    candidateId: x.id,
    candidateName: x.name,
    reason: `已 outbound ${x.hours}h, 候选未回复`,
  }));

  return {
    stalledFollowups,
    pendingReplies: pendingReplyCands.length,
    overdueItems,
  };
}

// ============== 4 维: 团队总览 (boss/admin) ==============

async function fetchTeamOverview(role: ReportRole): Promise<TeamOverviewSection | null> {
  if (role !== "boss" && role !== "admin") return null;

  // 全员 user (status=active, 排除 finance/admin 等非业务角色, 但 boss/admin 视角全展示)
  const users = await (prisma as any).user.findMany({
    where: { status: "active" },
    select: { id: true, name: true, role: true },
    take: 50,
  });

  const members: TeamOverviewItem[] = [];
  let totActive = 0, totCand = 0, totInt = 0, totOff = 0, totStall = 0;

  // 2026-12-08 (第三批 · 性能): 原来对每个用户跑 5 个查询 (50 用户 = 250 次),
  //   现在改成 4 次批量查询 + 内存聚合 ⇒ 250 → 4 次。计数口径与改前逐条查询完全一致。
  const userIds = users.map((u: any) => u.id);

  // 1) activeProjects 与 stalled 的 where 只差 stalledDays ⇒ 一次取回, 内存里算两个数
  const projRows = await (prisma as any).project.findMany({
    where: {
      OR: [{ ownerId: { in: userIds } }, { mainConsultantId: { in: userIds } }],
      status: "active",
    },
    select: { ownerId: true, mainConsultantId: true, stalledDays: true },
  });
  const activeByUser = new Map<string, number>();
  const stalledByUser = new Map<string, number>();
  const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  for (const p of projRows) {
    bump(activeByUser, p.ownerId);
    if (p.mainConsultantId && p.mainConsultantId !== p.ownerId) {
      bump(activeByUser, p.mainConsultantId);
    }
    if ((p.stalledDays ?? 0) > 7) {
      bump(stalledByUser, p.ownerId);
      if (p.mainConsultantId && p.mainConsultantId !== p.ownerId) {
        bump(stalledByUser, p.mainConsultantId);
      }
    }
  }

  // 2) 每个用户的候选人 (原实现每人 take 500 ⇒ 批量时按人数放大, 保持同一上限口径)
  const allCands = await (prisma as any).candidate.findMany({
    where: { ownerId: { in: userIds } },
    select: { id: true, ownerId: true },
    take: 500 * Math.max(1, userIds.length),
  });
  const ownerByCandId = new Map<string, string>();
  const candIdsByUser = new Map<string, string[]>();
  for (const c of allCands) {
    ownerByCandId.set(c.id, c.ownerId);
    const arr = candIdsByUser.get(c.ownerId) ?? [];
    arr.push(c.id);
    candIdsByUser.set(c.ownerId, arr);
  }

  // 3) interviewing / offered: 按 (candidateId, stage) 一次取回, 内存里按 owner 归集
  const pcRows = await (prisma as any).projectCandidate.findMany({
    where: {
      candidateId: { in: allCands.map((c: any) => c.id) },
      stage: { in: ["interview", "screened", "offered"] },
    },
    select: { candidateId: true, stage: true },
  });
  const interviewingByUser = new Map<string, number>();
  const offeredByUser = new Map<string, number>();
  for (const pc of pcRows) {
    const owner = ownerByCandId.get(pc.candidateId);
    if (!owner) continue;
    if (pc.stage === "offered") bump(offeredByUser, owner);
    else bump(interviewingByUser, owner); // interview / screened
  }

  for (const u of users) {
    const activeProjects = activeByUser.get(u.id) ?? 0;
    const candIds = candIdsByUser.get(u.id) ?? [];
    const cands = candIds.map((id: string) => ({ id }));
    const interviewing = interviewingByUser.get(u.id) ?? 0;
    const offered = offeredByUser.get(u.id) ?? 0;
    const stalled = stalledByUser.get(u.id) ?? 0;

    members.push({
      userId: u.id,
      name: u.name,
      role: u.role,
      activeProjects,
      candidates: cands.length,
      interviewing,
      offered,
      stalled,
    });

    totActive += activeProjects;
    totCand += cands.length;
    totInt += interviewing;
    totOff += offered;
    totStall += stalled;
  }

  return {
    scope: "team",
    members,
    totals: {
      activeProjects: totActive,
      candidates: totCand,
      interviewing: totInt,
      offered: totOff,
      stalled: totStall,
    },
  };
}

// ============== 5 维: 今日建议 (LLM 1-2 句) ==============

async function fetchSuggestions(report: Omit<DailyReport, "suggestions" | "generatedAt" | "durationMs" | "warnings">): Promise<SuggestionsSection> {
  const systemPrompt = `你是 AI Hunter 的"小有"智能助理,负责给顾问/组长/老板/管理员/财务生成每日的"今日建议"。
输出: 1-2 句简明中文, 不超过 80 字, 直接给可执行建议。
风格: 客观、不夸张、不浮夸, 不用 emoji (维护者 7/30 拍板严禁 emoji)。
根据以下维度的数据, 突出最关键的 1-2 个洞察:
  - 项目进度 (sourced/interviewing/offered 等阶段计数)
  - 候选人动态 (24h 新增/更新/沟通)
  - 待办 (跟进超时 + 沟通待回复)
  - 团队总览 (boss/admin 才有)
不要罗列数字, 只给可执行建议。`;

  const userPrompt = `角色: ${report.roleLabel}
日期: ${report.date}
我的项目: ${report.myProjects.totalProjects} 个项目, ${report.myProjects.totalCandidates} 个候选人, 阶段分布: ${JSON.stringify(report.myProjects.totalsByStage)}
候选人动态 (24h): 新增 ${report.candidateDynamics.added}, 阶段变 ${report.candidateDynamics.updated}, 沟通 ${report.candidateDynamics.communicated}
待办: 跟进超时 ${report.todos.stalledFollowups}, 沟通待回复 ${report.todos.pendingReplies}
${report.teamOverview ? `团队总览: ${report.teamOverview.members.length} 人, ${report.teamOverview.totals.activeProjects} 项目, ${report.teamOverview.totals.candidates} 候选人, ${report.teamOverview.totals.stalled} 停滞` : ""}

请给 1-2 句建议。`;

  try {
    const raw = await llmChat(systemPrompt, userPrompt, {
      temperature: 0.4,
      jsonMode: false,
      maxTokens: 200,
    });
    const text = (raw || "").trim();
    if (!text) {
      return {
        text: "今日无明显异常, 建议保持当前节奏。",
        source: "fallback",
        confidence: null,
        model: null,
      };
    }
    return {
      text,
      source: "llm",
      confidence: 0.8,
      model: "minimax-failover",
    };
  } catch (e: any) {
    console.error("[daily-report] LLM 建议失败:", e?.message || e);
    return {
      text: "今日无明显异常, 建议保持当前节奏。",
      source: "fallback",
      confidence: null,
      model: null,
      error: e?.message || String(e),
    };
  }
}

// ============== 主入口: 生成日报 ==============

/**
 * 异步生成一份日报 + (可选) 飞书 P1 卡片推送.
 * 错误归类:
 *   - db_error: prisma 查库抛错 → 返 { ok: false, errorKind: "db_error" }
 *   - llm_unavailable: LLM 失败 (已降级为 fallback 文本, 不影响 ok=true)
 *   - feishu_notify_failed: 推送失败 (已 retry 1 次, 仍失败)
 *   - no_data: 全维度都空 (项目=0 + 候选人=0), 仍可生成空报告 + 空卡片
 *
 * 跨项目铁律: 不抛, 全返 ok + errorKind + error.
 */
export async function generateAndPushDailyReport(
  input: GenerateReportInput
): Promise<GenerateReportResult> {
  const start = Date.now();
  const warnings: string[] = [];
  const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD UTC
  // 实际中国日期 (UTC+8)
  const cnDate = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);

  let myProjects: MyProjectsSection;
  let candidateDynamics: CandidateDynamicsSection;
  let todos: TodoSection;
  let teamOverview: TeamOverviewSection | null;

  try {
    [myProjects, candidateDynamics, todos, teamOverview] = await Promise.all([
      fetchMyProjects(input.userId, input.role),
      fetchCandidateDynamics(input.userId, input.role),
      fetchTodos(input.userId, input.role),
      fetchTeamOverview(input.role),
    ]);
  } catch (e: any) {
    console.error("[daily-report] DB 查询失败:", e?.message || e);
    return {
      ok: false,
      errorKind: "db_error",
      error: e?.message || String(e),
    };
  }

  // 5 维: LLM 建议
  const partialReport = {
    date: cnDate,
    userId: input.userId,
    role: input.role,
    roleLabel: ROLE_LABEL[input.role],
    myProjects,
    candidateDynamics,
    todos,
    teamOverview,
  };

  // 2026-11-26 (维护者拍板): no_data 判定提到 LLM 之前。
  //   原实现里 fetchSuggestions() 排在 noData 判断之前 ⇒ 5 个角色即使一条数据都没有,
  //   也各实打实烧一次 LLM (MiniMax Token Plan 是 5 小时滚动窗口, 白扔配额)。
  //   现在: 无数据 ⇒ 直接用 fallback 文案, 0 次 LLM; 有数据才问 LLM。
  //   (判定条件与原实现逐条一致, 只是位置提前 —— 用的都是 partialReport 里的字段)
  // 口径抽到 daily-report-data-check.ts (2026-11-29 修 P0-1):
  // 原来 route 那侧另写了一份判定且漏了 teamOverview, 导致团队有数据也记 hasData=false。
  const noData = !reportHasData({ myProjects, candidateDynamics, todos, teamOverview });

  const suggestions: SuggestionsSection = noData
    ? {
        text: "今日暂无数据更新, 建议保持当前节奏。",
        source: "fallback",
        confidence: null,
        model: null,
      }
    : await fetchSuggestions(partialReport);
  if (suggestions.source === "fallback" && suggestions.error) {
    warnings.push(`llm_fallback: ${suggestions.error}`);
  }

  const report: DailyReport = {
    ...partialReport,
    suggestions,
    generatedAt: new Date().toISOString(),
    durationMs: Date.now() - start,
    warnings,
  };

  // 跳过推送: 直接返
  if (input.skipPush) {
    return { ok: true, report };
  }

  // 飞书推送
  const pushResult = await pushDailyReportCard(report, {
    retryOnFailure: input.retryOnFailure !== false,
  });
  pushResult.report = report;

  if (noData) {
    return { ok: true, report, pushResult, errorKind: "no_data" };
  }
  return { ok: true, report, pushResult };
}

// ============== 飞书 P1 卡片推送 ==============

/**
 * 构造飞书 interactive 卡片 (header 颜色按角色, markdown body 5 维).
 * 0 emoji 风格 (维护者 7/30 拍板).
 */
export function buildDailyReportCard(report: DailyReport): Record<string, unknown> {
  const roleLabel = report.roleLabel;
  const tmpl = ROLE_HEADER_TEMPLATE[report.role];
  const title = `小有日报 · ${roleLabel}视角 · ${report.date}`;

  // 5 维 markdown
  const lines: string[] = [];

  // 1) 项目进度
  lines.push(`**项目进度 (${report.myProjects.scope === "self" ? "我的" : "团队"})**`);
  if (report.myProjects.items.length === 0) {
    lines.push(`- 暂无活跃项目`);
  } else {
    const stageStr = Object.entries(report.myProjects.totalsByStage)
      .map(([s, n]) => `${s} ${n}`)
      .join(" / ");
    lines.push(`- 共 ${report.myProjects.totalProjects} 个项目 · ${report.myProjects.totalCandidates} 候选人 · ${stageStr || "无阶段数据"}`);
    const top3 = report.myProjects.items.slice(0, 3);
    for (const p of top3) {
      const stageStr2 = Object.entries(p.stageCount).map(([s, n]) => `${s}:${n}`).join(",");
      lines.push(`- ${p.projectTitle} (${p.clientName || "无客户"}) — ${stageStr2}`);
    }
  }
  lines.push("");

  // 2) 候选人动态
  lines.push(`**候选人动态 (近 ${report.candidateDynamics.windowHours}h)**`);
  lines.push(`- 新增 ${report.candidateDynamics.added} · 阶段变 ${report.candidateDynamics.updated} · 沟通 ${report.candidateDynamics.communicated}`);
  if (report.candidateDynamics.recent.length > 0) {
    for (const r of report.candidateDynamics.recent.slice(0, 3)) {
      const t = new Date(r.at).toLocaleString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
      const proj = r.projectTitle ? ` [${r.projectTitle}]` : "";
      lines.push(`- ${t} ${r.candidateName}${proj} — ${r.detail}`);
    }
  }
  lines.push("");

  // 3) 待办
  lines.push(`**待办**`);
  if (report.todos.stalledFollowups === 0 && report.todos.pendingReplies === 0) {
    lines.push(`- 无超时跟进, 无待回复`);
  } else {
    if (report.todos.stalledFollowups > 0) {
      lines.push(`- 跟进超时: ${report.todos.stalledFollowups} 个项目 (stalledDays > 7)`);
    }
    if (report.todos.pendingReplies > 0) {
      lines.push(`- 沟通待回复: ${report.todos.pendingReplies} 个候选人`);
    }
    for (const o of report.todos.overdueItems.slice(0, 3)) {
      lines.push(`  - ${o.candidateName}: ${o.reason}`);
    }
  }
  lines.push("");

  // 4) 团队总览
  if (report.teamOverview) {
    lines.push(`**团队总览 (${report.teamOverview.members.length} 人)**`);
    lines.push(`- 活跃项目 ${report.teamOverview.totals.activeProjects} · 候选人 ${report.teamOverview.totals.candidates} · 面试中 ${report.teamOverview.totals.interviewing} · Offer ${report.teamOverview.totals.offered} · 停滞 ${report.teamOverview.totals.stalled}`);
    const top3m = report.teamOverview.members
      .sort((a, b) => (b.candidates - a.candidates))
      .slice(0, 3);
    for (const m of top3m) {
      lines.push(`- ${m.name} (${m.role}): ${m.activeProjects} 项目, ${m.candidates} 候选人, ${m.stalled} 停滞`);
    }
    lines.push("");
  }

  // 5) 今日建议
  lines.push(`**今日建议**`);
  lines.push(`- ${report.suggestions.text}${report.suggestions.source === "fallback" ? " (LLM 暂不可用, 降级)" : ""}`);

  const bodyContent = lines.join("\n");

  return {
    config: { wide_screen_mode: true },
    header: {
      template: tmpl,
      title: { tag: "plain_text", content: title },
    },
    elements: [
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: bodyContent,
        },
      },
      { tag: "hr" },
      {
        tag: "note",
        elements: [
          { tag: "plain_text", content: `AI Hunter · 小有日报 · 生成于 ${new Date().toLocaleString("zh-CN", { hour12: false })}` },
        ],
      },
    ],
  };
}

interface PushOpts {
  retryOnFailure?: boolean;
}

/**
 * 推送卡片到飞书, 失败 retry 1 次 (D-32 飞书推送铁律).
 * 错误归类: feishu_notify_failed (500 if retry 也失败, 但返 ok: false + 详细 error)
 */
export async function pushDailyReportCard(
  report: DailyReport,
  opts: PushOpts = {}
): Promise<PushResult> {
  const { retryOnFailure = true } = opts;

  // 解析接收人 (优先 user.feishuUserId, fallback getDefaultMulanOpenId())
  const receiveId = await resolveReceiveId(report.userId);
  const card = buildDailyReportCard(report);

  let result = await sendNotifyCard(card, receiveId);
  let retried = 0;

  if (!result.ok && retryOnFailure) {
    console.warn(`[daily-report] 飞书推送失败 (${result.error}), retry 1 次...`);
    // 简单 sleep 2s
    await new Promise((r) => setTimeout(r, 2000));
    result = await sendNotifyCard(card, receiveId);
    retried = 1;
  }

  if (!result.ok) {
    return {
      ...result,
      report: undefined,
      receiveId,
      retried,
      errorKind: "feishu_notify_failed",
    };
  }
  return { ...result, receiveId, retried, errorKind: undefined };
}

/** 解析接收人 open_id (优先 user.feishuUserId, fallback getDefaultMulanOpenId()) */
async function resolveReceiveId(userId: string): Promise<string> {
  try {
    const u = await (prisma as any).user.findUnique({
      where: { id: userId },
      select: { feishuUserId: true, openId: true },
    });
    if (u?.openId && !u.openId.startsWith("placeholder")) return u.openId;
    if (u?.feishuUserId && !u.feishuUserId.startsWith("placeholder")) return u.feishuUserId;
  } catch (e) {
    // 失败兜底用 default
    console.warn("[daily-report] resolveReceiveId 失败, fallback default:", e);
  }
  return getDefaultMulanOpenId();
}
