// AI Hunter · 登出 API (v0.7.7.5)
// POST /api/auth/logout
//   200:  { ok: true }
//   清 2 个 cookie

import { NextResponse } from "next/server";
import { COOKIE_NAMES } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  const res = NextResponse.json({ ok: true });
  res.cookies.set(COOKIE_NAMES.userId, "", { path: "/", maxAge: 0 });
  res.cookies.set(COOKIE_NAMES.session, "", { path: "/", maxAge: 0 });
  return res;
}
