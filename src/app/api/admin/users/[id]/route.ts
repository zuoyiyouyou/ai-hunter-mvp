// AI Hunter · Admin User PATCH + DELETE API (v0.7.7 新增, v0.7.7.2 加 DELETE)
// PATCH   /api/admin/users/[id]  body: { name?, title?, email?, role?, avatar?, openId?, managerId? }
//           openId  → User.openId (同步 feishuUserId); 空串/null 解除
//           managerId → 直属上级 (User.managerId); 空串/null 解除; 禁自指/离职/跨区/成环
//           ⚠️ initials 不在 User 表里, 传了会被忽略 (界面用姓名首字现算)
// DELETE  /api/admin/users/[id]            (v0.7.7.2 新增: 软删除, status=offboarded)
// 用途: 实战系统管理员在 admin UI 直接编辑 / 软删除 TEAM_MEMBERS 里的用户
// 权限: admin only
//
// 实现决策:
//   - MVP 阶段 TEAM_MEMBERS 是 src/lib/data.ts 内存数据, 改不了 (ai-hunter 拍板不再改 data.ts)
//   - 所以本 API 暂不写回 data.ts, 返 {ok: true, note: "v0.7.7 内部实战版编辑生效于下次部署, 当前会话内已应用"} 并在内存生效
//   - 进阶 v0.7.8 接 prisma User 表时, 这里改成 prisma.user.update
//   - 鉴权复用 requireAdmin (header > cookie > query > 兜底 u-1)
//
// v0.7.7.2 DELETE 软删除 (维护者 21:38 需求):
//   - status = "offboarded"
//   - ⚠️ User 表**没有 offboardedAt 列** (schema 只有 status; 2026-12-15 修: 原写入
//     data.offboardedAt 会抛 Unknown arg 导致软删除必然 500)。响应里 offboardedAt 用
//     本次 update 的 updatedAt 代替, 不落独立列。
//   - 不能 hard delete (候选人历史 ownerId 仍指向 u-X)
//   - 不能删除 admin 角色 (u-9 必保护, 其他 admin 角色建议保护)
//   - 不能删除自己 (admin 删了自己 = 系统没人管)
//   - 离职 user 在 getSession 自动 fallback u-1, 等于"该身份作废"

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, authErrorResponse, primeUserStatus } from "@/lib/admin-auth";
// 2026-12-11: 改内存 mock (TEAM_MEMBERS) → **真实 prisma.user**, 编辑/删除真正落库
import { prisma } from "@/lib/prisma";
import {
  parseOpenIdInput,
  findOpenIdConflict,
  resolveManagerIdInput,
} from "@/lib/user-admin-fields";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteParams {
  params: Promise<{ id: string }>;
}

const VALID_ROLES = new Set(["advisor", "leader", "boss", "admin"]);

