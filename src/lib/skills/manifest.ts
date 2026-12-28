// AI Hunter · 导入 skill 清单 (.index.json) 读写
//
// 不用数据库: 部署只执行 prisma generate, 不推送 schema。
// 清单是唯一元数据来源, 文件极小, 每次按需读取 (避免 Next 多 route bundle 下缓存不同步)。
//
// 结构:
//   { "version": 1, "skills": { "<name>": ImportedSkillRecord } }

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getImportedSkillsDir, SKILL_MANIFEST_FILENAME } from "./paths";

// ============== 常量 ==============

/** 允许授权的角色 (与 User["role"] 一致); manifest 中 roles 为空数组 = 所有角色可用 (新导入默认 ["admin"], 不落空数组) */
export const IMPORTED_SKILL_ROLES = ["advisor", "leader", "boss", "admin", "finance"] as const;
export type ImportedSkillRole = (typeof IMPORTED_SKILL_ROLES)[number];

/** skill 名称规则: 小写字母/数字开头, 允许连字符, 2-64 位 */
export const SKILL_NAME_REGEX = /^[a-z0-9][a-z0-9-]{1,63}$/;

// ============== 类型 ==============

export interface ImportedSkillRecord {
  name: string;
  description: string;
  version?: string;
  /** 包内文件数 */
  files: number;
  /** 包内文件总字节数 */
  sizeBytes: number;
  /** 上传者 user id */
  uploadedBy: string;
  /** 上传者姓名 (展示用, 可选) */
  uploadedByName?: string;
  /** 上传时间 ISO 字符串 */
  uploadedAt: string;
  /** 是否启用 (false 时不加载、不进 system prompt, 但列表接口仍可见) */
  enabled: boolean;
  /** 角色白名单 (空数组 = 所有角色可用) */
  roles: string[];
}

export interface SkillManifest {
  version: 1;
  skills: Record<string, ImportedSkillRecord>;
}

// ============== 读写 ==============

export function getManifestPath(): string {
  return join(getImportedSkillsDir(), SKILL_MANIFEST_FILENAME);
}

export function createEmptyManifest(): SkillManifest {
  return { version: 1, skills: {} };
}

/** 读清单 (文件缺失/损坏时返回空清单, 不抛错) */
export function readSkillManifest(): SkillManifest {
  const p = getManifestPath();
  if (!existsSync(p)) return createEmptyManifest();
  try {
    const parsed = JSON.parse(readFileSync(p, "utf-8"));
    if (!parsed || typeof parsed !== "object" || !parsed.skills || typeof parsed.skills !== "object") {
      return createEmptyManifest();
    }
    const skills: Record<string, ImportedSkillRecord> = {};
    for (const [key, raw] of Object.entries(parsed.skills)) {
      if (!raw || typeof raw !== "object") continue;
      const r = raw as any;
      const name = typeof r.name === "string" && r.name ? r.name : key;
      skills[name] = {
        name,
        description: typeof r.description === "string" ? r.description : "",
        version: typeof r.version === "string" && r.version ? r.version : undefined,
        files: typeof r.files === "number" ? r.files : 0,
        sizeBytes: typeof r.sizeBytes === "number" ? r.sizeBytes : 0,
        uploadedBy: typeof r.uploadedBy === "string" ? r.uploadedBy : "",
        uploadedByName: typeof r.uploadedByName === "string" ? r.uploadedByName : undefined,
        uploadedAt: typeof r.uploadedAt === "string" ? r.uploadedAt : "",
        enabled: r.enabled !== false,
        roles: Array.isArray(r.roles) ? r.roles.filter((x: any) => typeof x === "string") : [],
      };
    }
    return { version: 1, skills };
  } catch {
    return createEmptyManifest();
  }
}

/** 写清单 (mkdir -p + 临时文件 rename, 避免写一半损坏) */
export function writeSkillManifest(manifest: SkillManifest): void {
  const p = getManifestPath();
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(manifest, null, 2), "utf-8");
  renameSync(tmp, p);
}

export function listImportedRecords(): ImportedSkillRecord[] {
  return Object.values(readSkillManifest().skills).sort((a, b) => a.name.localeCompare(b.name));
}

export function getImportedRecord(name: string): ImportedSkillRecord | null {
  if (!name) return null;
  return readSkillManifest().skills[name] || null;
}

export function putImportedRecord(record: ImportedSkillRecord): void {
  const manifest = readSkillManifest();
  manifest.skills[record.name] = record;
  writeSkillManifest(manifest);
}

export function removeImportedRecord(name: string): boolean {
  const manifest = readSkillManifest();
  if (!(name in manifest.skills)) return false;
  delete manifest.skills[name];
  writeSkillManifest(manifest);
  return true;
}
