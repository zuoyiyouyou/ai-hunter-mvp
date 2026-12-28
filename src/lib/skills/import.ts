// AI Hunter · skill 包校验与安装
//
// 纯校验函数 (validateSkillZip) 与 FS 写入函数 (install/update/uninstall) 分开, 便于单测。
//
// 规则:
//   - 拒绝路径穿越 (.. 段 / 绝对路径 / 反斜杠 / 空路径段 / 盘符)
//   - 忽略 __MACOSX/、._*、.DS_Store
//   - 支持 zip 根直接是 SKILL.md, 或唯一顶层目录包着 SKILL.md
//   - SKILL.md 必须带 frontmatter, name/description 非空; name /^[a-z0-9][a-z0-9-]{1,63}$/
//   - 不允许与内置 skill 或另一个已导入 skill 重名
//   - 仅允许 .md .txt .json .yaml .yml .csv, 单文件 ≤ 300KB
//   - 绝不执行包内脚本, 只写入文本文件

import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve, sep } from "node:path";
import { extractZipEntries, ZipError } from "./zip";
import {
  getImportedRecord,
  listImportedRecords,
  putImportedRecord,
  removeImportedRecord,
  SKILL_NAME_REGEX,
  IMPORTED_SKILL_ROLES,
  type ImportedSkillRecord,
} from "./manifest";
import { getImportedSkillsDir } from "./paths";
import { getBuiltinSkillsDir, parseFrontmatter } from "../xiaoyou/skill-loader";
import { SKILL_REGISTRY } from "../xiaoyou/skill-registry";

// ============== 常量 ==============

export const ALLOWED_TEXT_EXTENSIONS = [".md", ".txt", ".json", ".yaml", ".yml", ".csv"] as const;
export const MAX_SKILL_FILE_BYTES = 300 * 1024; // 300KB
export const MAX_SKILL_PACKAGE_BYTES = 1024 * 1024; // 1MB (与 zip 解压总上限一致)

// ============== 类型 ==============

export type SkillImportErrorCode =
  | "invalid_zip"
  | "zip_too_many_entries"
  | "zip_too_large"
  | "zip_encrypted"
  | "zip_unsupported_method"
  | "unsafe_path"
  | "invalid_structure"
  | "unsupported_file_type"
  | "file_too_large"
  | "missing_skill_md"
  | "invalid_frontmatter"
  | "invalid_name"
  | "missing_description"
  | "name_conflict"
  | "builtin_skill"
  | "not_found"
  | "invalid_roles"
  | "invalid_args";

export type SkillImportErrorStatus = 400 | 403 | 404 | 409 | 413;

export interface SkillImportFailure {
  ok: false;
  error: SkillImportErrorCode;
  message: string;
  status: SkillImportErrorStatus;
}

export interface ParsedSkillFile {
  /** 相对 skill 根目录的路径 (正斜杠) */
  path: string;
  data: Buffer;
}

export interface ParsedSkillPackage {
  name: string;
  description: string;
  version: string;
  files: ParsedSkillFile[];
  fileCount: number;
  sizeBytes: number;
}

export type ValidateSkillResult =
  | { ok: true; skill: ParsedSkillPackage }
  | SkillImportFailure;

export type InstallImportedSkillResult =
  | { ok: true; skill: ImportedSkillRecord }
  | SkillImportFailure;

export function fail(
  error: SkillImportErrorCode,
  message: string,
  status: SkillImportErrorStatus = 400,
): SkillImportFailure {
  return { ok: false, error, message, status };
}

// ============== 内置 skill 名称 ==============

/** 内置 skill 名称 = skills/ 下已有目录名 ∪ SKILL_REGISTRY key */
export function getBuiltinSkillNames(): string[] {
  const names = new Set<string>(Object.keys(SKILL_REGISTRY));
  const dir = getBuiltinSkillsDir();
  try {
    if (existsSync(dir)) {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory() && !entry.name.startsWith(".")) names.add(entry.name);
      }
    }
  } catch {
    // ignore
  }
  return Array.from(names);
}

// ============== 路径校验 ==============

