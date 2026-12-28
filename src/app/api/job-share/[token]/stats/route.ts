// AI Hunter · T3.4 朋友圈招聘分享链接 (D1 #12)
// /api/job-share/[token]/stats
//
// GET  — HR/顾问查统计 (admin 鉴权)
//   返回: { ok, share: { clickCount, applyCount, applications: [...] } }
//
// POST — 候选人/前端埋点记录 view / apply 事件 (公开,无鉴权)
//   Body: { event: 'view' | 'apply' }
//   行为: 事件对应 clickCount / applyCount + 1
//   注意: 公开页 src/app/jobs/[token]/page.tsx 默认走 /api/jobs/[token] (GET) +
//         /api/jobs/[token]/apply (POST),这两条已自带计数+飞书通知。
//         POST stats 是**额外埋点入口**,给外部埋点/BI/未来 JobShareEvent 表使用。
//         公开页**不要**既调 /api/jobs/[token] 又调 POST stats event=view,会双倍计数。

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// ============== GET — 查统计 (admin) ==============

export async function GET(req: NextRequest, props: { params: Promise<{ token: string }> }) {
  const params = await props.params;
  // 1. 鉴权
  try {
    requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // 2. 查 share + 关联 applications
  const share = await prisma.jobShare.findUnique({
    where: { shareToken: params.token },
    include: {
      applications: { orderBy: { createdAt: "desc" } },
    },
  });

  if (!share) {
    return NextResponse.json(
      { error: "not_found", message: "链接不存在" },
      { status: 404 }
    );
  }

  return NextResponse.json({
    ok: true,
    share: {
      id: share.id,
      projectId: share.projectId,
      region: share.region,
      hideCompany: Boolean(share.hideCompany),
      hideAddress: Boolean(share.hideAddress),
      clickCount: share.clickCount,
      applyCount: share.applyCount,
      expiresAt: share.expiresAt,
      createdAt: share.createdAt,
      applications: share.applications.map((a: any) => ({
        id: a.id,
        candidateName: a.candidateName,
        candidatePhone: a.candidatePhone,
        candidateEmail: a.candidateEmail,
        message: a.message,
        createdAt: a.createdAt,
      })),
    },
  });
}

// ============== POST — 记录 view / apply 事件 (公开) ==============

export async function POST(req: NextRequest, props: { params: Promise<{ token: string }> }) {
  const params = await props.params;
  // 1. 解析 body
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "invalid_json", message: "请求体格式错误" },
      { status: 400 }
    );
  }

  const event = body?.event;
  if (event !== "view" && event !== "apply") {
    return NextResponse.json(
      { error: "invalid_event", message: "event 必须是 'view' 或 'apply'" },
      { status: 400 }
    );
  }

  // 2. 查 share (公开,只看存在 + 未过期,不返敏感字段)
  const share = await prisma.jobShare.findUnique({
    where: { shareToken: params.token },
    select: { id: true, expiresAt: true, clickCount: true, applyCount: true },
  });

  if (!share) {
    return NextResponse.json(
      { error: "not_found", message: "链接不存在" },
      { status: 404 }
    );
  }

  if (share.expiresAt && new Date(share.expiresAt) < new Date()) {
    return NextResponse.json(
      { error: "expired", message: "链接已过期" },
      { status: 410 }
    );
  }

  // 3. 累加计数 + 记录事件 (轻量,失败不影响主流程)
  try {
    if (event === "view") {
      await prisma.jobShare.update({
        where: { id: share.id },
        data: { clickCount: { increment: 1 } },
      });
    } else {
      // event === 'apply'
      await prisma.jobShare.update({
        where: { id: share.id },
        data: { applyCount: { increment: 1 } },
      });
    }
  } catch (e: any) {
    console.warn(`[job-share/[token]/stats] ${event} count update failed:`, e?.message);
    // 计数失败不阻塞,只 warn
  }

  // 4. 事件埋点日志 (后续可扩展到 JobShareEvent 表)
  console.log(
    `[job-share-stats] token=${params.token.slice(0, 8)}… event=${event} ` +
      `click=${share.clickCount + (event === "view" ? 1 : 0)} ` +
      `apply=${share.applyCount + (event === "apply" ? 1 : 0)}`
  );

  return NextResponse.json({
    ok: true,
    event,
    clickCount: share.clickCount + (event === "view" ? 1 : 0),
    applyCount: share.applyCount + (event === "apply" ? 1 : 0),
  });
}
