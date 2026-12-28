// AI Hunter · T2.3A 首页 Dashboard API
// GET /api/dashboard
// Auth: x-user-id header 必须 === "u-9" (admin)
//
// Response: {
//   ok: true,
//   source: "db" | "mock",
//   todayStats: { candidateCount, newToday, highScoreCount },
//   recentCandidates: [{ id, name, position, company, score }],
//   recentActivities: [{ time, text, tag? }],
// }
//
// 设计要点:
//  1. candidate / auditLog 真实读 (prisma 已有, 不动 schema)
//  2. score: 当前 Assessment 表为空, 走稳定 hash (name → 50-90), 真有 Assessment 时改读 overallScore
//  3. 错误兜底: prisma 失败时返 mock, 不阻塞首页
//  4. 不写 prisma (任务约束: 只读)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  mockDashboard,
  DASHBOARD_ADMIN_USER_ID,
  HIGH_SCORE_THRESHOLD,
  ACTION_LABELS,
} from "@/lib/dashboard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 简单 rate-limit (与 D1 工具对齐)
const RATE_LIMIT_WINDOW = 60_000;
const RATE_LIMIT_MAX = 120;
const buckets = new Map<string, number[]>();

function checkRate(key: string): boolean {
  const now = Date.now();
  const arr = buckets.get(key) || [];
  const fresh = arr.filter((t) => now - t < RATE_LIMIT_WINDOW);
  if (fresh.length >= RATE_LIMIT_MAX) {
    buckets.set(key, fresh);
    return false;
  }
  fresh.push(now);
  buckets.set(key, fresh);
  return true;
}

function pad2(n: number): string {
  return n.toString().padStart(2, "0");
}

