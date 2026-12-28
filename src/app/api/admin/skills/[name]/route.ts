// AI Hunter · Admin Skills 单项管理 API
// PATCH  /api/admin/skills/[name]  body: { enabled?: boolean; roles?: string[] }
//   roles 取值: advisor/leader/boss/admin/finance; 空数组 = 所有角色可用
//   只对导入 skill 生效, 内置 skill 返回 403
// DELETE /api/admin/skills/[name]
//   只删导入 skill (目录 + manifest 条目), 内置返回 403

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
import { auditLog } from "@/lib/audit";
import { refreshSkillCache } from "@/lib/xiaoyou/skill-loader";
import { refreshSkills } from "@/lib/xiaoyou/skill-init";
import { getImportedRecord } from "@/lib/skills/manifest";
import {
  getBuiltinSkillNames,
  uninstallImportedSkill,
  updateImportedSkillMeta,
} from "@/lib/skills/import";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteParams {
  params: Promise<{ name: string }>;
}

export async function PATCH(req: NextRequest, props: RouteParams) {
  const start = Date.now();
  const { name } = await props.params;

  let user;
  try {
    user = requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  if (getBuiltinSkillNames().includes(name)) {
    return NextResponse.json(
      { error: "builtin_skill", message: `内置 skill「${name}」不可修改` },
      { status: 403 },
    );
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体格式错误" }, { status: 400 });
  }
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "invalid_body", message: "请求体格式错误" }, { status: 400 });
  }
  if (body.enabled === undefined && body.roles === undefined) {
    return NextResponse.json(
      { error: "empty_patch", message: "至少需要提供 enabled 或 roles 字段" },
      { status: 400 },
    );
  }

  const oldRecord = getImportedRecord(name);
  const result = updateImportedSkillMeta(name, {
    enabled: body.enabled,
    roles: body.roles,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.error, message: result.message }, { status: result.status });
  }

  // 刷新缓存 + 小有已加载 skill 状态
  await refreshSkillCache();
  await refreshSkills();

  await auditLog({
    action: "UPDATE_SKILL",
    method: "PATCH",
    path: req.nextUrl.pathname,
    resourceType: "skill",
    resourceId: name,
    oldValue: oldRecord ? { enabled: oldRecord.enabled, roles: oldRecord.roles } : undefined,
    newValue: { enabled: result.skill.enabled, roles: result.skill.roles },
    statusCode: 200,
    durationMs: Date.now() - start,
    req,
    user: { id: user.id, name: user.name, role: user.role },
  });

  return NextResponse.json({
    ok: true,
    skill: {
      ...result.skill,
      builtin: false,
      category: "imported",
    },
  });
}

export async function DELETE(req: NextRequest, props: RouteParams) {
  const start = Date.now();
  const { name } = await props.params;

  let user;
  try {
    user = requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  if (getBuiltinSkillNames().includes(name)) {
    return NextResponse.json(
      { error: "builtin_skill", message: `内置 skill「${name}」不可删除` },
      { status: 403 },
    );
  }

  const oldRecord = getImportedRecord(name);
  const result = uninstallImportedSkill(name);
  if (!result.ok) {
    return NextResponse.json({ error: result.error, message: result.message }, { status: result.status });
  }

  // 刷新缓存 + 小有已加载 skill 状态
  await refreshSkillCache();
  await refreshSkills();

  await auditLog({
    action: "DELETE_SKILL",
    method: "DELETE",
    path: req.nextUrl.pathname,
    resourceType: "skill",
    resourceId: name,
    oldValue: oldRecord || undefined,
    statusCode: 200,
    durationMs: Date.now() - start,
    req,
    user: { id: user.id, name: user.name, role: user.role },
  });

  return NextResponse.json({ ok: true, deleted: true, name });
}
