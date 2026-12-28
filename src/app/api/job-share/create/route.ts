// AI Hunter · T3.4 朋友圈招聘分享链接 (D1 #12)
// POST /api/job-share/create
//
// Body:
//   {
//     projectId:     string (required)
//     jdText:        string (required, ≤ 8000 字)
//     hideCompany?:  boolean (default true)
//     hideAddress?:  boolean (default true)
//     region?:       string  (例: "上海徐汇区")
//     expiresInDays?: number (default 30)
//   }
//
// Response: { ok: true, share: { id, shareToken, shareUrl, qrcodeDataUrl, ... } }
//
// 鉴权: advisor + leader (v0.7.28.1 改: 之前是 admin, 维护者反馈"权限是顾问和项目leader都有权限")
//       排除: admin (太宽) / boss (不实操发圈) / finance (不管招聘)
//
// 用法 (HR/顾问):
//   1. 调用 /api/jd/parse 拿到结构化 JD
//   2. 用户填脱敏设置 (hideCompany/hideAddress/region) + 过期时间
//   3. POST /api/job-share/create 拿到 shareUrl + qrcodeDataUrl
//   4. 复制链接发朋友圈 / 打印二维码贴线下

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { createJobShare } from "@/lib/job-share";
import { requireAdvisorOrLeader, authErrorResponse, getSession } from "@/lib/admin-auth";

export const runtime = "nodejs"; // 需要 qrcode (Node 库) + prisma
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  // 1. 鉴权
  try {
    await requireAdvisorOrLeader(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // 2. 解析 body
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "invalid_json", message: "请求体格式错误" },
      { status: 400 }
    );
  }

  const {
    projectId,
    jdText,
    hideCompany,
    hideAddress,
    region,
    expiresInDays,
  } = body;

  if (!projectId || typeof projectId !== "string") {
    return NextResponse.json(
      { error: "missing_projectId", message: "projectId 必填" },
      { status: 400 }
    );
  }
  if (!jdText || typeof jdText !== "string") {
    return NextResponse.json(
      { error: "missing_jdText", message: "jdText 必填" },
      { status: 400 }
    );
  }
  if (jdText.length > 8000) {
    return NextResponse.json(
      { error: "jdText_too_long", message: "jdText 不得超过 8000 字" },
      { status: 400 }
    );
  }

  // 3. 校验 projectId 存在 (跟 init-db seed 的 demo project 一致)
  const project = await prisma.project.findUnique({
    where: { id: projectId },
  });
  if (!project) {
    return NextResponse.json(
      { error: "project_not_found", message: `项目 ${projectId} 不存在` },
      { status: 404 }
    );
  }

  // 4. 拿当前 user (HR/顾问)
  // 2026-11-26 越权收口: 已在 requireAdvisorOrLeader 阶段验证过; 身份改从 HMAC session token 取
  //   (不再用可伪造的 x-user-id header)
  const userId_session = getSession(req);
  if (!userId_session) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });
  const userId = userId_session.id;

  // 5. 创建 share
  try {
    const share = await createJobShare(prisma, {
      projectId,
      jdText,
      hideCompany: hideCompany !== false, // 默认 true
      hideAddress: hideAddress !== false, // 默认 true
      region: region || null,
      expiresInDays: Number(expiresInDays) || 30,
      createdById: userId,
    });

    return NextResponse.json({ ok: true, share });
  } catch (e: any) {
    console.error("[job-share/create] error:", e);
    return NextResponse.json(
      { error: "create_failed", message: e?.message || "创建失败" },
      { status: 500 }
    );
  }
}
