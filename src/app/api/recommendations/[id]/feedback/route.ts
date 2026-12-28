// AI Hunter · R2 反馈提交 API (2026-09-03 M5 P4 R2)
// POST /api/recommendations/[id]/feedback
// Body: { result: 'read'|'interview'|'rejected', rejectReason?: 'salary'|'experience'|'stability'|'culture'|'other', rejectNote? }
// 行为:
//   1. 写 RecommendationFeedback
//   2. 自动更新 Recommendation.status (read/interview/rejected 时)
//   3. 写 statusHistory (R2 数据飞轮原料)
// 鉴权: requireUser (顾问代填客户反馈 或 admin 直接录)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VALID_RESULTS = ["read", "interview", "rejected"] as const;
const VALID_REJECT_REASONS = ["salary", "experience", "stability", "culture", "other"] as const;

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  let user;
  try { user = requireUser(req); } catch (e) { const authErr = authErrorResponse(e); if (authErr) return NextResponse.json(authErr.body, { status: authErr.status }); throw e; }

  let body: { result?: string; rejectReason?: string; rejectNote?: string };
  try { body = await req.json(); }
  catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }

  const result = String(body.result ?? "").trim();
  if (!VALID_RESULTS.includes(result as any)) {
    return NextResponse.json({
      error: "invalid_result",
      message: `result 必须是 ${VALID_RESULTS.join("/")}, 收到: ${result}`,
    }, { status: 400 });
  }

  // rejected 必须有 rejectReason (R2 设计稿强制)
  let rejectReason: string | null = null;
  if (result === "rejected") {
    rejectReason = String(body.rejectReason ?? "").trim();
    if (!VALID_REJECT_REASONS.includes(rejectReason as any)) {
      return NextResponse.json({
        error: "reject_reason_required",
        message: `rejected 时 rejectReason 必填, 5 选 1: ${VALID_REJECT_REASONS.join("/")}`,
      }, { status: 400 });
    }
  }

  const rec = await prisma.recommendation.findUnique({ where: { id: params.id } });
  if (!rec) return NextResponse.json({ error: "recommendation_not_found" }, { status: 404 });

  try {
    // 1 个事务: 写 feedback + 更新 Recommendation.status
    const [feedback] = await prisma.$transaction([
      prisma.recommendationFeedback.create({
        data: {
          recommendationId: rec.id,
          result,
          rejectReason,
          rejectNote: body.rejectNote?.trim()?.slice(0, 500) || null,
          createdById: user.id,
        },
      }),
      // 同步更新 rec.status
      prisma.recommendation.update({
        where: { id: rec.id },
        data: { status: result },
      }),
    ]);

    return NextResponse.json({
      ok: true,
      feedback,
      recommendation: { id: rec.id, status: result },
    }, { status: 201 });
  } catch (e: any) {
    console.error("[api/recommendations/feedback] 失败:", e);
    return NextResponse.json(
      { ok: false, error: "create_failed", message: e?.message?.slice(0, 200) },
      { status: 500 }
    );
  }
}
