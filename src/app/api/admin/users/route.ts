// AI Hunter · 管理员加用户 API (v0.7.7.5)
// GET  /api/admin/users - 列表 (全员可看, 项目详情页"加成员"下拉用)
// POST /api/admin/users (admin only)
//   body: { phone, initialPassword, name, role, title, email?, workspaceId?, openId?, managerId? }
//   200:  { ok: true, user: { id, name, role, phone, mustChangePassword: true } }
//   400/403/409
//
// v0.7.7.5 决策:
//   - 账号=手机号, 必填且 11 位
//   - 初始密码由 admin 设定, 系统自动 mustChangePassword=true
//   - role: advisor/leader/boss/admin (string, 跟 prisma schema 一致)
//   - workspaceId 默认 ws-default-001 (跟 init-db 一致)
//   - admin 自己不能批量加 (避免误操作, 走 UI 一对一)
//
// v0.7.32.1: 加 GET 列表 (修 B2 项目成员搜不到示例用户 — 之前 userId 输入框不能模糊搜, 改下拉选 user)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { hashPassword, isValidPhone, isValidPassword, COOKIE_NAMES, verifySession } from "@/lib/auth";
import { requireAdmin, requireUser, authErrorResponse } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import {
  parseOpenIdInput,
  findOpenIdConflict,
  resolveManagerIdInput,
} from "@/lib/user-admin-fields";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VALID_ROLES = new Set(["advisor", "leader", "boss", "admin"]);
// 2026-12-08: 改为运行时解析 (生产的真实 workspace id 是 ws-demo-001, 不是 ws-default-001)
//   注意: 不能在模块顶层 await (该文件被当作 CJS 处理, 顶层 await 会直接报错),
//   所以做成惰性函数, 在真正要用的时候才解析。
async function defaultWorkspaceId(): Promise<string> {
  return resolveDefaultWorkspaceId();
}

// v0.7.32.1: 列表 (项目详情页"加成员"下拉用)
export async function GET(req: NextRequest) {
  try { requireUser(req); } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
  // v0.7.32.1: User 表没 status 列, 全部返 (advisor/leader/boss/admin/finance 都在, finance 算"业务旁路"但仍可加项目)
  const users = await (prisma as any).user.findMany({
    select: { id: true, name: true, role: true, email: true, avatar: true },
    orderBy: { id: "asc" },
  });
  return NextResponse.json({ ok: true, total: users.length, users });
}

export async function POST(req: NextRequest) {
  // 鉴权: admin only
  try {
    requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const { phone, initialPassword, name, role, title, email, openId, managerId } = body;

  // 校验
  if (typeof phone !== "string" || !isValidPhone(phone)) {
    return NextResponse.json({ error: "invalid_phone", message: "手机号格式错误" }, { status: 400 });
  }
  if (typeof initialPassword !== "string") {
    return NextResponse.json({ error: "missing_password" }, { status: 400 });
  }
  const pwdCheck = isValidPassword(initialPassword);
  if (!pwdCheck.ok) {
    return NextResponse.json({ error: "invalid_password", message: pwdCheck.reason }, { status: 400 });
  }
  if (typeof name !== "string" || name.trim() === "") {
    return NextResponse.json({ error: "missing_name", message: "姓名必填" }, { status: 400 });
  }
  if (typeof role !== "string" || !VALID_ROLES.has(role)) {
    return NextResponse.json({ error: "invalid_role", message: "role 必须是 advisor/leader/boss/admin" }, { status: 400 });
  }

  // 查重 phone
  const existing = await (prisma as any).user.findUnique({ where: { phone } });
  if (existing) {
    return NextResponse.json({ error: "phone_exists", message: "该手机号已注册" }, { status: 409 });
  }

  // 2026-12-15: 用户管理页新增两个字段 — 飞书 openId + 直属上级 managerId (加用户时可选填)
  const workspaceId = await defaultWorkspaceId();
  let openIdValue: string | null = null;
  if (openId !== undefined) {
    const parsed = parseOpenIdInput(openId);
    if (!parsed.ok) {
      return NextResponse.json({ error: "invalid_openId", message: parsed.message }, { status: 400 });
    }
    if (parsed.value) {
      const conflict = await findOpenIdConflict(parsed.value);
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
    openIdValue = parsed.value;
  }
  let managerIdValue: string | null = null;
  if (managerId !== undefined) {
    const mgr = await resolveManagerIdInput({ raw: managerId, selfUserId: null, workspaceId });
    if (!mgr.ok) {
      return NextResponse.json({ error: mgr.error, message: mgr.message }, { status: mgr.status });
    }
    managerIdValue = mgr.value;
  }

  // 创建
  // v0.7.7.6: title 字段 prisma schema 当前没, v0.7.7 admin 加 user 改用 (as any) 绕过 prisma 类型 check
  // 存到 prisma 失败也无所谓, title 实际显示用 lib/data.ts TEAM_MEMBERS (admin 加的 user 默认 fallback role 同名 u-N)
  const passwordHash = hashPassword(initialPassword);
  const user = await (prisma as any).user.create({
    data: {
      phone,
      passwordHash,
      name: name.trim(),
      role,
      email: typeof email === "string" && email.trim() ? email.trim() : `phone_${phone}@example.local`,
      workspaceId,
      mustChangePassword: true,
      openId: openIdValue,
      feishuUserId: openIdValue,
      managerId: managerIdValue,
    },
    select: { id: true, name: true, role: true, phone: true, avatar: true, openId: true, managerId: true },
  });

  // 派生 avatar 颜色 (跟 RoleSwitcher USERS 数组规则一致)
  // 角色不靠色相区分, 用同一套中性墨色刻度
  const roleColor: Record<string, string> = {
    advisor: "var(--ds-text-2)", leader: "var(--ds-text-1)", boss: "var(--ds-text-3)", admin: "var(--ds-accent)",
  };
  await (prisma as any).user.update({
    where: { id: user.id },
    data: { avatar: roleColor[role] || "var(--ds-text-2)" },
  });

  return NextResponse.json({
    ok: true,
    user: {
      ...user,
      title: typeof title === "string" ? title.trim() : null,
      mustChangePassword: true,
      initialPassword,
      openId: user.openId ?? null,
      managerId: user.managerId ?? null,
    },
  });
}
