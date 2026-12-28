// AI Hunter · 小有周报业务实现 (M2 周任务 #4, v0.8.50+)
// D-12 阶段 3 续: weekly-report.ts 681 行 拆 3 文件 - 2/3 (业务层)
//
// 职责: 业务实现, 0 类型声明 (类型从 weekly-report-types 引入)
//   - 3 export: getCurrentWeekRange / generateWeeklyReport / generateAndPushWeeklyReport
//   - 8 内部: formatDate / fetchProjectsWeek / fetchCandidatesWeek / fetchCommsWeek
//             / fetchOkrsWeek / fetchTeamWeek / fetchWeekSuggestions / buildWeeklyCardMarkdown
//   - 1 内部常量: ROLE_HEADER_TEMPLATE
//
// 6 维业务总览 (7 天窗口, 每周五 17:00 推):
//   1) 项目周报 (active 项目阶段变化 / 新增 / 完成)
//   2) 候选人周报 (新增 / 阶段变化 / 入职)
//   3) 沟通周报 (电话 / 微信 / 邮件 / 面试 4 渠道 7 天总)
//   4) OKR 周报 (KR 进度 / 周完成度)
//   5) 团队周报 (boss/admin 视角: 全员 KPI)
//   6) 下周建议 (LLM 生成, 1-2 句)
//
// 复用 (不修改):
//   - ../prisma: prisma client
//   - ../llm: llmChat
//   - ../feishu-notify: sendNotifyCard + FeishuNotifyResult
//   - ./weekly-report-types: 11 类型 + DEFAULT_WEEKLY_TARGET

import { prisma } from "../prisma";
import { llmChat } from "../llm";
import { sendNotifyCard, type FeishuNotifyResult } from "../feishu-notify";

import type {
  WeekRange,
  ProjectWeekSection,
  CandidateWeekSection,
  CommWeekSection,
  OkrWeekSection,
  TeamWeekSection,
  WeekSuggestionSection,
  WeeklyReport,
  WeeklyPushResult,
  GenerateWeeklyInput,
  GenerateWeeklyResult,
} from "./weekly-report-types";

// ============== 工具: 计算周范围 ==============

/** 计算当前周 (中国周一开始, 周一 00:00 - 周日 23:59) */
export function getCurrentWeekRange(now: Date = new Date()): WeekRange {
  // 中国周一开始 (周一是 1, 周日是 0)
  const day = now.getDay();
  const diffToMonday = day === 0 ? -6 : 1 - day;
  const monday = new Date(now);
  monday.setDate(now.getDate() + diffToMonday);
  monday.setHours(0, 0, 0, 0);

  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  sunday.setHours(23, 59, 59, 999);

  return {
    start: formatDate(monday),
    end: formatDate(sunday),
  };
}

function formatDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

// ============== 1 维: 项目周报 ==============

