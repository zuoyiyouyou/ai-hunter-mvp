// AI Hunter · 小有 chat 历史 API (v0.8.3 新增, 配合 DB 持久化)
// GET  /api/xiaoyou/history?sessionKey=...  → 返历史消息列表
// POST /api/xiaoyou/history  body: { sessionKey, action: "clear" } → 清空历史
//
// 设计: web 端初次打开小有 chat 面板时 GET 一次拉历史; 用户点"新对话"时 POST clear

import { NextRequest, NextResponse } from "next/server";
import { xiaoyouGetHistory, xiaoyouClearHistory } from "@/lib/xiaoyou/agent";
import { getSession } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  let session;
  try {
    session = getSession(req);
    if (!session) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });
  } catch (e: any) {
    return new Response(
      JSON.stringify({ error: "unauthorized", message: e?.message || "未登录" }),
      { status: 401, headers: { "Content-Type": "application/json" } }
    );
  }

  const url = new URL(req.url);
  const candidateId = url.searchParams.get("candidateId") || "";
  const projectId = url.searchParams.get("projectId") || "";

  // sessionKey 跟 chat/route.ts 一致: ${userId}:${candidateId || projectId || general}
  const sessionKey = `${session.id}:${candidateId || projectId || "general"}`;

  try {
    const history = await xiaoyouGetHistory(sessionKey);
    return new Response(
      JSON.stringify({ sessionKey, messages: history }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  } catch (e: any) {
    return new Response(
      JSON.stringify({ error: "history_failed", message: e?.message || "unknown" }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
}

export async function POST(req: NextRequest) {
  let session;
  try {
    session = getSession(req);
    if (!session) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });
  } catch (e: any) {
    return new Response(
      JSON.stringify({ error: "unauthorized", message: e?.message || "未登录" }),
      { status: 401, headers: { "Content-Type": "application/json" } }
    );
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return new Response(
      JSON.stringify({ error: "invalid_json", message: "请求体不是合法 JSON" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  const action = body?.action || "";
  const candidateId = body?.candidateId || "";
  const projectId = body?.projectId || "";

  if (action !== "clear") {
    return new Response(
      JSON.stringify({ error: "invalid_action", message: "仅支持 action=clear" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  const sessionKey = `${session.id}:${candidateId || projectId || "general"}`;

  try {
    await xiaoyouClearHistory(sessionKey);
    return new Response(
      JSON.stringify({ ok: true, sessionKey, cleared: true }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  } catch (e: any) {
    return new Response(
      JSON.stringify({ error: "clear_failed", message: e?.message || "unknown" }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
}
