// AI Hunter · 小有 (Xiaoyou) Skill Loader (M2-1 / v0.8.40+)
//
// 职责: 动态加载 skill (Anthropic Agent Skills 标准, frontmatter + markdown body)
// 位置: 跟 ai-hunter 一样的 2 个查找路径
//   1. <PROJECT_ROOT>/skills/<name>/SKILL.md    (项目内置, AI Hunter 走这个)
//   2. ~/.ai-hunter/skills/<name>/SKILL.md           (个人 skill, ai-hunter 跨项目)
//
// 解析:
//   - YAML frontmatter (--- ... ---)
//   - markdown body (用法/参数/示例)
//
// 缓存:
//   - 内存缓存 SkillDefinition
//   - 文件 mtime 检测, 5min TTL 自动失效
//
// 暴露:
//   - loadSkill(name): Promise<SkillDefinition | null>
//   - listSkills(): Promise<SkillDefinition[]>
//   - refreshSkillCache(): Promise<void>
//   - getSkillSearchPaths(): readonly string[]
//
// 复用:
//   - js-yaml 不依赖 (前端实现 frontmatter 解析, 简单正则够用, 避免加 dep)
//   - 跟 src/lib/xiaoyou/skill-tool.ts 配合, 把 skill 包装成 AgentTool