async function fetchProjectsWeek(userId: string, since: Date): Promise<ProjectWeekSection> {
  // 分步扁平查询: Project 无 stageEvents (阶段事件在 ProjectCandidate 上, 避免嵌套关系查询)
  const projects = await (prisma as any).project.findMany({
    where: {
      OR: [{ ownerId: userId }, { mainConsultantId: userId }],
    },
    select: {
      id: true,
      title: true,
      status: true,
      stalledDays: true,
      createdAt: true,
      client: { select: { name: true } },
    },
    take: 100,
  });

  const projectIds = projects.map((p: any) => p.id);

  // 2) 项目下全部 ProjectCandidate (阶段分布 + 事件归属)
  const pcs = projectIds.length > 0
    ? await (prisma as any).projectCandidate.findMany({
        where: { projectId: { in: projectIds } },
        select: { id: true, projectId: true, stage: true, updatedAt: true },
      })
    : [];
  const pcToProject = new Map<string, string>();
  const pcsByProject = new Map<string, Array<{ stage: string; updatedAt: Date }>>();
  for (const pc of pcs) {
    pcToProject.set(pc.id, pc.projectId);
    const list = pcsByProject.get(pc.projectId) ?? [];
    list.push({ stage: pc.stage, updatedAt: pc.updatedAt });
    pcsByProject.set(pc.projectId, list);
  }

  // 3) 本周阶段事件 → 经 projectCandidateId 聚合回项目
  const stageEventRows = pcs.length > 0
    ? await (prisma as any).projectCandidateStageEvent.findMany({
        where: {
          projectCandidateId: { in: pcs.map((pc: any) => pc.id) },
          at: { gte: since },
        },
        select: { projectCandidateId: true },
      })
    : [];
  const stageChangedByProject = new Map<string, number>();
  for (const ev of stageEventRows) {
    const projectId = pcToProject.get(ev.projectCandidateId);
    if (!projectId) continue;
    stageChangedByProject.set(projectId, (stageChangedByProject.get(projectId) ?? 0) + 1);
  }

  const total = projects.length;
  const newCount = projects.filter((p: any) => new Date(p.createdAt) >= since).length;
  const stageChanged = projects.reduce(
    (acc: number, p: any) => acc + (stageChangedByProject.get(p.id) ?? 0),
    0,
  );
  const closed = projects.filter((p: any) => p.status === "completed" || p.status === "cancelled").length;
  const stalled = projects.filter((p: any) => (p.stalledDays || 0) > 7).length;

  // top 5 (按 stageChanged 降序)
  const sorted = [...projects].sort(
    (a: any, b: any) =>
      (stageChangedByProject.get(b.id) ?? 0) - (stageChangedByProject.get(a.id) ?? 0),
  );
  const topItems = sorted.slice(0, 5).map((p: any) => {
    const projectCandidates = pcsByProject.get(p.id) ?? [];
    const stageCount: Record<string, number> = {};
    for (const c of projectCandidates) {
      stageCount[c.stage] = (stageCount[c.stage] || 0) + 1;
    }
    const stageStr = Object.entries(stageCount).map(([k, v]) => `${k}:${v}`).join(", ") || "无";
    return {
      projectId: p.id,
      title: p.title,
      clientName: p.client?.name || null,
      progress: `${projectCandidates.length} 候选人, ${stageStr}`,
    };
  });

  return { total, newCount, stageChanged, closed, stalled, topItems };
}

// ============== 2 维: 候选人周报 ==============