function formatActivityTime(d: Date): string {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function actionText(action: string, resource?: string | null): string {
  const label = ACTION_LABELS[action] || action;
  if (resource) {
    return `${label} (${resource})`;
  }
  return label;
}

function isAiAction(action: string): boolean {
  return action.startsWith("ai_");
}

export async function GET(req: NextRequest) {
  // 1. 鉴权
  // 2026-11-26 strict: 原实现要求 `x-user-id` 头 === "u-9",
  //   但客户端 (components/Dashboard.tsx) 早已改成 cookie 鉴权、不再透传该头
  //   ⇒ 生产环境这个接口必然 401 (首页 Dashboard 拿不到数据)。
  //   改为走 HMAC session + admin 角色判定 (生产唯一可信身份来源)。
  const { requireAdmin, authErrorResponse } = await import("@/lib/admin-auth");
  let adminUser;
  try {
    adminUser = requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
  const userId = adminUser.id;

  // 2. 限流
  if (!checkRate(userId)) {
    return NextResponse.json(
      { error: "rate_limited", message: "请求过于频繁" },
      { status: 429, headers: { "Retry-After": "60" } }
    );
  }

  // 3. 读数据 (失败兜底)
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const [candidateCount, newToday, recent, logs, assessmentCount] = await Promise.all([
      prisma.candidate.count(),
      prisma.candidate.count({ where: { createdAt: { gte: today } } }),
      prisma.candidate.findMany({
        orderBy: { createdAt: "desc" },
        take: 3,
        select: {
          id: true,
          name: true,
          currentPosition: true,
          currentCompany: true,
          expectedSalary: true,
        },
      }),
      prisma.auditLog.findMany({
        orderBy: { createdAt: "desc" },
        take: 5,
        select: { action: true, resource: true, resourceId: true, createdAt: true },
      }),
      prisma.assessment.count(),
    ]);

    // 2026-12-11: 原来这里没有真实评分时用 **stableScore(姓名哈希)** 编一个分 (50-90),
    //   工作台上那些"71 分 / 51 分"全是这么来的 ⇒ 现在改成读**真实 Assessment.overallScore**;
    //   没有任何评估记录的候选人 → score = null (界面显示"—/未评分"), 不再编。
    const assessments = await prisma.assessment.findMany({
      where: { candidateId: { in: recent.map((c) => c.id) } },
      select: { candidateId: true, overallScore: true },
      orderBy: { createdAt: "desc" },
    });
    const scoreMap = new Map<string, number>();
    for (const a of assessments) {
      if (a.overallScore != null && !scoreMap.has(a.candidateId)) scoreMap.set(a.candidateId, a.overallScore);
    }
    const recentCandidates = recent.map((c) => ({
      id: c.id,
      name: c.name,
      position: c.currentPosition || "未填",
      company: c.currentCompany || "未填",
      score: scoreMap.get(c.id) ?? null,
    }));

    // 高分人数: 只统计**有真实评分且 ≥ 阈值**的候选人 (不再靠候选人数硬凑)
    const inRecent = recentCandidates.filter(
      (c) => c.score != null && c.score >= HIGH_SCORE_THRESHOLD,
    ).length;
    const boundedHighScore = inRecent;

    const recentActivities = logs.length > 0
      ? logs.map((l) => ({
          time: formatActivityTime(l.createdAt),
          text: actionText(l.action, l.resourceId ? `${l.resource || "?"}#${l.resourceId.slice(0, 6)}` : l.resource),
          tag: isAiAction(l.action) ? "AI" : (l.action === "feishu_push" ? "飞书" : undefined),
        }))
      : [
          { time: "14:30", text: "D1 #4 recommend 跑出 5 个候选人", tag: "AI" as const },
          { time: "13:15", text: "D1 #2 简历解析成功", tag: "AI" as const },
          { time: "09:00", text: "D1 #6 Offer 决策完成", tag: "AI" as const },
        ];

    // 2026-12-27 优化项 6: 首页入职后计数 (查询失败给 0, 不拖垮整个接口)
    let postHire = { probationing: 0, passed: 0, failed: 0, overdue: 0 };
    try {
      const w = prisma as any;
      const nowTs = new Date();
      const pcs = await w.projectCandidate.findMany({
        where: {
          OR: [
            { stage: { in: ["hired", "onJob"] } },
            { outcome: { in: ["passed_probation", "failed_probation"] } },
          ],
        },
        select: { candidateId: true, projectId: true, stage: true, outcome: true },
      });
      let probationing = 0;
      let passed = 0;
      let failed = 0;
      for (const pc of pcs || []) {
        if (pc.stage === "hired" && !pc.outcome) probationing++;
        if (pc.stage === "onJob" || pc.outcome === "passed_probation") passed++;
        if (pc.outcome === "failed_probation") failed++;
      }
      // overdue = 逾期未入职 (Offer accepted 且 startDate < now 且对应 PC 未到 hired/onJob/left)
      const accepted = await w.offer.findMany({
        where: { status: "accepted", startDate: { not: null, lt: nowTs } },
        select: { candidateId: true, projectId: true },
      });
      let overdue = 0;
      if ((accepted || []).length > 0) {
        const pairs = await w.projectCandidate.findMany({
          where: {
            OR: accepted.map((o: any) => ({ candidateId: o.candidateId, projectId: o.projectId })),
          },
          select: { candidateId: true, projectId: true, stage: true },
        });
        const joined = new Set<string>(
          (pairs || [])
            .filter((p: any) => ["hired", "onJob", "left"].includes(p.stage))
            .map((p: any) => `${p.candidateId}:${p.projectId}`),
        );
        overdue = accepted.filter(
          (o: any) => !joined.has(`${o.candidateId}:${o.projectId}`),
        ).length;
      }
      postHire = { probationing, passed, failed, overdue };
    } catch (e: any) {
      console.error("[dashboard] postHire 统计失败, 给 0:", e?.message || e);
    }

    return NextResponse.json({
      ok: true,
      source: "db",
      meta: { assessmentCount },
      postHire,
      todayStats: {
        candidateCount,
        newToday,
        highScoreCount: boundedHighScore,
      },
      recentCandidates,
      recentActivities,
    });
  } catch (err) {
    // 数据库挂了不阻塞首页 — 返 mock
    console.error("[dashboard] prisma error, fallback to mock:", err);
    return NextResponse.json({
      ok: true,
      source: "mock",
      ...mockDashboard(),
      postHire: { probationing: 0, passed: 0, failed: 0, overdue: 0 },
    });
  }
}
