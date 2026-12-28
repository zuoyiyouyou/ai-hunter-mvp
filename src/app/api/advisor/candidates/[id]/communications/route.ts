// AI Hunter · 候选人沟通记录 API (2026-12-21)
//
// GET  /api/advisor/candidates/[id]/communications
//   → 最近 30 条沟通记录 (按发生时间倒序), 日期序列化为 ISO 字符串
// POST /api/advisor/candidates/[id]/communications
//   → 新增一条沟通记录 (顾问在详情页右栏「沟通记录」卡内录入)
//
// 写入校验:
//   - content 必填 (trim 后非空, 截断 ≤ 2000)
//   - type 白名单 call/message/email/meeting/wechat/other, 缺省 call
//   - subject 可选 (trim 后截断 ≤ 120, 空转 null)
//   - occurredAt 可选, 传了必须是有效日期, 缺省 now

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireNonAdmin, authErrorResponse } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_TYPES = ["call", "message", "email", "meeting", "wechat", "other"] as const;
const DEFAULT_TYPE = "call";
const MAX_SUBJECT = 120;
const MAX_CONTENT = 2000;

const COMM_SELECT = {
  id: true,
  type: true,
  subject: true,
  content: true,
  occurredAt: true,
  createdAt: true,
  // 2026-12-22 品聘借鉴: 沟通/备注 挂流程节点 (项目 + 阶段)
  projectId: true,
  stage: true,
  project: { select: { id: true, title: true } },
} as const;

function toIso(v: unknown): string {
  return v instanceof Date ? v.toISOString() : String(v ?? "");
}

function serializeCommunication(r: any) {
  return {
    id: r.id,
    type: r.type,
    subject: r.subject ?? null,
    content: r.content ?? "",
    occurredAt: toIso(r.occurredAt),
    createdAt: toIso(r.createdAt),
    projectId: r.projectId ?? null,
    projectTitle: r.project?.title ?? null,
    stage: r.stage ?? null,
  };
}

async function getCandidateOr404(id: string) {
  const c = await (prisma as any).candidate.findUnique({ where: { id }, select: { id: true } });
  return c;
}

export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    await requireNonAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const cand = await getCandidateOr404(params.id);
  if (!cand) {
    return NextResponse.json({ error: "not_found", message: "候选人不存在" }, { status: 404 });
  }

  const rows = await (prisma as any).communication.findMany({
    where: { candidateId: params.id },
    orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }],
    take: 30,
    select: COMM_SELECT,
  });

  return NextResponse.json({
    ok: true,
    communications: rows.map(serializeCommunication),
  });
}

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    await requireNonAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const cand = await getCandidateOr404(params.id);
  if (!cand) {
    return NextResponse.json({ error: "not_found", message: "候选人不存在" }, { status: 404 });
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体不是合法 JSON" }, { status: 400 });
  }

  // 内容必填 (trim 后非空)
  const rawContent = typeof body?.content === "string" ? body.content.trim() : "";
  if (!rawContent) {
    return NextResponse.json({ error: "missing_content", message: "沟通内容不能为空" }, { status: 400 });
  }
  const content = rawContent.slice(0, MAX_CONTENT);

  // 类型白名单, 缺省 call
  let type: string = DEFAULT_TYPE;
  const rawType = body?.type;
  if (rawType !== undefined && rawType !== null) {
    if (typeof rawType !== "string" || !(ALLOWED_TYPES as readonly string[]).includes(rawType)) {
      return NextResponse.json(
        { error: "invalid_type", message: `沟通类型必须是 ${ALLOWED_TYPES.join("/")} 之一` },
        { status: 400 },
      );
    }
    type = rawType;
  }

  // 主题可选, trim 后截断 ≤ 120, 空串落 null
  const subject =
    typeof body?.subject === "string" ? body.subject.trim().slice(0, MAX_SUBJECT) : "";

  // 发生时间可选, 传了必须是有效日期, 缺省 now
  let occurredAt = new Date();
  if (body?.occurredAt !== undefined && body?.occurredAt !== null) {
    const parsed = new Date(body.occurredAt);
    if (Number.isNaN(parsed.getTime())) {
      return NextResponse.json(
        { error: "invalid_occurred_at", message: "沟通时间不是有效日期" },
        { status: 400 },
      );
    }
    occurredAt = parsed;
  }

  // 2026-12-22 品聘借鉴: 可选关联项目 + 阶段
  //   projectId 必须是该候选人所在的项目 (projectCandidate 存在), 否则 400 invalid_project
  //   stage 未传时取该项目下候选人当前 stage
  let projectId: string | null = null;
  let stage: string | null = null;
  const rawProjectId = typeof body?.projectId === "string" ? body.projectId.trim() : "";
  if (rawProjectId) {
    const pc = await (prisma as any).projectCandidate.findFirst({
      where: { candidateId: params.id, projectId: rawProjectId },
      select: { stage: true },
    });
    if (!pc) {
      return NextResponse.json(
        { error: "invalid_project", message: "该项目不在此候选人的项目列表中" },
        { status: 400 },
      );
    }
    projectId = rawProjectId;
    const rawStage = typeof body?.stage === "string" ? body.stage.trim().slice(0, 30) : "";
    stage = rawStage || pc.stage || null;
  } else if (typeof body?.stage === "string" && body.stage.trim()) {
    stage = body.stage.trim().slice(0, 30);
  }

  const row = await (prisma as any).communication.create({
    data: {
      candidateId: params.id,
      type,
      subject: subject || null,
      content,
      occurredAt,
      projectId,
      stage,
    },
    select: COMM_SELECT,
  });

  return NextResponse.json({ ok: true, communication: serializeCommunication(row) }, { status: 201 });
}
