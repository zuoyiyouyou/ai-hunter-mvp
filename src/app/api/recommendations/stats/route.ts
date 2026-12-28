// AI Hunter · R2 推荐反馈统计 API (2026-09-03 M5 P4 R2; 2026-12-28 报表优化项 6 加范围过滤)
// GET /api/recommendations/stats?projectId=&scope=all|team|mine
// 返: { ok, scope, funnel, rejectReasons, suggestions }
// 用途: 推荐统计页 (/reports/recommend) + 画像反哺规则 (R2 设计稿 v1 简版)
//
// 漏斗: sent → read → interview / rejected
// 拒绝原因分布: 5 类 (salary/experience/stability/culture/other)
// 画像反哺建议: 同一项目拒绝原因 Top1 占比 ≥ 50% + 样本 ≥ 3 → 建议画像修正
//
// 范围口径: 走 reports-scope (viewer 角色 → availableScopes → parseReportScope),
//   非全量时按 Recommendation.sentById 过滤; 拒绝原因分布经 recommendation 关系同步受范围与 projectId 约束。

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { buildReportViewer, parseReportScope, getReportScopeUserIds } from "@/lib/reports-scope";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SUGGESTIONS: Record<string, string> = {
  salary: "建议把薪资带宽上限下调, 或改挖低一档职级 (连续多人因 salary 被拒)",
  experience: "建议放宽经验年限要求 (连续多人因 experience 被拒)",
  stability: "建议提高「现任职满 3 年」权重 (连续多人因 stability 被拒)",
  culture: "建议软素质 (沟通/学习) 权重下调, 硬技能权重上调 (连续多人因 culture 被拒)",
  other: "建议人工 review 拒绝原因, 挖掘共性 (其他原因 Top1 集中)",
};

export async function GET(req: NextRequest) {
  let user;
  try { user = requireUser(req); } catch (e) { const authErr = authErrorResponse(e); if (authErr) return NextResponse.json(authErr.body, { status: authErr.status }); throw e; }

  // 查看人 + 范围口径 (与其它报表页一致: 不信任前端, 越权 scope 回落角色默认)
  const viewer = await buildReportViewer(user.id, {
    name: (user as any).name,
    role: (user as any).role,
  });
  if (!viewer) {
    return NextResponse.json({ error: "unauthorized", message: "未登录" }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const projectId = searchParams.get("projectId") || undefined;
  const scopeRaw = searchParams.get("scope");
  const scope = parseReportScope(viewer, scopeRaw);
  const userIds = await getReportScopeUserIds(viewer, scope);

  // 1) 漏斗: 按 status 计数 (workspace 隔离 + projectId + 范围人 id 过滤)
  const recWhere: any = {
    workspaceId: viewer.workspaceId,
    ...(projectId ? { projectId } : {}),
    ...(userIds ? { sentById: { in: userIds } } : {}),
  };
  const funnel = { sent: 0, read: 0, interview: 0, rejected: 0 };
  const grouped = await prisma.recommendation.groupBy({
    by: ["status"],
    where: recWhere,
    _count: { _all: true },
  });
  for (const g of grouped) {
    if (g.status in funnel) (funnel as any)[g.status] = g._count._all;
  }
  const total = Object.values(funnel).reduce((a, b) => a + b, 0);

  // 2) 拒绝原因分布 (按 feedback.rejectReason), 同步受 scope 与 projectId 约束
  const recRel: any = {};
  if (projectId) recRel.projectId = projectId;
  if (userIds) recRel.sentById = { in: userIds };
  const fbWhere: any = {
    result: "rejected",
    ...(Object.keys(recRel).length ? { recommendation: recRel } : {}),
  };
  const reasonGrouped = await prisma.recommendationFeedback.groupBy({
    by: ["rejectReason"],
    where: { ...fbWhere, rejectReason: { not: null } },
    _count: { _all: true },
  });
  const totalRejects = reasonGrouped.reduce((a, g) => a + g._count._all, 0);
  const rejectReasons = reasonGrouped
    .map((g) => ({
      reason: g.rejectReason!,
      count: g._count._all,
      percent: totalRejects > 0 ? Math.round((g._count._all / totalRejects) * 100) : 0,
    }))
    .sort((a, b) => b.count - a.count);

  // 3) 画像反哺建议: Top1 占比 ≥ 50% + 样本 ≥ 3
  const suggestions: { reason: string; count: number; percent: number; advice: string }[] = [];
  if (rejectReasons.length > 0) {
    const top = rejectReasons[0];
    if (top.percent >= 50 && top.count >= 3) {
      suggestions.push({
        reason: top.reason,
        count: top.count,
        percent: top.percent,
        advice: SUGGESTIONS[top.reason] ?? `Top1 原因: ${top.reason} (${top.percent}%), 建议人工 review`,
      });
    }
  }

  return NextResponse.json({
    ok: true,
    scope,
    funnel: { ...funnel, total },
    rejectReasons,
    suggestions,
  });
}
