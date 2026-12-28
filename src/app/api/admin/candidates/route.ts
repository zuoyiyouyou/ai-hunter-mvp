// AI Hunter · 候选人添加 API (v0.7.7 新增, v0.7.30.1 改权限)
// POST /api/admin/candidates
//   body: { name, phone?, email?, currentCompany?, currentPosition?, ownerId, totalWorkYears?, expectedSalary? }
// 用途: 顾问手动添加候选人 (对接外部简历/猎头推荐)
// 权限 v0.7.30.1 修:
//   - requireBusinessUser (advisor/leader/boss 都能, 排除 admin/finance)
//   - admin 只走后台管理, 不录业务数据
//
// 实现: 走 prisma Candidate.create, workspaceId = ws-demo-001 (跟 seed-mock 一致)

import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { NextRequest, NextResponse } from "next/server";
import { requireBusinessUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { withAudit } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";


// v0.7.33: withAudit 演示 -- 自动 audit POST 操作 (CREATE_CANDIDATE)
export const POST = withAudit(async (req: NextRequest) => {
  // v0.7.30.1: 录候选人是顾问核心工作, admin/finance 不做这事
  let actorId = "";
  try {
    const actor = await requireBusinessUser(req);
    actorId = actor?.id || "";
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体格式错误" }, { status: 400 });
  }

  const name = String(body.name || "").trim();
  if (!name) {
    return NextResponse.json({ error: "missing_name", message: "body.name 必填" }, { status: 400 });
  }

  // 2026-12-16: 未指定归属人时默认给当前登录用户 (原来硬编码 "u-1", 本地单用户安装包只有
  //   user-default-001 时会 400 invalid_owner; 生产默认录到当前登录账号也更符合语义)
  const ownerId = String(body.ownerId || "").trim() || actorId || "u-1";
  // 2026-12-11: 校验**真实用户表** (原来查 TEAM_MEMBERS 静态 mock 名单 ⇒ 真实用户会被误拒)
  const owner = await (prisma as any).user.findUnique({ where: { id: ownerId }, select: { id: true } });
  if (!owner) {
    return NextResponse.json({ error: "invalid_owner", message: `ownerId ${ownerId} 不是系统里的用户` }, { status: 400 });
  }

  // 2026-12-22 品聘借鉴: 人才类型 (resume 简历候选人 / cc 无简历候选人 / talent 优质人才)
  const CANDIDATE_TYPES = ["resume", "cc", "talent"];
  let candidateType = "resume";
  if (body.candidateType !== undefined && body.candidateType !== null && body.candidateType !== "") {
    const ct = String(body.candidateType).trim();
    if (!CANDIDATE_TYPES.includes(ct)) {
      return NextResponse.json({ error: "invalid_candidate_type", message: `candidateType 必须是 ${CANDIDATE_TYPES.join("/")} 之一` }, { status: 400 });
    }
    candidateType = ct;
  }

  try {
    const created = await (prisma as any).candidate.create({
      data: {
        workspaceId: (await resolveDefaultWorkspaceId()),
        name,
        email: body.email ? String(body.email).trim() : null,
        phone: body.phone ? String(body.phone).trim() : null,
        location: body.location ? String(body.location).trim() : null,
        currentCompany: body.currentCompany ? String(body.currentCompany).trim() : null,
        currentPosition: body.currentPosition ? String(body.currentPosition).trim() : null,
        currentLevel: body.currentLevel ? String(body.currentLevel).trim() : null,
        totalWorkYears: body.totalWorkYears != null ? Number(body.totalWorkYears) : null,
        expectedSalary: body.expectedSalary != null ? Number(body.expectedSalary) : null,
        skills: "[]",
        languages: "[]",
        certifications: "[]",
        industryExp: "[]",
        companyTierHistory: "[]",
        businessFocus: "[]",
        softSkillsSignals: "[]",
        potentialSignals: "[]",
        redFlagSignals: "[]",
        ownerId,
        candidateType,
      },
      select: { id: true, name: true, ownerId: true, currentCompany: true, currentPosition: true, candidateType: true, createdAt: true },
    });
    return NextResponse.json({ ok: true, candidate: created });
  } catch (e: any) {
    return NextResponse.json(
      { error: "create_failed", message: e?.message || String(e) },
      { status: 500 }
    );
  }
}, {
  action: "CREATE_CANDIDATE",
  resourceType: "candidate",
  resourceIdPath: ["candidate", "id"],
  captureNewValue: false, // 不记录 newValue 整个对象, 太长且包含敏感信息
});
