// AI Hunter · Admin API: Deploy 自动化 (M2-8)
// 文件: src/app/api/admin/deploy/route.ts
//
// GET /api/admin/deploy
//   返 deploy 状态 (buildId / git / db / env)
//
// POST /api/admin/deploy
//   body: { action: "plan" | "execute" | "rollback" | "status", version?, url?, md5?, mode? }
//   plan: 检查前置条件
//   execute: 真 deploy (需要 url + md5)
//   rollback: 回滚
//   status: 等价 GET

import { NextRequest } from "next/server";
import { deployManager } from "@/lib/platform/deploy";
import { requireAdmin, AuthError, authErrorResponse } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) {
      return new Response(JSON.stringify(r.body), {
        status: r.status,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw e;
  }

  try {
    const status = await deployManager.getStatus();
    return new Response(
      JSON.stringify({ ok: true, status }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  } catch (e) {
    console.error("[api/admin/deploy GET]", e);
    return new Response(
      JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e) }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) {
      return new Response(JSON.stringify(r.body), {
        status: r.status,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw e;
  }

  let body: {
    action?: string;
    version?: string;
    url?: string;
    md5?: string;
    mode?: "rebuild" | "incremental";
  } = {};
  try {
    const text = await req.text();
    if (text) body = JSON.parse(text);
  } catch {
    body = {};
  }

  const action = body.action || "status";

  try {
    if (action === "plan") {
      const version = body.version || "unknown";
      const plan = await deployManager.plan(version);
      return new Response(
        JSON.stringify({ ok: plan.ready, plan }),
        {
          status: plan.ready ? 200 : 422,
          headers: { "Content-Type": "application/json" },
        }
      );
    }
    if (action === "execute") {
      const version = body.version || "";
      const url = body.url || "";
      const md5 = body.md5 || "";
      const mode = body.mode || "rebuild";
      if (!version || !url || !md5) {
        return new Response(
          JSON.stringify({ ok: false, error: "execute 需要 version, url, md5" }),
          { status: 400, headers: { "Content-Type": "application/json" } }
        );
      }
      const r = await deployManager.execute(version, url, md5, mode);
      return new Response(
        JSON.stringify({ ok: r.ok, result: r }),
        {
          status: r.ok ? 200 : 500,
          headers: { "Content-Type": "application/json" },
        }
      );
    }
    if (action === "rollback") {
      const version = body.version || "";
      if (!version) {
        return new Response(
          JSON.stringify({ ok: false, error: "rollback 需要 version" }),
          { status: 400, headers: { "Content-Type": "application/json" } }
        );
      }
      const r = await deployManager.rollback(version);
      return new Response(
        JSON.stringify({ ok: r.ok, result: r }),
        {
          status: r.ok ? 200 : 422,
          headers: { "Content-Type": "application/json" },
        }
      );
    }
    if (action === "status") {
      const status = await deployManager.getStatus();
      return new Response(
        JSON.stringify({ ok: true, status }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response(
      JSON.stringify({ ok: false, error: `unknown action: ${action}` }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  } catch (e) {
    console.error("[api/admin/deploy POST]", e);
    return new Response(
      JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e) }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
}