async function fetchCandidatesWeek(userId: string, since: Date): Promise<CandidateWeekSection> {
  // 分步扁平查询: Candidate 无 stageEvents (阶段事件在 ProjectCandidate 上, 避免嵌套关系查询)
  const cands = await (prisma as any).candidate.findMany({
    where: { ownerId: userId },
    select: {
      id: true,
      name: true,
      currentCompany: true,
      createdAt: true,
    },
    take: 200,
  });

  const candIds = cands.map((c: any) => c.id);

  // 2) 候选人的全部 ProjectCandidate (项目阶段 + 事件归属)
  const pcs = candIds.length > 0
    ? await (prisma as any).projectCandidate.findMany({
        where: { candidateId: { in: candIds } },
        select: { id: true, candidateId: true, stage: true, updatedAt: true },
      })
    : [];
  const pcToCandidate = new Map<string, string>();
  const stagesByCandidate = new Map<string, Array<{ stage: string; updatedAt: Date }>>();
  for (const pc of pcs) {
    pcToCandidate.set(pc.id, pc.candidateId);
    const list = stagesByCandidate.get(pc.candidateId) ?? [];
    list.push({ stage: pc.stage, updatedAt: pc.updatedAt });
    stagesByCandidate.set(pc.candidateId, list);
  }

  // 3) 本周阶段事件 → 经 projectCandidateId 归到候选人
  const stageEventRows = pcs.length > 0
    ? await (prisma as any).projectCandidateStageEvent.findMany({
        where: {
          projectCandidateId: { in: pcs.map((pc: any) => pc.id) },
          at: { gte: since },
        },
        select: { projectCandidateId: true, toStage: true },
      })
    : [];
  const stageChangedByCandidate = new Map<string, number>();
  for (const ev of stageEventRows) {
    const candidateId = pcToCandidate.get(ev.projectCandidateId);
    if (!candidateId) continue;
    stageChangedByCandidate.set(candidateId, (stageChangedByCandidate.get(candidateId) ?? 0) + 1);
  }

  const total = cands.length;
  const newCount = cands.filter((c: any) => new Date(c.createdAt) >= since).length;
  const stageChanged = cands.reduce(
    (acc: number, c: any) => acc + (stageChangedByCandidate.get(c.id) ?? 0),
    0,
  );
  const interviewed = cands.filter((c: any) =>
    (stagesByCandidate.get(c.id) ?? []).some((p) => p.stage === "interview")
  ).length;
  const offered = cands.filter((c: any) =>
    (stagesByCandidate.get(c.id) ?? []).some((p) => p.stage === "offered")
  ).length;
  const placed = cands.filter((c: any) =>
    (stagesByCandidate.get(c.id) ?? []).some((p) => p.stage === "hired" || p.stage === "onJob")
  ).length;

  // top 5 (按 stageChanged 降序)
  const sorted = [...cands].sort(
    (a: any, b: any) =>
      (stageChangedByCandidate.get(b.id) ?? 0) - (stageChangedByCandidate.get(a.id) ?? 0),
  );
  const topItems = sorted.slice(0, 5).map((c: any) => {
    const stages = (stagesByCandidate.get(c.id) ?? []).map((p) => p.stage).join(", ") || "无项目";
    return {
      candidateId: c.id,
      name: c.name,
      company: c.currentCompany || null,
      progress: stages,
    };
  });

  return { total, newCount, stageChanged, interviewed, offered, placed, topItems };
}

// ============== 3 维: 沟通周报 ==============

async function fetchCommsWeek(userId: string, since: Date): Promise<CommWeekSection> {
  const candIds = await (prisma as any).candidate.findMany({
    where: { ownerId: userId },
    select: { id: true },
    take: 500,
  });
  const candIdArr = candIds.map((c: any) => c.id);

  if (candIdArr.length === 0) {
    return { total: 0, byChannel: {}, byDirection: { inbound: 0, outbound: 0 }, avgPerDay: 0 };
  }

  const comms = await (prisma as any).communication.findMany({
    where: {
      candidateId: { in: candIdArr },
      occurredAt: { gte: since },
    },
    select: { type: true, direction: true },
  });

  const byChannel: Record<string, number> = {};
  let inbound = 0;
  let outbound = 0;
  for (const c of comms) {
    byChannel[c.type] = (byChannel[c.type] || 0) + 1;
    if (c.direction === "inbound") inbound++;
    else if (c.direction === "outbound") outbound++;
  }

  return {
    total: comms.length,
    byChannel,
    byDirection: { inbound, outbound },
    avgPerDay: Math.round((comms.length / 7) * 10) / 10,
  };
}

// ============== 4 维: OKR 周报 ==============

async function fetchOkrsWeek(userId: string, since: Date): Promise<OkrWeekSection> {
  // Okr 只有 userId (无 ownerId/managerId); 标题字段是 objective (无 title)
  const okrs = await (prisma as any).okr.findMany({
    where: { userId },
    select: {
      id: true,
      objective: true,
      status: true,
      progress: true,
      updatedAt: true,
    },
    take: 50,
  });

  const total = okrs.length;
  const activeCount = okrs.filter((o: any) => o.status === "active" || o.status === "in_progress").length;
  const completedCount = okrs.filter((o: any) => o.status === "completed" || o.status === "done").length;
  const progresses = okrs.map((o: any) => o.progress ?? 0).filter((p: number) => p > 0);
  const avgProgress = progresses.length > 0
    ? Math.round((progresses.reduce((a, b) => a + b, 0) / progresses.length) * 100) / 100
    : 0;

  const topItems = okrs.slice(0, 5).map((o: any) => ({
    okrId: o.id,
    title: o.objective,
    progress: o.progress ?? 0,
  }));

  return { total, activeCount, completedCount, avgProgress, topItems };
}

