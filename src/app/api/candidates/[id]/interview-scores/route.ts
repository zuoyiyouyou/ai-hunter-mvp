// AI Hunter · 面试分项评分 API
//
// GET  /api/candidates/[id]/interview-scores
//   → { ok: true, scores: [...] }  (按 interviewedAt 倒序, 最近的面试在前)
//
// POST /api/candidates/[id]/interview-scores
//   body: {
//     collaboration?, resilience?, innovation?, cultureFit?,   // 0-100 整数或 null
//     round?, interviewer?, interviewedAt?, projectId?, note    // note 必填
//   }
//   → { ok: true, score: {...} }
//
// 为什么这层只做读写、不放业务:
//   画像是"读这些分怎么汇总成 0.95 强度证据"的地方, 汇总规则要能被画像侧单独演进
//   (阈值/权重会反复调), 一旦写进 route, 每次调参都得改 HTTP 层并回归接口。
//   这里只负责: 鉴权 → 校验 → 落库 → 原样返回。
//
// 鉴权严格复用项目既有 withAuth (advisor 及以上), 不另造封装:
//   候选人数据是 workspace 内可见的, 与同目录 /export /ocr 保持一致的口径。

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/with-auth";
import { apiError, handleApiError } from "@/lib/api-errors";
import { getOrGenTraceId } from "@/lib/trace-id";
import { validateInterviewScoreInput, decideOnDuplicateRound } from "@/lib/interview-score";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 从 pathname 取 candidateId。
 *
 * 项目既有的候选子路由 (export / ocr / export-feishu) 都是这么取 id 的:
 * withAuth 的 handler 签名只有 (req, user), 拿不到 Next 的第二个 params 参数,
 * 所以统一用正则从 URL 取。这里保持一致, 避免同一个目录两种取参风格。
 */
function readCandidateId(req: NextRequest): string | null {
  const m = req.nextUrl.pathname.match(/\/api\/candidates\/([^/]+)\/interview-scores/);
  return m ? m[1] : null;
}

export const GET = withAuth(async (req: NextRequest, _user) => {
  const traceId = getOrGenTraceId(req);
  const candidateId = readCandidateId(req);
  if (!candidateId) {
    return apiError("validation_error", "missing_candidateId", "缺少候选人 id", 400, undefined, traceId);
  }

  try {
    // 先确认候选人存在: 否则空数组会被前端误读成"这人没面过", 而不是"id 错了"
    const candidate = await prisma.candidate.findUnique({
      where: { id: candidateId },
      select: { id: true },
    });
    if (!candidate) {
      return apiError("not_found_error", "candidate_not_found", `候选人 ${candidateId} 不存在`, 404, undefined, traceId);
    }

    const scores = await prisma.interviewScore.findMany({
      where: { candidateId },
      // 倒序: 画像侧取"最近一轮"时直接拿第一条, 不用再排序
      orderBy: [{ interviewedAt: "desc" }, { createdAt: "desc" }],
    });

    return NextResponse.json({ ok: true, candidateId, count: scores.length, scores });
  } catch (e) {
    return handleApiError(e, "candidates/interview-scores.GET", "db_failed", traceId);
  }
});

export const POST = withAuth(async (req: NextRequest, user) => {
  const traceId = getOrGenTraceId(req);
  const candidateId = readCandidateId(req);
  if (!candidateId) {
    return apiError("validation_error", "missing_candidateId", "缺少候选人 id", 400, undefined, traceId);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError("validation_error", "invalid_json", "请求体不是合法 JSON", 400, undefined, traceId);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return apiError("validation_error", "invalid_request", "请求体必须是 JSON 对象", 400, undefined, traceId);
  }

  // 校验逻辑在 src/lib/interview-score.ts (纯函数, 可单测), 这里只搬结果
  const validated = validateInterviewScoreInput(body as Record<string, unknown>);
  if (!validated.ok) {
    return apiError(
      "validation_error",
      "invalid_request",
      validated.message,
      400,
      { field: validated.field },
      traceId
    );
  }

  try {
    const candidate = await prisma.candidate.findUnique({
      where: { id: candidateId },
      select: { id: true },
    });
    if (!candidate) {
      return apiError("not_found_error", "candidate_not_found", `候选人 ${candidateId} 不存在`, 404, undefined, traceId);
    }

    const v = validated.value;

    // 2026-11-30 第三十七轮: 同一候选人同一轮只保留一条评分。
    //
    // 起因: 面试官录完一版发现打错了, 又录一遍 —— 两条都在, 画像取"轮次最高/时间最新"
    // 那条, 看起来没问题, 但历史列表里会出现两条同轮评分, 面试官自己也分不清哪条是真。
    // 直接在服务端静默覆盖也不行: 另一位面试官刚录完同一轮, 后来的会把人家的判断冲掉。
    // 折中: 已有同轮评分时返回 409 并带上已有那条的摘要, 前端让用户明确点"覆盖"再提交
    // (body.overwrite === true)。默认不覆盖, 保证"不会因为误点而丢数据"。
    const overwrite = (body as Record<string, unknown>).overwrite === true;
    const dup = await prisma.interviewScore.findFirst({
      where: { candidateId, round: v.round },
      orderBy: { createdAt: "desc" },
      select: { id: true, interviewer: true, interviewedAt: true, createdAt: true, note: true },
    });
    const decision = decideOnDuplicateRound(dup, v.round, overwrite);
    if (decision.action === "conflict") {
      return NextResponse.json(
        {
          ok: false,
          error: "duplicate_round",
          message: decision.message,
          existing: dup ? { ...dup, note: dup.note.slice(0, 60) } : null,
          traceId,
        },
        { status: 409 }
      );
    }

    const data = {
      projectId: v.projectId,
      round: v.round,
      interviewer: v.interviewer,
      interviewedAt: v.interviewedAt ?? new Date(),
      collaboration: v.collaboration,
      resilience: v.resilience,
      innovation: v.innovation,
      cultureFit: v.cultureFit,
      note: v.note,
    };

    if (decision.action === "overwrite") {
      // 覆盖: 更新原记录而不是新建, 保持历史列表一人一轮一行
      const updated = await prisma.interviewScore.update({ where: { id: decision.id }, data });
      console.log(
        `[candidates/interview-scores.POST] traceId=${traceId} userId=${user.id} candidateId=${candidateId} overwrite scoreId=${updated.id} round=${v.round}`
      );
      return NextResponse.json({ ok: true, score: updated, overwritten: true });
    }

    const score = await prisma.interviewScore.create({
      data: {
        candidateId,
        ...data,
      },
    });

    // 记录操作人: 评分是人的判断, 出问题时要知道是谁录的。用日志而非加密钥字段,
    // 因为 schema 里没打算给这张表加 createdBy 外键 (评分人已由 interviewer 表达)。
    console.log(`[candidates/interview-scores.POST] traceId=${traceId} userId=${user.id} candidateId=${candidateId} scoreId=${score.id}`);

    return NextResponse.json({ ok: true, score }, { status: 201 });
  } catch (e) {
    return handleApiError(e, "candidates/interview-scores.POST", "persist_failed", traceId);
  }
});
