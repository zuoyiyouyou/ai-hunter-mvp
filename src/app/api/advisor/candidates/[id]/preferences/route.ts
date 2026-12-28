// AI Hunter · 候选人偏好 API (2026-12-10)
//
// GET    /api/advisor/candidates/[id]/preferences
//   → 列出该候选人已录的偏好
// POST   /api/advisor/candidates/[id]/preferences
//   → upsert 偏好 (顾问确认后落库)
// DELETE /api/advisor/candidates/[id]/preferences?dimension=xxx
//   → 删掉某一条
//
// 写入校验走 src/lib/preference-schema.ts (纯函数):
//   - 维度白名单 (禁年龄/性别/婚育/籍贯/院校出身等)
//   - 置信度门槛 (AI 来源低于门槛不落库; 顾问手填 source=manual 直接过)
//   - 按 (candidateId, dimension) upsert, 重复提交不会堆行

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireNonAdmin, authErrorResponse } from "@/lib/admin-auth";
import {
  isAllowedDimension,
  PREFERENCE_DIMENSION_LABELS,
  type PreferenceDimension,
} from "@/lib/preference-schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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

  const rows = await (prisma as any).candidatePreference.findMany({
    where: { candidateId: params.id },
    orderBy: { dimension: "asc" },
  });
  return NextResponse.json({
    ok: true,
    preferences: rows.map((r: any) => ({
      ...r,
      label: PREFERENCE_DIMENSION_LABELS[r.dimension as PreferenceDimension] ?? r.dimension,
    })),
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

  const list = Array.isArray(body?.preferences) ? body.preferences : [];
  if (!list.length) {
    return NextResponse.json({ error: "empty_preferences", message: "preferences 不能为空" }, { status: 400 });
  }

  const written: any[] = [];
  const rejected: { reason: string; dimension?: string }[] = [];

  for (const raw of list) {
    const dimension = raw?.dimension;
    if (!isAllowedDimension(dimension)) {
      rejected.push({ reason: "dimension_not_allowed", dimension: typeof dimension === "string" ? dimension : undefined });
      continue;
    }
    const value = typeof raw?.value === "string" ? raw.value.replace(/\s+/g, " ").trim() : "";
    if (!value) {
      rejected.push({ reason: "empty_value", dimension });
      continue;
    }
    const source = raw?.source === "manual" ? "manual" : "ai";
    let confidence = Number(raw?.confidence);
    if (!Number.isFinite(confidence)) confidence = source === "manual" ? 1 : 0;
    confidence = Math.min(1, Math.max(0, confidence));
    // 顾问手填不过门槛; AI 来源低于 0.6 不落库 (照搬 stage-advisor 口径)
    if (source !== "manual" && confidence < 0.6) {
      rejected.push({ reason: "low_confidence", dimension });
      continue;
    }
    const evidence = typeof raw?.evidence === "string" ? raw.evidence.replace(/\s+/g, " ").trim().slice(0, 300) : null;
    const sourceCommunicationId =
      typeof raw?.sourceCommunicationId === "string" && raw.sourceCommunicationId.trim()
        ? raw.sourceCommunicationId.trim()
        : null;

    // sourceCommunicationId 必须真实存在 (防脏引用)
    let commId: string | null = null;
    if (sourceCommunicationId) {
      const comm = await (prisma as any).communication.findUnique({
        where: { id: sourceCommunicationId },
        select: { id: true, candidateId: true },
      });
      if (!comm || comm.candidateId !== params.id) {
        rejected.push({ reason: "invalid_source_communication", dimension });
        continue;
      }
      commId = comm.id;
    }

    const row = await (prisma as any).candidatePreference.upsert({
      where: { candidateId_dimension: { candidateId: params.id, dimension } },
      create: {
        candidateId: params.id,
        dimension,
        value: value.slice(0, 200),
        confidence,
        evidence,
        sourceCommunicationId: commId,
        source,
      },
      update: {
        value: value.slice(0, 200),
        confidence,
        evidence,
        sourceCommunicationId: commId,
        source,
      },
    });
    written.push(row);
  }

  return NextResponse.json({ ok: true, written: written.length, preferences: written, rejected });
}

export async function DELETE(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    await requireNonAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const dimension = req.nextUrl.searchParams.get("dimension");
  if (!isAllowedDimension(dimension)) {
    return NextResponse.json({ error: "invalid_dimension", message: "dimension 不在白名单内" }, { status: 400 });
  }
  const r = await (prisma as any).candidatePreference.deleteMany({
    where: { candidateId: params.id, dimension },
  });
  return NextResponse.json({ ok: true, deleted: r.count });
}