// ============== 5 维: 团队周报 (boss/admin) ==============

async function fetchTeamWeek(role: "boss" | "admin", since: Date): Promise<TeamWeekSection | null> {
  if (role !== "boss" && role !== "admin") return null;

  const users = await (prisma as any).user.findMany({
    where: { status: "active" },
    select: { id: true, name: true, role: true },
    take: 50,
  });

  let activeProjects = 0;
  let newCandidates = 0;
  let placements = 0;
  const memberKpis: { userId: string; name: string; kpi: string }[] = [];

  // 2026-12-08 (第三批 · 性能): 原来对每个用户跑 3 个 count (50 用户 = 150 次查询),
  //   现在改成 3 次批量查询 + 内存聚合 ⇒ 150 → 3 次。计数口径与改前逐条 count 完全一致。
  const userIds = users.map((u: any) => u.id);

  // 1) 在建项目数 (ownerId 或 mainConsultantId ∈ userIds)
  //    注意: 同一项目若 owner 与 mainConsultant 是不同用户, 两人各计 1 (与原 OR 条件一致)
  const projRows = await (prisma as any).project.findMany({
    where: {
      OR: [{ ownerId: { in: userIds } }, { mainConsultantId: { in: userIds } }],
      status: "active",
    },
    select: { ownerId: true, mainConsultantId: true },
  });
  const apByUser = new Map<string, number>();
  for (const p of projRows) {
    apByUser.set(p.ownerId, (apByUser.get(p.ownerId) ?? 0) + 1);
    if (p.mainConsultantId && p.mainConsultantId !== p.ownerId) {
      apByUser.set(p.mainConsultantId, (apByUser.get(p.mainConsultantId) ?? 0) + 1);
    }
  }

  // 2) 新增候选人数 (按 ownerId)
  const candRows = await (prisma as any).candidate.findMany({
    where: { ownerId: { in: userIds }, createdAt: { gte: since } },
    select: { ownerId: true },
  });
  const newCandByUser = new Map<string, number>();
  for (const c of candRows) {
    newCandByUser.set(c.ownerId, (newCandByUser.get(c.ownerId) ?? 0) + 1);
  }

  // 3) 入职数 (projectCandidate.stage ∈ [hired, onJob] 且 updatedAt >= since)
  //    groupBy 不支持关系过滤 (candidate.ownerId) ⇒ 先取候选人 → owner 映射, 再按 candidateId 聚合
  const allCands = await (prisma as any).candidate.findMany({
    where: { ownerId: { in: userIds } },
    select: { id: true, ownerId: true },
  });
  const ownerByCandId = new Map<string, string>();
  for (const c of allCands) ownerByCandId.set(c.id, c.ownerId);
  const plRows = await (prisma as any).projectCandidate.findMany({
    where: {
      candidateId: { in: allCands.map((c: any) => c.id) },
      stage: { in: ["hired", "onJob"] },
      updatedAt: { gte: since },
    },
    select: { candidateId: true },
  });
  const plByUser = new Map<string, number>();
  for (const pc of plRows) {
    const owner = ownerByCandId.get(pc.candidateId);
    if (owner) plByUser.set(owner, (plByUser.get(owner) ?? 0) + 1);
  }

  for (const u of users) {
    const ap = apByUser.get(u.id) ?? 0;
    const newC = newCandByUser.get(u.id) ?? 0;
    const pl = plByUser.get(u.id) ?? 0;
    activeProjects += ap;
    newCandidates += newC;
    placements += pl;
    memberKpis.push({
      userId: u.id,
      name: u.name,
      kpi: `${ap} 项目 / ${newC} 新增候选人 / ${pl} 入职`,
    });
  }

  // top 5 (按 activeProjects + newCandidates 降序)
  memberKpis.sort((a, b) => {
    const av = parseInt(a.kpi) || 0;
    const bv = parseInt(b.kpi) || 0;
    return bv - av;
  });

  return {
    members: users.length,
    activeProjects,
    newCandidates,
    placements,
    topPerformers: memberKpis.slice(0, 5),
  };
}