/** 校验 zip 条目路径; 合法返回 null, 非法返回中文错误 */
export function checkZipEntryPath(rawPath: string): string | null {
  if (typeof rawPath !== "string" || rawPath.trim() === "") return "ZIP 条目路径为空";
  if (rawPath.includes("\0")) return `ZIP 条目路径包含非法字符: ${rawPath}`;
  if (rawPath.startsWith("/")) return `ZIP 条目路径不能以 / 开头: ${rawPath}`;
  if (rawPath.includes("\\")) return `ZIP 条目路径不能包含反斜杠: ${rawPath}`;
  if (/^[A-Za-z]:/.test(rawPath)) return `ZIP 条目路径不能包含盘符: ${rawPath}`;
  const segs = rawPath.split("/");
  for (const seg of segs) {
    if (seg === "" || seg === "." || seg === "..") {
      return `ZIP 条目路径非法（含空段或 . / ..）: ${rawPath}`;
    }
  }
  return null;
}

function isIgnoredZipPath(p: string): boolean {
  const segs = p.split("/");
  const base = segs[segs.length - 1];
  if (segs[0] === "__MACOSX") return true;
  if (base.startsWith("._")) return true;
  if (base === ".DS_Store") return true;
  return false;
}

function extractVersion(raw: string, metadataVersion?: string): string {
  if (metadataVersion && metadataVersion.trim()) return metadataVersion.trim();
  const m = raw.match(/^version\s*:\s*(.+)$/m);
  if (m) return m[1].trim().replace(/^['"]|['"]$/g, "");
  return "";
}

// ============== 纯校验 ==============

export interface ValidateSkillZipOptions {
  /** 内置 skill 名称 (冲突拒绝) */
  builtinNames: string[];
  /** 已导入 skill 名称 (冲突拒绝) */
  importedNames: string[];
}

/**
 * 校验 skill zip 包 (纯函数, 不写盘)
 */
export function validateSkillZip(
  zipBuffer: Buffer,
  opts: ValidateSkillZipOptions,
): ValidateSkillResult {
  // 1. 解析 ZIP (zip.ts 已卡条目数 ≤100 / 解压总大小 ≤1MB)
  let rawEntries;
  try {
    rawEntries = extractZipEntries(zipBuffer);
  } catch (e) {
    if (e instanceof ZipError) {
      const status: SkillImportErrorStatus =
        e.code === "zip_too_many_entries" || e.code === "zip_too_large" ? 413 : 400;
      return fail(e.code as SkillImportErrorCode, e.message, status);
    }
    return fail("invalid_zip", "解析 ZIP 失败", 400);
  }

  // 2. 路径安全校验 + 忽略系统垃圾文件
  const entries: ParsedSkillFile[] = [];
  for (const entry of rawEntries) {
    const pathErr = checkZipEntryPath(entry.path);
    if (pathErr) return fail("unsafe_path", pathErr, 400);
    if (isIgnoredZipPath(entry.path)) continue;
    entries.push({ path: entry.path, data: entry.data });
  }
  if (entries.length === 0) {
    return fail("invalid_structure", "ZIP 包为空，缺少 SKILL.md", 400);
  }

  // 3. 结构: 根目录 SKILL.md 或唯一顶层目录包裹
  let stripped: ParsedSkillFile[];
  if (entries.some((e) => e.path === "SKILL.md")) {
    stripped = entries;
  } else {
    const topDirs = new Set<string>();
    let invalidTop = false;
    for (const e of entries) {
      const idx = e.path.indexOf("/");
      if (idx <= 0) {
        invalidTop = true;
        break;
      }
      topDirs.add(e.path.slice(0, idx));
    }
    if (invalidTop || topDirs.size !== 1) {
      return fail(
        "invalid_structure",
        "ZIP 包结构不支持：需在根目录或唯一顶层目录下包含 SKILL.md",
        400,
      );
    }
    const prefix = Array.from(topDirs)[0] + "/";
    stripped = entries.map((e) => ({ path: e.path.slice(prefix.length), data: e.data }));
    if (!stripped.some((e) => e.path === "SKILL.md")) {
      return fail("invalid_structure", "ZIP 包中未找到 SKILL.md", 400);
    }
  }

  // 4. 重复路径拒绝
  const seenPaths = new Set<string>();
  for (const e of stripped) {
    if (seenPaths.has(e.path)) {
      return fail("invalid_zip", `ZIP 包内存在重复文件路径: ${e.path}`, 400);
    }
    seenPaths.add(e.path);
  }

  // 5. 扩展名白名单
  const allowed = new Set<string>(ALLOWED_TEXT_EXTENSIONS as readonly string[]);
  const badExt: string[] = [];
  for (const e of stripped) {
    const ext = extname(e.path).toLowerCase();
    if (!allowed.has(ext)) badExt.push(e.path);
  }
  if (badExt.length > 0) {
    const shown = badExt.slice(0, 10).join("、");
    const more = badExt.length > 10 ? ` 等共 ${badExt.length} 个` : "";
    return fail(
      "unsupported_file_type",
      `包含不允许的文件类型（仅支持 ${ALLOWED_TEXT_EXTENSIONS.join(" ")}）：${shown}${more}`,
      400,
    );
  }

  // 6. 单文件大小限制
  const tooLarge = stripped.filter((e) => e.data.length > MAX_SKILL_FILE_BYTES);
  if (tooLarge.length > 0) {
    return fail(
      "file_too_large",
      `单个文件不能超过 300KB：${tooLarge.map((e) => e.path).slice(0, 5).join("、")}`,
      413,
    );
  }

  // 7. SKILL.md 与 frontmatter
  const skillMd = stripped.find((e) => e.path === "SKILL.md");
  if (!skillMd) return fail("missing_skill_md", "缺少 SKILL.md", 400);

  const raw = skillMd.data.toString("utf-8");
  const hasFrontmatter = /^---\s*\r?\n[\s\S]*?\r?\n---\s*(\r?\n|$)/.test(raw);
  if (!hasFrontmatter) {
    return fail(
      "invalid_frontmatter",
      "SKILL.md 缺少 YAML frontmatter（需以 --- 开头并包含 name、description）",
      400,
    );
  }
  const { frontmatter } = parseFrontmatter(raw);
  const name = (frontmatter.name || "").trim();
  const description = (frontmatter.description || "").trim();

  if (!name) return fail("invalid_name", "SKILL.md frontmatter 缺少 name", 400);
  if (!description) {
    return fail("missing_description", "SKILL.md frontmatter 缺少 description", 400);
  }
  if (!SKILL_NAME_REGEX.test(name)) {
    return fail(
      "invalid_name",
      "skill name 必须为小写字母/数字/连字符，2-64 位，且以字母或数字开头",
      400,
    );
  }

  // 8. 重名校验
  if (opts.builtinNames.includes(name)) {
    return fail(
      "name_conflict",
      `skill 名称「${name}」与内置 skill 冲突，请改名后重新上传`,
      409,
    );
  }
  if (opts.importedNames.includes(name)) {
    return fail(
      "name_conflict",
      `已存在同名导入 skill「${name}」，请先删除旧版本（DELETE）再上传`,
      409,
    );
  }

  const sizeBytes = stripped.reduce((sum, e) => sum + e.data.length, 0);
  if (sizeBytes > MAX_SKILL_PACKAGE_BYTES) {
    return fail(
      "zip_too_large",
      `解压后总大小超过上限 ${Math.round(MAX_SKILL_PACKAGE_BYTES / 1024)}KB`,
      413,
    );
  }

  return {
    ok: true,
    skill: {
      name,
      description,
      version: extractVersion(raw, frontmatter.metadata?.version),
      files: stripped,
      fileCount: stripped.length,
      sizeBytes,
    },
  };
}

// ============== FS: 安装 / 更新 / 卸载 ==============

export interface InstallImportedSkillOptions {
  uploadedBy: string;
  uploadedByName?: string;
  enabled?: boolean;
  roles?: string[];
}

function validateRolesInput(roles: unknown): { ok: true; roles: string[] } | SkillImportFailure {
  if (!Array.isArray(roles)) {
    return fail("invalid_roles", "roles 必须是字符串数组", 400);
  }
  const allowed = new Set<string>(IMPORTED_SKILL_ROLES as readonly string[]);
  const out: string[] = [];
  for (const r of roles) {
    if (typeof r !== "string" || !allowed.has(r)) {
      return fail(
        "invalid_roles",
        `roles 取值非法（可选: ${IMPORTED_SKILL_ROLES.join("/")}）`,
        400,
      );
    }
    if (!out.includes(r)) out.push(r);
  }
  return { ok: true, roles: out };
}

/** 校验 + 写入到导入目录 + 更新 manifest */
export function installImportedSkill(
  zipBuffer: Buffer,
  opts: InstallImportedSkillOptions,
): InstallImportedSkillResult {
  // 2026-12-17: 新导入 skill 默认仅 admin 可用 (最小权限), 由 admin 在管理页显式放开角色
  const rolesCheck = validateRolesInput(opts.roles ?? ["admin"]);
  if (!rolesCheck.ok) return rolesCheck;

  const validation = validateSkillZip(zipBuffer, {
    builtinNames: getBuiltinSkillNames(),
    importedNames: listImportedRecords().map((r) => r.name),
  });
  if (!validation.ok) return validation;

  const pkg = validation.skill;
  const root = resolve(getImportedSkillsDir());
  const targetDir = resolve(root, pkg.name);
  if (!targetDir.startsWith(root + sep)) {
    return fail("unsafe_path", "安装目录非法", 400);
  }

  try {
    mkdirSync(root, { recursive: true });
    // 同名 import 已在上面拒绝; 若存在崩溃残留目录, 覆盖前清掉
    if (existsSync(targetDir)) rmSync(targetDir, { recursive: true, force: true });
    mkdirSync(targetDir, { recursive: true });

    for (const file of pkg.files) {
      const full = resolve(targetDir, file.path);
      if (!full.startsWith(targetDir + sep)) {
        rmSync(targetDir, { recursive: true, force: true });
        return fail("unsafe_path", `非法文件路径: ${file.path}`, 400);
      }
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, file.data);
    }

    const record: ImportedSkillRecord = {
      name: pkg.name,
      description: pkg.description,
      version: pkg.version || undefined,
      files: pkg.fileCount,
      sizeBytes: pkg.sizeBytes,
      uploadedBy: opts.uploadedBy,
      uploadedByName: opts.uploadedByName || undefined,
      uploadedAt: new Date().toISOString(),
      enabled: opts.enabled !== false,
      roles: rolesCheck.roles,
    };
    putImportedRecord(record);
    return { ok: true, skill: record };
  } catch (e: any) {
    try {
      if (existsSync(targetDir)) rmSync(targetDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failure
    }
    return fail("invalid_args", `写入 skill 目录失败: ${e?.message || e}`, 400);
  }
}

export interface UpdateImportedSkillPatch {
  enabled?: boolean;
  roles?: string[];
}

/** 更新导入 skill 的启用状态 / 角色权限 */
export function updateImportedSkillMeta(
  name: string,
  patch: UpdateImportedSkillPatch,
): { ok: true; skill: ImportedSkillRecord } | SkillImportFailure {
  if (getBuiltinSkillNames().includes(name)) {
    return fail("builtin_skill", `内置 skill「${name}」不可修改`, 403);
  }
  if (!SKILL_NAME_REGEX.test(name)) {
    return fail("invalid_name", `skill 名称非法: ${name}`, 400);
  }
  const record = getImportedRecord(name);
  if (!record) return fail("not_found", `导入 skill「${name}」不存在`, 404);

  if (patch.enabled !== undefined && typeof patch.enabled !== "boolean") {
    return fail("invalid_args", "enabled 必须是布尔值", 400);
  }
  let roles = record.roles;
  if (patch.roles !== undefined) {
    const rolesCheck = validateRolesInput(patch.roles);
    if (!rolesCheck.ok) return rolesCheck;
    roles = rolesCheck.roles;
  }

  const updated: ImportedSkillRecord = {
    ...record,
    enabled: patch.enabled !== undefined ? patch.enabled : record.enabled,
    roles,
  };
  putImportedRecord(updated);
  return { ok: true, skill: updated };
}

/** 删除导入 skill (目录 + manifest 条目); 内置 skill 拒绝 */
export function uninstallImportedSkill(
  name: string,
): { ok: true; name: string } | SkillImportFailure {
  if (getBuiltinSkillNames().includes(name)) {
    return fail("builtin_skill", `内置 skill「${name}」不可删除`, 403);
  }
  if (!SKILL_NAME_REGEX.test(name)) {
    return fail("invalid_name", `skill 名称非法: ${name}`, 400);
  }
  const record = getImportedRecord(name);
  if (!record) return fail("not_found", `导入 skill「${name}」不存在`, 404);

  const root = resolve(getImportedSkillsDir());
  const targetDir = resolve(root, name);
  if (!targetDir.startsWith(root + sep)) {
    return fail("unsafe_path", "删除目录非法", 400);
  }
  try {
    if (existsSync(targetDir)) rmSync(targetDir, { recursive: true, force: true });
  } catch (e: any) {
    return fail("invalid_args", `删除 skill 目录失败: ${e?.message || e}`, 400);
  }
  removeImportedRecord(name);
  return { ok: true, name };
}

// ============== 辅助 ==============

/** 统计目录内文件数 / 总字节数 (列表展示用) */
export function getSkillDirectoryStats(dir: string): { files: number; sizeBytes: number } {
  let files = 0;
  let sizeBytes = 0;
  const walk = (d: string) => {
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) {
        files += 1;
        try {
          sizeBytes += statSync(p).size;
        } catch {
          // ignore
        }
      }
    }
  };
  walk(dir);
  return { files, sizeBytes };
}
