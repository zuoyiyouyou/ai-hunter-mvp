// AI Hunter · Admin 飞书账号绑定 (v0.7.57+)
// POST /api/admin/feishu-bind
//   body: { userId?, phone?, openId, feishuUserId? }
//   resp: { ok, user: { id, name, openId, feishuUserId } } | { error }
//
// 用途: HR 第一次用飞书给小有发消息时, admin 在后台把 openId 绑到 user
//
// 设计 (维护者 2026-07-28 拍板):
//   1. admin only (requireAdmin)
//   2. 简化 v1: 手动填 phone + openId 绑定 (扫码绑 v2)
//   3. 至少需要 userId 或 phone 其中一个 (定位 user)
//   4. openId 是飞书 user.open_id (HR 在飞书 → 飞书后台 → 用户详情 → open_id)
//   5. 同时写 feishuUserId (历史兼容, 跟 openId 语义相同)
//
// GET /api/admin/feishu-bind?userId=u-1
//   resp: { ok, user: { id, name, openId, feishuUserId, phone } }

import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin, AuthError, authErrorResponse } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// ============== POST: 绑定 / 更新 ==============

export async function POST(req: NextRequest) {
  let admin;
  try {
    admin = requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return new Response(JSON.stringify(r.body), { status: r.status, headers: { "Content-Type": "application/json" } });
    throw e;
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

  const userId = (body?.userId || "").trim();
  const phone = (body?.phone || "").trim();
  const openId = (body?.openId || "").trim();
  const feishuUserId = (body?.feishuUserId || "").trim() || openId; // 默认跟 openId 同值

  if (!userId && !phone) {
    return new Response(
      JSON.stringify({ error: "missing_locator", message: "userId 或 phone 必填其一" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }
  if (!openId) {
    return new Response(
      JSON.stringify({ error: "missing_openId", message: "openId 必填" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }
  // openId 飞书格式校验 (ou_xxx)
  if (!/^ou_[a-f0-9]+$/.test(openId) && openId.length < 8) {
    return new Response(
      JSON.stringify({ error: "invalid_openId", message: "openId 格式无效, 应为 ou_xxx (≥8 字符)" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  // 1. 定位 user
  let user;
  try {
    if (userId) {
      user = await prisma.user.findUnique({ where: { id: userId } });
    } else {
      user = await prisma.user.findUnique({ where: { phone } });
    }
  } catch (e: any) {
    return new Response(
      JSON.stringify({ error: "db_error", message: e?.message || "DB 查询失败" }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }

  if (!user) {
    return new Response(
      JSON.stringify({ error: "user_not_found", message: `找不到 user (userId=${userId}, phone=${phone})` }),
      { status: 404, headers: { "Content-Type": "application/json" } }
    );
  }

  // 2. 检查 openId 唯一性 (不能绑到别人)
  try {
    const existing = await prisma.user.findUnique({ where: { openId } });
    if (existing && existing.id !== user.id) {
      return new Response(
        JSON.stringify({
          error: "openId_conflict",
          message: `openId ${openId} 已绑给 user ${existing.id} (${existing.name})`,
        }),
        { status: 409, headers: { "Content-Type": "application/json" } }
      );
    }
  } catch (e: any) {
    return new Response(
      JSON.stringify({ error: "db_error", message: e?.message || "DB 查询失败" }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }

  // 3. 写 openId + feishuUserId
  try {
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: {
        openId,
        feishuUserId,
      },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        role: true,
        openId: true,
        feishuUserId: true,
        updatedAt: true,
      },
    });

    // 写 audit log
    try {
      await prisma.auditLog.create({
        data: {
          action: "feishu_bind",
          resourceType: "User",
          resourceId: user.id,
          workspaceId: user.workspaceId,
          method: "POST",
          path: "/api/admin/feishu-bind",
          statusCode: 200,
          metadata: JSON.stringify({
            adminId: admin.id,
            openId,
            feishuUserId,
            previousOpenId: user.openId,
            previousFeishuUserId: user.feishuUserId,
          }),
          createdAt: new Date(),
        },
      });
    } catch {
      // audit log 失败不阻断
    }

    return new Response(
      JSON.stringify({ ok: true, user: updated }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  } catch (e: any) {
    return new Response(
      JSON.stringify({ error: "db_error", message: e?.message || "DB 更新失败" }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
}

// ============== GET: 查询 / 列表 ==============

export async function GET(req: NextRequest) {
  try {
    requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return new Response(JSON.stringify(r.body), { status: r.status, headers: { "Content-Type": "application/json" } });
    throw e;
  }

  const url = new URL(req.url);
  const userId = url.searchParams.get("userId");
  const phone = url.searchParams.get("phone");
  const openIdQuery = url.searchParams.get("openId");

  try {
    if (userId) {
      const u = await prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true, name: true, email: true, phone: true, role: true,
          openId: true, feishuUserId: true, feishuUnionId: true,
          createdAt: true, updatedAt: true,
        },
      });
      if (!u) {
        return new Response(
          JSON.stringify({ error: "user_not_found" }),
          { status: 404, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({ ok: true, user: u }), {
        status: 200, headers: { "Content-Type": "application/json" },
      });
    }
    if (phone) {
      const u = await prisma.user.findUnique({
        where: { phone },
        select: {
          id: true, name: true, email: true, phone: true, role: true,
          openId: true, feishuUserId: true, feishuUnionId: true,
          createdAt: true, updatedAt: true,
        },
      });
      if (!u) {
        return new Response(
          JSON.stringify({ error: "user_not_found" }),
          { status: 404, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({ ok: true, user: u }), {
        status: 200, headers: { "Content-Type": "application/json" },
      });
    }
    if (openIdQuery) {
      const u = await prisma.user.findUnique({
        where: { openId: openIdQuery },
        select: {
          id: true, name: true, email: true, phone: true, role: true,
          openId: true, feishuUserId: true, feishuUnionId: true,
          createdAt: true, updatedAt: true,
        },
      });
      if (!u) {
        return new Response(
          JSON.stringify({ error: "user_not_found" }),
          { status: 404, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({ ok: true, user: u }), {
        status: 200, headers: { "Content-Type": "application/json" },
      });
    }
    // 列表: 返所有已绑 openId 的 user (admin 排查用)
    const list = await prisma.user.findMany({
      where: { OR: [{ openId: { not: null } }, { feishuUserId: { not: null } }] },
      select: {
        id: true, name: true, phone: true, role: true,
        openId: true, feishuUserId: true,
      },
      take: 100,
      orderBy: { updatedAt: "desc" },
    });
    return new Response(JSON.stringify({ ok: true, count: list.length, users: list }), {
      status: 200, headers: { "Content-Type": "application/json" },
    });
  } catch (e: any) {
    return new Response(
      JSON.stringify({ error: "db_error", message: e?.message || "DB 查询失败" }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
}

// ============== DELETE: 解绑 ==============

export async function DELETE(req: NextRequest) {
  let admin;
  try {
    admin = requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return new Response(JSON.stringify(r.body), { status: r.status, headers: { "Content-Type": "application/json" } });
    throw e;
  }

  const url = new URL(req.url);
  const userId = url.searchParams.get("userId");
  if (!userId) {
    return new Response(
      JSON.stringify({ error: "missing_userId" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  try {
    const before = await prisma.user.findUnique({ where: { id: userId } });
    if (!before) {
      return new Response(
        JSON.stringify({ error: "user_not_found" }),
        { status: 404, headers: { "Content-Type": "application/json" } }
      );
    }
    await prisma.user.update({
      where: { id: userId },
      data: { openId: null, feishuUserId: null },
    });
    // audit
    try {
      await prisma.auditLog.create({
        data: {
          action: "feishu_unbind",
          resourceType: "User",
          resourceId: userId,
          workspaceId: before.workspaceId,
          method: "DELETE",
          path: "/api/admin/feishu-bind",
          statusCode: 200,
          metadata: JSON.stringify({
            adminId: admin.id,
            previousOpenId: before.openId,
            previousFeishuUserId: before.feishuUserId,
          }),
          createdAt: new Date(),
        },
      });
    } catch {}

    return new Response(JSON.stringify({ ok: true, userId }), {
      status: 200, headers: { "Content-Type": "application/json" },
    });
  } catch (e: any) {
    return new Response(
      JSON.stringify({ error: "db_error", message: e?.message || "DB 操作失败" }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
}