// ============== 6 维: 下周建议 (LLM) ==============

async function fetchWeekSuggestions(
  report: Omit<WeeklyReport, "suggestions" | "generatedAt" | "durationMs" | "warnings">,
): Promise<WeekSuggestionSection> {
  const systemPrompt = `你是 AI Hunter 的"小有"智能助理,负责给老板生成每周的"下周建议"。

输出: 1-2 句简明中文, 不超过 80 字, 直接给可执行建议。
风格: 客观、不夸张、不浮夸, 不用 emoji (维护者 7/30 拍板严禁 emoji)。
根据以下维度的数据, 突出最关键的 1-2 个洞察 + 下周 1 个重点动作:
  - 项目 (新增/变化/停滞)
  - 候选人 (新增/阶段/入职)
  - 沟通 (4 渠道分布)
  - OKR (完成度)
  - 团队 (全员 KPI)
不要罗列数字, 只给可执行建议。`;

  const userPrompt = `周区间: ${report.weekRange.start} ~ ${report.weekRange.end}
项目: 总 ${report.projects.total} 个, 新增 ${report.projects.newCount}, 阶段变 ${report.projects.stageChanged}, 停滞 ${report.projects.stalled}
候选人: 总 ${report.candidates.total}, 新增 ${report.candidates.newCount}, 阶段变 ${report.candidates.stageChanged}, 面试 ${report.candidates.interviewed}, Offer ${report.candidates.offered}, 入职 ${report.candidates.placed}
沟通: 总 ${report.comms.total} 条 (平均 ${report.comms.avgPerDay}/天), 渠道分布: ${JSON.stringify(report.comms.byChannel)}
OKR: 总 ${report.okrs.total} 个, 进行中 ${report.okrs.activeCount}, 已完成 ${report.okrs.completedCount}, 平均进度 ${Math.round(report.okrs.avgProgress * 100)}%
${report.team ? `团队: ${report.team.members} 人, ${report.team.activeProjects} 项目, ${report.team.newCandidates} 新候选人, ${report.team.placements} 入职` : ""}

请给 1-2 句下周建议。`;

  try {
    const raw = await llmChat(systemPrompt, userPrompt, {
      temperature: 0.4,
      jsonMode: false,
      maxTokens: 200,
    });
    const text = (raw || "").trim();
    if (!text) {
      return { text: "本周业务平稳, 建议下周继续当前节奏。", source: "fallback", model: null };
    }
    return { text, source: "llm", model: "minimax-failover" };
  } catch (e: any) {
    console.error("[weekly-report] LLM 建议失败:", e?.message || e);
    return {
      text: "本周业务平稳, 建议下周继续当前节奏。",
      source: "fallback",
      model: null,
      error: e?.message || String(e),
    };
  }
}

// ============== 主入口: 生成周报 ==============

