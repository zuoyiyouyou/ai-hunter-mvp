// AI Hunter · M5 P2: whoami 端点 (2026-09-01 鉴权加固, 维护者 8/28 报告预存问题修复)
//   GET /api/admin/whoami
//   - 强制显式凭证 (cookie/header/query); 跟其他 4 agent 端点一致走 withAuth
//   - 无凭证 401 (修预存 getSession 永久兜底 u-1 的 bug)
//   - 有凭证返 { user: {id, name, role}, explicit: true, fallback: false, cookies: {...} }
// 用法:
//   curl -b "ai-hunter-user-id=u-9" http://localhost:3000/api/admin/whoami
//   curl -H "X-User-Id: u-9" http://localhost:3000/api/admin/whoami
//   curl http://localhost:3000/api/admin/whoami  # 401

import { NextRequest, NextResponse } from "next/server";
import { withDualAuth } from "@/lib/with-auth";
import { getSession, hasExplicitCredentials } from "@/lib/admin-auth";
import { verifySession, COOKIE_NAMES } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withDualAuth(async (req: NextRequest, user) => {
  // 顺手报告一下 cookie/header 命中情况, 便于排错
  // 2026-11-26 越权收口: 生产环境只认 HMAC session token, 明文凭证仅 dev 可见
  const plainAllowed = process.env.NODE_ENV !== "production";
  const sessionUserId = verifySession(req.cookies.get(COOKIE_NAMES.session)?.value);
  const cookieId = plainAllowed ? (req.cookies.get("ai-hunter-user-id")?.value || null) : null;
  const headerId = plainAllowed ? (req.headers.get("x-user-id") || null) : null;
  const qId = plainAllowed
    ? (() => { try { return new URL(req.url).searchParams.get("userId"); } catch { return null; } })()
    : null;

  return NextResponse.json({
    ok: true,
    user: { id: user.id, name: user.name, role: user.role },
    // 2026-09-01 鉴权加固: 显示"是否真用显式凭证", 避免误认
    auth: {
      explicit: hasExplicitCredentials(req),
      source: sessionUserId ? "session" : cookieId ? "cookie" : headerId ? "header" : qId ? "query" : "fallback",
      sources: {
        cookie: cookieId,
        header: headerId,
        query: qId,
      },
    },
    _meta: {
      note: "2026-09-01 鉴权加固: explicit=false 表示走 getSession 兜底 (lh 端公网应一直 explicit=true)",
    },
  });
});
