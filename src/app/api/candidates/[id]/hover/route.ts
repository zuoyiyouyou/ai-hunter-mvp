// AI Hunter · 候选人悬浮预览 API (2026-12-29, 品聘借鉴)
//
// GET /api/candidates/[id]/hover
//   → 候选人列表鼠标悬浮在姓名上时弹出的「候选人详情预览」数据 (精简字段, 不含简历原文)
//
// 与 GET /api/candidates/[id] 的区别:
//   - 那个接口给 /fcg-recommend/new 预填简历原文用 (返回 rawResumeText)
//   - 本接口给悬停卡片用: 基本信息 + 当前职位/薪资 + 教育 + 最近 2 段工作经历 +
//     参与的项目/阶段 + 最近联系时间 + 拥有者, 不返回简历原文 (体量小, 悬停即取)
//
// 鉴权: 登录用户; 与详情页同一隐私口径: admin/finance 看全部, 其余按 getScopedUserIds
//   (ownerId 范围), 范围外一律 404 (不泄漏存在性)。

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse, getScopedUserIds } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { parseStringList } from "@/lib/ingest-fields";
import { PROJECT_STAGE_LABEL, labelOf } from "@/lib/labels";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteParams {
  params: Promise<{ id: string }>;
}

function fmtPeriod(startDate?: string | null, endDate?: string | null, isCurrent?: boolean): string {
  const s = (startDate || "").trim();
  const e = isCurrent ? "至今" : (endDate || "").trim();
  if (!s && !e) return "";
  if (s && e) return `${s} - ${e}`;
  return s || e;
}

export async function GET(req: NextRequest, props: RouteParams) {
  const params = await props.params;

  let me;
  try {
    me = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const scopedIds = await getScopedUserIds(me.id);
  const where: { id: string; ownerId?: { in: string[] } } = { id: params.id };
  if (scopedIds) where.ownerId = { in: scopedIds };

  try {
    const c = await prisma.candidate.findFirst({
      where,
      select: {
        id: true,
        name: true,
        gender: true,
        age: true,
        phone: true,
        email: true,
        location: true,
        currentCompany: true,
        currentPosition: true,
        currentLevel: true,
        currentSalary: true,
        expectedSalary: true,
        totalWorkYears: true,
        status: true,
        tags: true,
        candidateType: true,
        skills: true,
        owner: { select: { name: true } },
        educations: {
          orderBy: [{ order: "asc" }],
          take: 1,
          select: { school: true, major: true, degree: true, schoolTier: true },
        },
        workExperiencesV2: {
          orderBy: [{ order: "asc" }],
          take: 2,
          select: { company: true, position: true, startDate: true, endDate: true, isCurrent: true },
        },
        projects: {
          orderBy: [{ updatedAt: "desc" }],
          take: 3,
          select: {
            stage: true,
            outcome: true,
            project: { select: { id: true, title: true, client: { select: { name: true } } } },
          },
        },
        communications: {
          orderBy: { occurredAt: "desc" },
          take: 1,
          select: { occurredAt: true, type: true },
        },
        _count: { select: { communications: true, fcgRecommendReports: true } },
      },
    });

    if (!c) {
      return NextResponse.json(
        { ok: false, error: "candidate_not_found", message: "候选人不存在或无权限查看" },
        { status: 404 },
      );
    }

    const edu = c.educations?.[0] || null;
    const lastComm = c.communications?.[0]?.occurredAt || null;

    return NextResponse.json({
      ok: true,
      candidate: {
        id: c.id,
        name: c.name,
        gender: c.gender || null,
        age: c.age ?? null,
        phone: c.phone || null,
        email: c.email || null,
        location: c.location || null,
        currentCompany: c.currentCompany || null,
        currentPosition: c.currentPosition || null,
        currentLevel: c.currentLevel || null,
        currentSalary: c.currentSalary ?? null,
        expectedSalary: c.expectedSalary ?? null,
        totalWorkYears: c.totalWorkYears ?? null,
        status: c.status || null,
        candidateType: c.candidateType || null,
        tags: parseStringList(c.tags),
        skills: parseStringList(c.skills).slice(0, 8),
        ownerName: c.owner?.name || null,
        education: edu
          ? { school: edu.school || "", major: edu.major || "", degree: edu.degree || "", schoolTier: edu.schoolTier || "" }
          : null,
        work: (c.workExperiencesV2 || []).map((w: any) => ({
          company: w.company || "",
          position: w.position || "",
          period: fmtPeriod(w.startDate, w.endDate, w.isCurrent),
          isCurrent: !!w.isCurrent,
        })),
        projects: (c.projects || []).map((p: any) => ({
          id: p.project?.id || "",
          title: p.project?.title || "",
          clientName: p.project?.client?.name || "",
          stage: p.stage || "",
          stageLabel: labelOf(PROJECT_STAGE_LABEL, p.stage || ""),
        })),
        lastContact: lastComm ? new Date(lastComm).toISOString() : null,
        commCount: c._count?.communications ?? 0,
        reportCount: c._count?.fcgRecommendReports ?? 0,
      },
    });
  } catch (e: any) {
    console.error("[api/candidates/[id]/hover GET] error:", e);
    return NextResponse.json(
      { ok: false, error: "fetch_failed", message: e?.message || "查询失败" },
      { status: 500 },
    );
  }
}