export async function PATCH(req: NextRequest, props: RouteParams) {
  const params = await props.params;
  try {
    requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const user = await (prisma as any).user.findUnique({ where: { id: params.id } });
  if (!user) {
    return NextResponse.json({ error: "not_found", message: `用户 ${params.id} 不存在` }, { status: 404 });
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体格式错误" }, { status: 400 });
  }

  // 字段校验 + 落库
  const patch: any = {};
  if (body.name !== undefined) {
    if (typeof body.name !== "string" || body.name.trim() === "") {
      return NextResponse.json({ error: "invalid_name", message: "name 必须是非空字符串" }, { status: 400 });
    }
    patch.name = body.name.trim();
  }
  if (body.title !== undefined) {
    if (typeof body.title !== "string") {
      return NextResponse.json({ error: "invalid_title", message: "title 必须是字符串" }, { status: 400 });
    }
    patch.title = body.title.trim();
  }
  if (body.email !== undefined) {
    if (typeof body.email !== "string" || !body.email.includes("@")) {
      return NextResponse.json({ error: "invalid_email", message: "email 格式错误" }, { status: 400 });
    }
    patch.email = body.email.trim();
  }
  if (body.role !== undefined) {
    if (!VALID_ROLES.has(body.role)) {
      const validList = Array.from(VALID_ROLES).join("/");
      return NextResponse.json({ error: "invalid_role", message: `role 必须是 ${validList} 之一` }, { status: 400 });
    }
    patch.role = body.role as any;
  }
  if (body.avatar !== undefined) {
    // 2026-12-15: 同时允许设计系统色值 var(--ds-*) —— admin 页面兜底头像和新建用户写入的都是
    //   var(--ds-*) 形态，原来只认 #RRGGBB 会让「用户管理页保存」在只改 openId/上级时也被 400 拦下。
    const avatarVal = typeof body.avatar === "string" ? body.avatar.trim() : "";
    if (!/^#[0-9a-fA-F]{6}$/.test(avatarVal) && !/^var\(--ds-[a-z0-9-]+\)$/.test(avatarVal)) {
      return NextResponse.json({ error: "invalid_avatar", message: "avatar 必须是 #RRGGBB 或 var(--ds-*) 格式" }, { status: 400 });
    }
    patch.avatar = avatarVal;
  }
  // 2026-12-15: 用户管理页新增两个字段
  //   1) 飞书 openId: 绑定后该用户才收得到飞书通知 (待审核 / 审核结果等)
  //   2) 直属上级 managerId: 项目职位审核的审核人来源
  if (body.openId !== undefined) {
    const parsed = parseOpenIdInput(body.openId);
    if (!parsed.ok) {
      return NextResponse.json({ error: "invalid_openId", message: parsed.message }, { status: 400 });
    }
    if (parsed.value) {
      const conflict = await findOpenIdConflict(parsed.value, params.id);
      if (conflict) {
        return NextResponse.json(
          {
            error: "openId_conflict",
            message: `openId ${parsed.value} 已绑给 ${conflict.id}（${conflict.name}），不能重复绑定`,
          },
          { status: 409 }
        );
      }
    }
    patch.openId = parsed.value;
    // 历史兼容字段跟 openId 同步 (与 /api/admin/feishu-bind 同口径)
    patch.feishuUserId = parsed.value;
  }
  if (body.managerId !== undefined) {
    const mgr = await resolveManagerIdInput({
      raw: body.managerId,
      selfUserId: params.id,
      workspaceId: user.workspaceId,
    });
    if (!mgr.ok) {
      return NextResponse.json({ error: mgr.error, message: mgr.message }, { status: mgr.status });
    }
    patch.managerId = mgr.value;
  }
  // ⚠️ initials **不在 User 表里** (表列: id/email/name/avatar/role/workspaceId/status/
  //    feishuUserId/feishuUnionId/openId/title/phone/passwordHash/mustChangePassword/
  //    lastPasswordChangeAt/managerId/createdAt/updatedAt) —— 它是 TEAM_MEMBERS mock 里的字段。
  //    原来这里照抄 mock 的字段, 传进来就 500 (Prisma: Unknown arg `initials`)。
  //    现在忽略它: 界面上的缩写由姓名首字现算, 不入库。

  const updated = await (prisma as any).user.update({ where: { id: params.id }, data: patch });
  return NextResponse.json({
    ok: true,
    user: {
      id: updated.id,
      name: updated.name,
      role: updated.role,
      title: updated.title,
      email: updated.email,
      avatar: updated.avatar,
      initials: (updated.name || "").slice(0, 1),
      status: updated.status,
      openId: updated.openId ?? null,
      managerId: updated.managerId ?? null,
    },
    note: "2026-12-11: 编辑已落库 (prisma User), 不再是进程内存里的临时修改",
  });
}

// v0.7.7.2 新增: DELETE 软删除 (设置 status=offboarded)
//   - 不能 hard delete (候选人 ownerId 仍指向离职 user)
//   - 不能删 u-9 (admin 自己), 不能删任何 admin 角色
//   - 不能删自己 (cookie / header 鉴权 = 自己)
export async function DELETE(req: NextRequest, props: RouteParams) {
  const params = await props.params;
  // 1. 鉴权
  let session: any;
  try {
    session = requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // 2. 找到 user
  const user = await (prisma as any).user.findUnique({ where: { id: params.id } });
  if (!user) {
    return NextResponse.json({ error: "not_found", message: `用户 ${params.id} 不存在` }, { status: 404 });
  }

  // 3. 保护: 不能删 admin 角色 (u-9 + 任何未来 admin)
  if (user.role === "admin") {
    return NextResponse.json(
      { error: "cannot_delete_admin", message: `不能删除 admin 角色用户 (${user.id} ${user.name}), 系统需要至少 1 个 admin` },
      { status: 400 }
    );
  }

  // 4. 保护: 不能删自己 (admin 用 admin 身份操作)
  //    session.id 是 admin 操作的 user (经过 getSession, 必定是 active admin)
  if (user.id === session.id) {
    return NextResponse.json(
      { error: "cannot_delete_self", message: `不能删除自己 (${user.id} ${user.name}), 删了自己 = 系统没人管` },
      { status: 400 }
    );
  }

  // 5. 软删除: 设置 status (落库)
  //    User 模型没有 offboardedAt 列, data 里只能写 status; 否则 Prisma 抛 Unknown arg,
  //    "设为离职" 必然失败。
  const updated = await (prisma as any).user.update({
    where: { id: user.id },
    data: { status: "offboarded" },
  });
  // 2026-12-15: 立刻把离职状态写进进程内状态快照 —— 否则 getSession 的离职拦截要等
  //   下一次快照刷新 (≤60s) 才生效, 离职账号在这段时间仍持有有效会话。
  primeUserStatus(user.id, "offboarded");

  return NextResponse.json({
    ok: true,
    user: {
      id: updated.id,
      name: updated.name,
      role: updated.role,
      status: updated.status,
      // 离职动作时间 = 本次 update 的 updatedAt (真实存在的列), 替代不存在的 offboardedAt
      offboardedAt: updated.updatedAt,
    },
    note: `软删除已落库: ${user.id} ${user.name} 已进入离职状态, 后续不能用 ${user.id} 身份进系统, 但候选人历史 ownerId 仍保留 (数据完整)`,
  });
}
