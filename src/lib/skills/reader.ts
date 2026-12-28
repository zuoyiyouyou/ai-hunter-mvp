// AI Hunter · 导入 skill 只读文本读取
//
// 导入 skill 只当只读文本用: 读取 SKILL.md 与包内参考文件, 绝不执行任何脚本。
// 所有路径都限制在 <导入目录>/<name>/ 之内。

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { getImportedSkillsDir } from "./paths";
import { SKILL_NAME_REGEX } from "./manifest";

const ALLOWED_READ_EXTENSIONS = new Set([".md", ".txt", ".json", ".yaml", ".yml", ".csv"]);

/** 列出导入 skill 目录内全部文件 (相对路径, 正斜杠, 排序) */
export function listImportedSkillFiles(name: string): string[] {
  if (!SKILL_NAME_REGEX.test(name)) return [];
  const root = resolve(getImportedSkillsDir());
  const dir = resolve(root, name);
  if (!dir.startsWith(root + sep)) return [];
  if (!existsSync(dir)) return [];

  const out: string[] = [];
  const walk = (d: string, rel: string) => {
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p, r);
      else if (e.isFile()) out.push(r);
    }
  };
  walk(dir, "");
  return out.sort();
}

/** 规范化参考文件相对路径; 非法返回 null */
export function normalizeImportedRelativePath(file: string): string | null {
  if (typeof file !== "string") return null;
  const p = file.trim();
  if (!p) return null;
  if (p.startsWith("/") || p.includes("\\") || p.includes("\0")) return null;
  if (/^[A-Za-z]:/.test(p)) return null;
  const segs = p.split("/");
  if (segs.some((s) => !s || s === "." || s === "..")) return null;
  if (!ALLOWED_READ_EXTENSIONS.has(extname(p).toLowerCase())) return null;
  return p;
}

export type ImportedFileReadResult =
  | { ok: true; file: string; content: string; files: string[] }
  | { ok: false; code: "invalid_args" | "not_found" | "internal_error"; message: string };

/**
 * 读取导入 skill 内的文本文件
 * @param name skill 名
 * @param file 相对路径 (缺省 = SKILL.md)
 */
export function readImportedSkillFile(name: string, file?: string): ImportedFileReadResult {
  const files = listImportedSkillFiles(name);
  const target = file === undefined || file === "" ? "SKILL.md" : normalizeImportedRelativePath(file);
  if (!target) {
    return {
      ok: false,
      code: "invalid_args",
      message: `非法文件路径: ${file}（仅支持包内文本文件的相对路径）`,
    };
  }
  if (!files.includes(target)) {
    return { ok: false, code: "not_found", message: `参考文件不存在: ${target}` };
  }
  const root = resolve(getImportedSkillsDir());
  const dir = resolve(root, name);
  const full = resolve(dir, target);
  if (!dir.startsWith(root + sep) || !full.startsWith(dir + sep)) {
    return { ok: false, code: "invalid_args", message: "非法文件路径" };
  }
  try {
    const content = readFileSync(full, "utf-8");
    return {
      ok: true,
      file: target,
      content,
      files: files.filter((f) => f !== "SKILL.md"),
    };
  } catch (e: any) {
    return { ok: false, code: "internal_error", message: `读取文件失败: ${e?.message || e}` };
  }
}