import { readFile, readdir, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { getImportedSkillsDir } from "../skills/paths";
import { getImportedRecord } from "../skills/manifest";

// ============== 类型 ==============

/** SKILL.md frontmatter 解析后的元数据 */
export interface SkillFrontmatter {
  /** kebab-case, 跟目录名一致 (例: notify-feishu) */
  name: string;
  /** 触发描述 (Anthropic 公式: 功能 + 场景 + 触发 + 排除) */
  description: string;
  /** 可选, 协议 */
  license?: string;
  /** 可选, 元数据 (author/version/category 等) */
  metadata?: Record<string, string>;
  /** 可选, 允许的 tool 列表 (跟 Agent tool 互斥) */
  "allowed-tools"?: string;
}

/** 完整的 skill 定义 */
export interface SkillDefinition {
  /** 跟 frontmatter.name 一致 */
  name: string;
  /** 跟 frontmatter.description 一致 */
  description: string;
  /** 完整 markdown body (去 frontmatter 后) */
  body: string;
  /** 解析后的 frontmatter */
  frontmatter: SkillFrontmatter;
  /** 解析来源 (绝对路径) */
  source: string;
  /** 加载时间 (ms) */
  loadedAt: number;
  /** 文件 mtime (ms) */
  mtimeMs: number;
  /** skill 所在目录 (用于解析相对路径) */
  dir: string;
  /** 是否来自导入目录 (只读文本 skill, 不执行入口脚本) */
  imported?: boolean;
}

// ============== 路径 ==============

/**
 * 项目根目录
 * 优先 process.cwd() (生产是 /opt/ai-hunter, 本地是仓库根);
 * Next 打包后 import.meta.url 可能指到 .next/server 下, 只在候选里找不到 skills/ 时才退回旧算法。
 */
function resolveProjectRoot(): string {
  const candidates: string[] = [process.cwd()];
  try {
    candidates.push(resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", ".."));
  } catch {
    // ignore
  }
  for (const c of candidates) {
    try {
      if (c && existsSync(join(c, "skills"))) return c;
    } catch {
      // ignore
    }
  }
  return candidates[0];
}

const PROJECT_ROOT = resolveProjectRoot();

/** 内置 skill 根目录 (<项目根>/skills) */
export function getBuiltinSkillsDir(): string {
  return join(PROJECT_ROOT, "skills");
}

/** skill 搜索路径 (顺序: 项目内置 → 导入目录 → 用户全局) */
function getSkillSearchPaths(): readonly string[] {
  const paths: string[] = [
    getBuiltinSkillsDir(),        // 项目内置 (主)
    getImportedSkillsDir(),       // admin 导入 (data/skills)
  ];
  // ~/.ai-hunter/skills (个人 skill, 跨项目)
  const userPath = join(homedir(), ".ai-hunter", "skills");
  if (existsSync(userPath)) {
    paths.push(userPath);
  }
  return paths;
}

// ============== 缓存 ==============

/** 缓存项 */
interface CacheEntry {
  def: SkillDefinition;
  cachedAt: number;
}

/** 内存缓存: name → CacheEntry */
const cache: Map<string, CacheEntry> = new Map();

/** 5 分钟 TTL */
const CACHE_TTL_MS = 5 * 60 * 1000;

/** 缓存是否新鲜 (没过期 且 mtime 没变) */
function isCacheFresh(entry: CacheEntry | undefined, name: string, mtimeMs: number): boolean {
  if (!entry) return false;
  if (Date.now() - entry.cachedAt > CACHE_TTL_MS) return false;
  if (entry.def.mtimeMs !== mtimeMs) return false;
  return true;
}

// ============== Frontmatter 解析 ==============

/**
 * 简单 YAML frontmatter 解析
 * 只支持顶层 string 字段 + 嵌套 metadata (key: value 行)
 * 不依赖 js-yaml (避免加 dep, AI Hunter 项目的 skill 文件都是简单格式)
 *
 * 格式:
 *   ---
 *   name: foo
 *   description: ...
 *   metadata:
 *     author: bar
 *     version: 1.0
 *   ---
 *   # body markdown
 */
export function parseFrontmatter(raw: string): { frontmatter: SkillFrontmatter; body: string } {
  // 找 --- 包围的 frontmatter
  const fmMatch = raw.match(/^---\s*\n([\s\S]*?)\n---\s*\n?([\s\S]*)$/);
  if (!fmMatch) {
    // 没 frontmatter, 返空 frontmatter + 整段 body
    return {
      frontmatter: { name: "", description: "" },
      body: raw,
    };
  }

  const fmBlock = fmMatch[1];
  const body = fmMatch[2];
  const fm: Record<string, any> = {};
  let currentKey: string | null = null;
  let currentObj: Record<string, string> | null = null;

  for (const line of fmBlock.split("\n")) {
    // 顶层 key: value
    const topMatch = line.match(/^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/);
    if (topMatch) {
      const key = topMatch[1];
      const value = topMatch[2].trim();
      // YAML literal block scalar (| 或 |-) 表示多行字符串, 接下来缩进行是字符串内容
      if (value === "|" || value === "|-" || value === "|+") {
        currentKey = key;
        currentObj = null;
        // 标记: 接下来缩进行是 scalar 内容
        fm[key] = "";  // 临时, 后面累加
        // 不退出循环, 让下面的缩进行处理
        continue;
      }
      if (value === "" && !line.match(/^[^:]+:\s*$/)) {
        // 真正的空 value (例: "key: ")
        fm[key] = "";
        currentKey = null;
        currentObj = null;
        continue;
      }
      if (value === "" && line.match(/^[^:]+:\s*$/)) {
        // 可能是嵌套 object 开始 (例: "metadata:")
        currentKey = key;
        currentObj = {};
        fm[key] = currentObj;
        continue;
      }
      // 顶层 string 值 (去掉首尾引号)
      fm[key] = value.replace(/^['"]|['"]$/g, "");
      currentKey = null;
      currentObj = null;
      continue;
    }
    // 多行 scalar 内容 (description: | 后的缩进行)
    // 只在 currentKey 指向一个 string 值 (不是 object) 时累加
    if (currentKey && /^\s+/.test(line) && line.trim().length > 0 && typeof fm[currentKey] === "string") {
      const content = line.replace(/^\s+/, "");
      // 如果之前已有内容, 加换行; 否则直接加
      const prev = fm[currentKey] || "";
      fm[currentKey] = prev ? `${prev}\n${content}` : content;
      continue;
    }
    // 嵌套 object: 缩进的 key: value
    const nestedMatch = line.match(/^\s{2,}([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/);
    if (nestedMatch && currentObj) {
      const k = nestedMatch[1];
      const v = nestedMatch[2].trim().replace(/^['"]|['"]$/g, "");
      currentObj[k] = v;
    }
    // 其他行 (空行/注释) 跳过
  }
  // scalar 内容如果有, 收尾去首尾空白
  for (const k of Object.keys(fm)) {
    if (typeof fm[k] === "string") {
      fm[k] = fm[k].trim();
    }
  }

  return {
    frontmatter: {
      name: fm.name || "",
      description: fm.description || "",
      license: fm.license,
      metadata: fm.metadata && typeof fm.metadata === "object" ? fm.metadata : undefined,
      "allowed-tools": fm["allowed-tools"],
    },
    body: body.trim(),
  };
}

// ============== 加载单 skill ==============

/**
 * 加载单个 skill
 * @param name kebab-case skill 名
 * @returns SkillDefinition 或 null (找不到)
 */
export async function loadSkill(name: string): Promise<SkillDefinition | null> {
  if (!name || typeof name !== "string") return null;

  // 找 SKILL.md 文件
  for (const searchRoot of getSkillSearchPaths()) {
    const skillDir = join(searchRoot, name);
    const skillFile = join(skillDir, "SKILL.md");
    if (!existsSync(skillFile)) continue;

    // 导入 skill: 仅 manifest 中存在且 enabled=true 才加载
    const isImportedRoot = searchRoot === getImportedSkillsDir();
    if (isImportedRoot) {
      const rec = getImportedRecord(name);
      if (!rec || rec.enabled === false) continue;
    }

    // mtime 检测
    let mtimeMs: number;
    try {
      const st = await stat(skillFile);
      mtimeMs = st.mtimeMs;
    } catch {
      mtimeMs = 0;
    }

    // 缓存检查
    const cached = cache.get(name);
    if (isCacheFresh(cached, name, mtimeMs)) {
      return cached!.def;
    }

    // 读 + 解析
    try {
      const raw = await readFile(skillFile, "utf-8");
      const { frontmatter, body } = parseFrontmatter(raw);

      // frontmatter.name 缺失就用目录名兜底
      if (!frontmatter.name) {
        frontmatter.name = name;
      }
      if (!frontmatter.description) {
        frontmatter.description = `Skill: ${name} (description 缺失, 请补 SKILL.md frontmatter)`;
      }

      const def: SkillDefinition = {
        name: frontmatter.name,
        description: frontmatter.description,
        body,
        frontmatter,
        source: skillFile,
        loadedAt: Date.now(),
        mtimeMs,
        dir: skillDir,
        imported: isImportedRoot,
      };

      cache.set(name, { def, cachedAt: Date.now() });
      return def;
    } catch (e: any) {
      // 读文件失败 (权限/损坏), 跳过这个路径
      console.error(`[skill-loader] loadSkill(${name}) failed at ${skillFile}: ${e?.message}`);
      continue;
    }
  }

  return null;
}

/**
 * 列出所有可用 skill: 项目内置 + 已启用的导入 skill
 * (不扫 ~/.ai-hunter/skills/ 全局, 那部分走 listAllSkills)
 */
export async function listSkills(): Promise<SkillDefinition[]> {
  const builtin = await listProjectSkills();
  const imported = await listImportedSkills();
  const seen = new Set(builtin.map((d) => d.name));
  const out = [...builtin];
  for (const def of imported) {
    if (seen.has(def.name)) continue;
    seen.add(def.name);
    out.push(def);
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

/**
 * 列出已启用的导入 skill (从 data/skills 目录 + manifest)
 */
export async function listImportedSkills(): Promise<SkillDefinition[]> {
  const dir = getImportedSkillsDir();
  if (!existsSync(dir)) return [];
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return [];
  }
  const out: SkillDefinition[] = [];
  for (const entry of entries) {
    if (entry.startsWith(".")) continue;
    const rec = getImportedRecord(entry);
    if (!rec || rec.enabled === false) continue;
    const skillFile = join(dir, entry, "SKILL.md");
    if (!existsSync(skillFile)) continue;
    const def = await loadSkill(entry);
    if (def && def.imported) out.push(def);
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

/**
 * v0.8.40+ M2-1: 列出所有 skill(项目内置 + 全局 ~/.ai-hunter/skills/)
 * 默认 listSkills 走白名单, listAllSkills 走全扫
 */
export async function listAllSkills(): Promise<SkillDefinition[]> {
  const seen = new Set<string>();
  const out: SkillDefinition[] = [];

  for (const searchRoot of getSkillSearchPaths()) {
    if (!existsSync(searchRoot)) continue;
    let entries: string[];
    try {
      entries = await readdir(searchRoot);
    } catch {
      continue;
    }
    for (const entry of entries) {
      // 跳过隐藏目录 (例: .DS_Store / .cache)
      if (entry.startsWith(".")) continue;
      const skillFile = join(searchRoot, entry, "SKILL.md");
      if (!existsSync(skillFile)) continue;
      if (seen.has(entry)) continue;
      seen.add(entry);
      const def = await loadSkill(entry);
      if (def) out.push(def);
    }
  }
  // 按 name 排序
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

/**
 * v0.8.40+ M2-1: 只列项目内置 skill(8 个白名单)
 *
 * 跟 listSkills() 区别: 不扫 ~/.ai-hunter/skills/ 全局, 只扫 <PROJECT_ROOT>/skills
 * 用于 SKILL_REGISTRY 白名单注册 / 小有 chat 实际可用 skill / 测试
 */
export async function listProjectSkills(): Promise<SkillDefinition[]> {
  const projectRoot = getBuiltinSkillsDir();
  if (!projectRoot || !existsSync(projectRoot)) return [];
  const out: SkillDefinition[] = [];
  let entries: string[];
  try {
    entries = await readdir(projectRoot);
  } catch {
    return [];
  }
  for (const entry of entries) {
    if (entry.startsWith(".")) continue;
    const skillFile = join(projectRoot, entry, "SKILL.md");
    if (!existsSync(skillFile)) continue;
    const def = await loadSkill(entry);
    if (def) out.push(def);
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

/**
 * 强制刷新缓存 (skill 文件改动后, 立即生效)
 */
export async function refreshSkillCache(): Promise<void> {
  cache.clear();
  // 重新加载所有
  await listSkills();
}

// ============== 调试用导出 ==============

/** 取 search paths (测试用) */
export function getSkillSearchPathsForTest(): readonly string[] {
  return getSkillSearchPaths();
}

/** 取项目根 (测试用) */
export function getProjectRootForTest(): string {
  return PROJECT_ROOT;
}

/** 清缓存 (测试用) */
export function _clearCacheForTest(): void {
  cache.clear();
}
