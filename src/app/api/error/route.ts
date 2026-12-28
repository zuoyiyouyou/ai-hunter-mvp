// AI Hunter · 客户端错误上报端点 (B1 v0.8.5)
// POST /api/error
//   body: { message, stack?, level?, url?, userAgent? }
//   resp: { ok, id }
//
// 设计: 客户端 (error.tsx, 全局 onerror 等) catch 错时 fetch 这端点
//   鉴权: 走 cookie session (跟其他 API 一致), 没登录也能报 (匿名)
//   限速: 60 req/min/IP (防止误循环刷错)
//   写 ErrorLog + 错误聚合后推飞书

import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/admin-auth";
import { trackError } from "@/lib/error-tracker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 简单 IP 限速
const RATE_LIMIT_WINDOW = 60_000;
const RATE_LIMIT_MAX = 60;
const ipBuckets = new Map<string, number[]>();

function checkRate(ip: string): boolean {
  const now = Date.now();
  const arr = ipBuckets.get(ip) || [];
  const fresh = arr.filter((t) => now - t < RATE_LIMIT_WINDOW);
  if (fresh.length >= RATE_LIMIT_MAX) {
    ipBuckets.set(ip, fresh);
    return false;
  }
  fresh.push(now);
  ipBuckets.set(ip, fresh);
  return true;
}

export async function POST(req: NextRequest) {
  // IP (从 x-forwarded-for 或 fallback)
  const ip =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "anonymous";

  if (!checkRate(ip)) {
    return new Response(
      JSON.stringify({ ok: false, error: "rate_limited" }),
      { status: 429, headers: { "Content-Type": "application/json" } }
    );
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return new Response(
      JSON.stringify({ ok: false, error: "invalid_json" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  const message = (body?.message || "").toString().slice(0, 500);
  const stack = body?.stack?.toString().slice(0, 4000) || undefined;
  const level = body?.level === "warn" || body?.level === "info" ? body.level : "error";
  const url = body?.url?.toString().slice(0, 500) || req.headers.get("referer") || req.url;
  const userAgent = body?.userAgent?.toString().slice(0, 500) || req.headers.get("user-agent") || undefined;

  if (!message) {
    return new Response(
      JSON.stringify({ ok: false, error: "missing_message" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  // 拿 userId (可选, 没登录也能报)
  let userId: string | undefined;
  try {
    const session = getSession(req);
    if (!session) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });
    userId = session?.id;
  } catch {
    // 匿名上报, OK
  }

  // 写库 + 飞书告警 (trackError 内部聚合 + 推飞书)
  await trackError(message, {
    source: "client",
    level,
    userId,
    url,
    userAgent,
    // stack: client 端 console.error 不传 stack (TrackErrorOptions 没这字段)
  });

  return new Response(
    JSON.stringify({ ok: true }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
}