/** 生成周报 (6 维并行 + LLM 总结) */
export async function generateWeeklyReport(
  input: GenerateWeeklyInput,
): Promise<GenerateWeeklyResult> {
  const start = Date.now();
  const warnings: string[] = [];

  try {
    const now = new Date();
    const weekRange = input.weekRange || getCurrentWeekRange(now);
    const since = new Date(weekRange.start + "T00:00:00+08:00");

    // 1) 并行查 5 维 (project/candidate/comm/okr/team)
    const [projects, candidates, comms, okrs, team] = await Promise.all([
      fetchProjectsWeek(input.userId, since).catch((e) => {
        warnings.push(`projects: ${e?.message}`);
        return { total: 0, newCount: 0, stageChanged: 0, closed: 0, stalled: 0, topItems: [] } as ProjectWeekSection;
      }),
      fetchCandidatesWeek(input.userId, since).catch((e) => {
        warnings.push(`candidates: ${e?.message}`);
        return { total: 0, newCount: 0, stageChanged: 0, interviewed: 0, offered: 0, placed: 0, topItems: [] } as CandidateWeekSection;
      }),
      fetchCommsWeek(input.userId, since).catch((e) => {
        warnings.push(`comms: ${e?.message}`);
        return { total: 0, byChannel: {}, byDirection: { inbound: 0, outbound: 0 }, avgPerDay: 0 } as CommWeekSection;
      }),
      fetchOkrsWeek(input.userId, since).catch((e) => {
        warnings.push(`okrs: ${e?.message}`);
        return { total: 0, activeCount: 0, completedCount: 0, avgProgress: 0, topItems: [] } as OkrWeekSection;
      }),
      fetchTeamWeek(input.role, since).catch((e) => {
        warnings.push(`team: ${e?.message}`);
        return null;
      }),
    ]);

    // 2) LLM 下周建议
    const suggestions = await fetchWeekSuggestions({
      weekRange,
      userId: input.userId,
      role: input.role,
      roleLabel: input.role === "boss" ? "老板" : "管理员",
      projects,
      candidates,
      comms,
      okrs,
      team,
    });

    const report: WeeklyReport = {
      weekRange,
      userId: input.userId,
      role: input.role,
      roleLabel: input.role === "boss" ? "老板" : "管理员",
      projects,
      candidates,
      comms,
      okrs,
      team,
      suggestions,
      generatedAt: new Date().toISOString(),
      durationMs: Date.now() - start,
      warnings,
    };

    return { ok: true, report };
  } catch (e: any) {
    console.error("[weekly-report] 生成失败:", e?.message || e);
    return {
      ok: false,
      errorKind: "db_error",
      error: e?.message || String(e),
    };
  }
}

// ============== 飞书卡片 Builder ==============

const ROLE_HEADER_TEMPLATE = {
  boss: "red",
  admin: "green",
} as const;

