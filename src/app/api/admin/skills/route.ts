// AI Hunter · Admin Skills 管理 API
// GET  /api/admin/skills  列出内置 + 导入 skill
// POST /api/admin/skills  multipart/form-data, 字段 file = .zip skill 包
//     成功: { ok: true, skill: {...} }
//     失败: { error, message } 400/413/409
//
// 安全: 导入 skill 只当只读文本用, 绝不执行包内脚本。
// 存储: <AI_HUNTER_SKILLS_DIR>/<name>/ + .index.json (不用数据库)

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
import { auditLog } from "@/lib/audit";
import { listProjectSkills, refreshSkillCache } from "@/lib/xiaoyou/skill-loader";
import { getSkillMeta } from "@/lib/xiaoyou/skill-registry";
import { refreshSkills } from "@/lib/xiaoyou/skill-init";
import { listImportedRecords } from "@/lib/skills/manifest";
import { getSkillDirectoryStats, installImportedSkill } from "@/lib/skills/import";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 上传请求体上限 (原体 > 2MB 直接 413) */
const MAX_UPLOAD_BODY_BYTES = 2 * 1024 * 1024;

export async function GET(req: NextRequest) {
  try {
    requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // 内置 skill: 来自 loader (只列已注册进 SKILL_REGISTRY 的, 与运行时实际加载一致)
  const builtinDefs = await listProjectSkills();
  const builtinSkills = builtinDefs
    .map((def) => {
      const meta = getSkillMeta(def.name);
      if (!meta || meta.category === "imported") return null;
      const stats = getSkillDirectoryStats(def.dir);
      return {
        name: def.name,
        description: def.description,
        builtin: true,
        enabled: true,
        roles: [...meta.requiredRoles],
        category: meta.category,
        files: stats.files,
        sizeBytes: stats.sizeBytes,
        version: def.frontmatter.metadata?.version || "",
        uploadedAt: null as string | null,
        uploadedBy: null as string | null,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  // 导入 skill: 来自 manifest (含停用的, 列表接口仍可见)
  const importedSkills = listImportedRecords().map((rec) => ({
    name: rec.name,
    description: rec.description,
    builtin: false,
    enabled: rec.enabled,
    roles: rec.roles,
    category: "imported",
    files: rec.files,
    sizeBytes: rec.sizeBytes,
    version: rec.version || "",
    uploadedAt: rec.uploadedAt,
    uploadedBy: rec.uploadedBy,
    uploadedByName: rec.uploadedByName || null,
  }));

  return NextResponse.json({
    ok: true,
    skills: [...builtinSkills, ...importedSkills],
  });
}

export async function POST(req: NextRequest) {
  const start = Date.now();
  let user;
  try {
    user = requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // 1. 原体大小限制 (未解析 multipart 前先看 Content-Length)
  const contentLength = Number(req.headers.get("content-length") || "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_UPLOAD_BODY_BYTES) {
    return NextResponse.json(
      { error: "payload_too_large", message: "上传内容超过 2MB 上限" },
      { status: 413 },
    );
  }

  // 2. 解析 multipart/form-data
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json(
      { error: "invalid_form_data", message: "请求体不是有效的 multipart/form-data" },
      { status: 400 },
    );
  }
  const file = form.get("file");
  if (!file || typeof file === "string" || typeof (file as any).arrayBuffer !== "function") {
    return NextResponse.json(
      { error: "missing_file", message: "缺少上传文件字段 file（需为 .zip）" },
      { status: 400 },
    );
  }
  const uploaded = file as File;
  const fileName = typeof (uploaded as any).name === "string" ? (uploaded as any).name : "";
  if (fileName && !/\.zip$/i.test(fileName)) {
    return NextResponse.json(
      { error: "invalid_file_type", message: "仅支持上传 .zip 格式的 skill 包" },
      { status: 400 },
    );
  }
  if (uploaded.size > MAX_UPLOAD_BODY_BYTES) {
    return NextResponse.json(
      { error: "payload_too_large", message: "上传文件超过 2MB 上限" },
      { status: 413 },
    );
  }

  let buffer: Buffer;
  try {
    buffer = Buffer.from(await uploaded.arrayBuffer());
  } catch {
    return NextResponse.json(
      { error: "invalid_file", message: "读取上传文件失败" },
      { status: 400 },
    );
  }

  // 3. 校验 + 安装
  const result = installImportedSkill(buffer, {
    uploadedBy: user.id,
    uploadedByName: user.name,
  });
  if (!result.ok) {
    await auditLog({
      action: "IMPORT_SKILL",
      method: "POST",
      path: req.nextUrl.pathname,
      resourceType: "skill",
      newValue: { fileName },
      statusCode: result.status,
      errorMsg: result.message,
      durationMs: Date.now() - start,
      req,
      user: { id: user.id, name: user.name, role: user.role },
    });
    return NextResponse.json({ error: result.error, message: result.message }, { status: result.status });
  }

  const record = result.skill;

  // 4. 刷新 loader 缓存 + 小有已加载 skill 状态
  await refreshSkillCache();
  await refreshSkills();

  // 5. 审计
  await auditLog({
    action: "IMPORT_SKILL",
    method: "POST",
    path: req.nextUrl.pathname,
    resourceType: "skill",
    resourceId: record.name,
    newValue: {
      name: record.name,
      description: record.description,
      version: record.version,
      files: record.files,
      sizeBytes: record.sizeBytes,
      enabled: record.enabled,
      roles: record.roles,
    },
    statusCode: 200,
    durationMs: Date.now() - start,
    req,
    user: { id: user.id, name: user.name, role: user.role },
  });

  return NextResponse.json({
    ok: true,
    skill: {
      ...record,
      builtin: false,
      category: "imported",
    },
  });
}
