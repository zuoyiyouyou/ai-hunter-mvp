// AI Hunter · 候选人悬浮预览 API (2026-12-29, 品聘借鉴)
//
// GET /api/candidates/[id]/hover
//   → 鼠标悬浮候选人姓名时右侧滑出详情面板用的数据 (精简, 不含简历原文)
//
// 与 GET /api/candidates/[id] 的区别:
//   - 那个接口给 /fcg-recommend/new 预填简历原文用 (返回 rawResumeText)
//   - 本接口给滑出面板用: 基本信息 + 当前职位/薪资 + 教育 + 工作经历 (4 段) +
//     参与项目 (5 个) + 最近沟通 (5 条) + 拥有者; 不返回简历原文 (体量小, 悬停即取)
//
// 鉴权: 登录用户; 2026-12-31 与详情页同口径 —— 候选人按 workspace 隔离, 全员可读,
//   跨 workspace 一律 404 (不泄漏存在性)。

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { parseStringList } from "@/lib/ingest-fields";
import { PROJECT_STAGE_LABEL, COMM_TYPE_LABEL, CANDIDATE_STATUS_LABEL, labelOf } from "@/lib/labels";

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

  // 2026-12-31: 悬停预览与详情页同口径 —— 候选人按 workspace 隔离, 不再按 owner 过滤
  const hoverWs = await resolveDefaultWorkspaceId();
  const where = { id: params.id, workspaceId: hoverWs };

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
          take: 4,
          select: { company: true, position: true, startDate: true, endDate: true, isCurrent: true },
        },
        projects: {
          orderBy: [{ updatedAt: "desc" }],
          take: 5,
          select: {
            stage: true,
            outcome: true,
            project: { select: { id: true, title: true, client: { select: { name: true } } } },
          },
        },
        communications: {
          orderBy: { occurredAt: "desc" },
          take: 5,
          select: { type: true, subject: true, content: true, occurredAt: true },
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
    const comms = c.communications || [];
    const lastComm = comms[0]?.occurredAt || null;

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
        statusLabel: c.status ? labelOf(CANDIDATE_STATUS_LABEL, c.status) : null,
        candidateType: c.candidateType || null,
        tags: parseStringList(c.tags),
        skills: parseStringList(c.skills).slice(0, 10),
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
        communications: comms.map((m: any) => ({
          type: m.type || "",
          typeLabel: labelOf(COMM_TYPE_LABEL, m.type || ""),
          subject: (m.subject || "").slice(0, 80),
          snippet: (m.content || "").replace(/\s+/g, " ").trim().slice(0, 120),
          occurredAt: m.occurredAt ? new Date(m.occurredAt).toISOString() : null,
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