function buildWeeklyCardMarkdown(report: WeeklyReport): string {
  const lines: string[] = [];
  lines.push(`## 周报 ${report.weekRange.start} ~ ${report.weekRange.end}`);
  lines.push("");
  lines.push(`**角色**: ${report.roleLabel} (${report.userId})`);
  lines.push("");

  // 1 项目
  lines.push(`### 1) 项目 (${report.projects.total} 个)`);
  lines.push(`- 新增 ${report.projects.newCount} / 阶段变 ${report.projects.stageChanged} / 关闭 ${report.projects.closed} / 停滞 ${report.projects.stalled}`);
  if (report.projects.topItems.length > 0) {
    for (const it of report.projects.topItems.slice(0, 3)) {
      lines.push(`- ${it.title}${it.clientName ? ` (${it.clientName})` : ""}: ${it.progress}`);
    }
  }
  lines.push("");

  // 2 候选人
  lines.push(`### 2) 候选人 (${report.candidates.total} 个)`);
  lines.push(`- 新增 ${report.candidates.newCount} / 阶段变 ${report.candidates.stageChanged} / 面试 ${report.candidates.interviewed} / Offer ${report.candidates.offered} / 入职 ${report.candidates.placed}`);
  if (report.candidates.topItems.length > 0) {
    for (const it of report.candidates.topItems.slice(0, 3)) {
      lines.push(`- ${it.name}${it.company ? ` (${it.company})` : ""}: ${it.progress}`);
    }
  }
  lines.push("");

  // 3 沟通
  lines.push(`### 3) 沟通 (${report.comms.total} 条, 平均 ${report.comms.avgPerDay}/天)`);
  const channelStr = Object.entries(report.comms.byChannel)
    .map(([k, v]) => `${k}:${v}`)
    .join(", ") || "无";
  lines.push(`- 渠道: ${channelStr}`);
  lines.push(`- 方向: inbound ${report.comms.byDirection.inbound} / outbound ${report.comms.byDirection.outbound}`);
  lines.push("");

  // 4 OKR
  lines.push(`### 4) OKR (${report.okrs.total} 个, 平均进度 ${Math.round(report.okrs.avgProgress * 100)}%)`);
  lines.push(`- 进行中 ${report.okrs.activeCount} / 已完成 ${report.okrs.completedCount}`);
  if (report.okrs.topItems.length > 0) {
    for (const it of report.okrs.topItems.slice(0, 3)) {
      lines.push(`- ${it.title}: ${Math.round(it.progress * 100)}%`);
    }
  }
  lines.push("");

  // 5 团队
  if (report.team) {
    lines.push(`### 5) 团队 (${report.team.members} 人)`);
    lines.push(`- ${report.team.activeProjects} 项目 / ${report.team.newCandidates} 新候选人 / ${report.team.placements} 入职`);
    if (report.team.topPerformers.length > 0) {
      for (const it of report.team.topPerformers.slice(0, 3)) {
        lines.push(`- ${it.name}: ${it.kpi}`);
      }
    }
    lines.push("");
  }

  // 6 建议
  lines.push(`### 6) 下周建议`);
  lines.push(report.suggestions.text);

  if (report.warnings.length > 0) {
    lines.push("");
    lines.push(`**警告**: ${report.warnings.length} 条 (${report.warnings.slice(0, 2).join("; ")})`);
  }

  return lines.join("\n");
}

// ============== 主入口: 生成 + 推送 ==============

/** 生成周报 + 飞书卡片推送 (默认 u-9 boss 视角) */
export async function generateAndPushWeeklyReport(
  input: GenerateWeeklyInput,
): Promise<GenerateWeeklyResult> {
  const start = Date.now();
  const result = await generateWeeklyReport(input);
  if (!result.ok || !result.report) {
    return result;
  }

  if (input.skipPush) {
    return result;
  }

  // 推送
  const report = result.report;
  const markdown = buildWeeklyCardMarkdown(report);
  const headerColor = ROLE_HEADER_TEMPLATE[input.role];

  // 解析 openId
  const user = await (prisma as any).user.findUnique({
    where: { id: input.userId },
    select: { feishuUserId: true, openId: true, name: true },
  });
  const receiveId =
    user?.openId ||
    user?.feishuUserId ||
    process.env.MULAN_SUNSHENG_OPEN_ID ||
    process.env.FEISHU_AI_HUNTER_USER_OPEN_ID ||
    "";

  // 构造飞书 interactive 卡片 Record (跟 sendNotifyCard 签名对齐)
  const card: Record<string, unknown> = {
    header: {
      title: {
        tag: "plain_text",
        content: `小有周报 ${report.weekRange.start} ~ ${report.weekRange.end}`,
      },
      template: headerColor,
    },
    elements: [
      {
        tag: "markdown",
        content: markdown,
      },
    ],
  };

  let pushResult: FeishuNotifyResult;
  if (input.retryOnFailure !== false) {
    // retry 1 次
    const first = await sendNotifyCard(card, receiveId);
    if (!first.ok) {
      await new Promise((r) => setTimeout(r, 2000));
      pushResult = await sendNotifyCard(card, receiveId);
    } else {
      pushResult = first;
    }
  } else {
    pushResult = await sendNotifyCard(card, receiveId);
  }

  result.pushResult = {
    ...pushResult,
    report,
    receiveId,
    retried: input.retryOnFailure === false ? 0 : 1,
    errorKind: pushResult.ok ? undefined : "feishu_notify_failed",
  };

  return result;
}
