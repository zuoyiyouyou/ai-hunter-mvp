// AI Hunter · 小有 (Xiaoyou) Skill Registry (M2-1 / v0.8.40+)
//
// 职责: skill 元数据 + 鉴权矩阵 + 配额
// 跟 xiaoyou/tool-wrapper.ts 的 TOOL_ROLE_MATRIX 一致的设计思路,
// 但专门给 skill (M2-1 新增 8 个) 用
//
// 数据结构:
//   - SKILL_REGISTRY: name → SkillMeta (硬编码, 跟 skills/<name>/SKILL.md 同步)
//   - 动态查找 fallback: 加载 SKILL.md 后, 用 frontmatter.metadata 补充 (author/version)
//
// 暴露:
//   - getSkillMeta(name): SkillMeta | null
//   - isAuthorized(skillName, userRole, workspaceId): boolean
//   - checkRateLimit(skillName, userId): boolean  (内存 LRU, DB LLMUsageLog 兜底)
//   - recordSkillCall(skillName, userId): void     (写统计, 给 rate limit 用)
//
// 复用:
//   - src/lib/xiaoyou/tool-wrapper.ts: SafeToolResult 错误格式
//   - 角色枚举: User["role"] = "advisor" | "leader" | "boss" | "admin" | "finance"

import type { User } from "../data";
import { listImportedRecords, type ImportedSkillRecord } from "../skills/manifest";

// ============== 类型 ==============

/** skill 类别 (按业务领域分) */
export type SkillCategory =
  | "notification"  // 通知 (飞书 P1 / 卡片)
  | "calendar"      // 日历
  | "email"         // 邮件
  | "contact"       // 通讯录
  | "search"        // 搜索
  | "devops"        // 开发 (git/gh)
  | "monitoring"    // 监控 (LLM quota/alert)
  | "task"          // 任务管理
  | "imported";     // admin 导入的只读文本 skill

/** skill 元数据 */
export interface SkillMeta {
  name: string;
  description: string;
  /** skill 类别 */
  category: SkillCategory;
  /** 允许调用的角色 (空数组 = 任何角色都能用) */
  requiredRoles: ReadonlyArray<User["role"]>;
  /** workspace 白名单 (空数组 = 不限 workspace, 任何 ws 都能用)
   *  "global" 表示跨 workspace (例: notify-feishu 给管理员发通知) */
  requiredWorkspaces: ReadonlyArray<string> | "global";
  /** 每用户每分钟最大调用次数 (rate limit)
   *  0 或 undefined = 不限 */
  rateLimit?: number;
  /** 风险等级 (影响 UI 提示, 不影响功能) */
  riskLevel: "low" | "medium" | "high";
  /** skill 入口文件 (相对 skill 目录) */
  entry: string;
  /** 标签 (给 UI 分类展示) */
  tags: string[];
}

// ============== Registry ==============

/**
 * 8 个 skill 的完整注册表 (跟 skills/<name>/SKILL.md 一一对应)
 *
 * 字段设计:
 *   - requiredRoles: 业务上"谁需要这个 skill"
 *   - requiredWorkspaces: 业务上"哪些 workspace 用得上" (例: ws-default-001 / ws-demo-001 / global)
 *   - rateLimit: 防止 spam (LLM quota / 飞书 quota 限制)
 *   - riskLevel: 高危 skill (写操作) 给 UI 提示
 *
 * 决策记录 (M2-1 维护者拍板 2026-08-01):
 *   - notify-feishu: 所有角色可用 (admin/leader 收到 P1 通知)
 *   - lark-calendar: 业务 4 角色 (advisor/leader/boss/admin), finance 也能查
 *   - lark-mail: 业务 4 角色 (候选人/客户邮件, 跟业务强绑定)
 *   - lark-contact: 业务 4 角色 (查内部通讯录)
 *   - web-search: 所有角色 (公开信息, 无业务风险)
 *   - github-cli: 仅 admin/leader (代码操作, 风险高)
 *   - minimax-quota-guard: 仅 admin (监控告警, 跟普通用户无关)
 *   - lark-task: 业务 4 角色 (任务管理)
 */
export const SKILL_REGISTRY: Record<string, SkillMeta> = {
  "notify-feishu": {
    name: "notify-feishu",
    description: "发飞书 P1 卡片通知到指定用户/群",
    category: "notification",
    requiredRoles: ["advisor", "leader", "boss", "admin", "finance"],
    requiredWorkspaces: "global",
    rateLimit: 20,
    riskLevel: "medium",
    entry: "index.mjs",
    tags: ["feishu", "notification", "P1", "card"],
  },
  "lark-calendar": {
    name: "lark-calendar",
    description: "飞书日历增删改查 (list/create/update/delete/get event)",
    category: "calendar",
    requiredRoles: ["advisor", "leader", "boss", "admin", "finance"],
    requiredWorkspaces: "global",
    rateLimit: 30,
    riskLevel: "medium",
    entry: "index.mjs",
    tags: ["feishu", "calendar", "lark"],
  },
  "lark-mail": {
    name: "lark-mail",
    description: "飞书邮箱草稿/发送/读取/回复/转发",
    category: "email",
    requiredRoles: ["advisor", "leader", "boss", "admin"],
    requiredWorkspaces: "global",
    rateLimit: 20,
    riskLevel: "high",
    entry: "index.mjs",
    tags: ["feishu", "mail", "lark"],
  },
  "lark-contact": {
    name: "lark-contact",
    description: "飞书通讯录按姓名/open_id/邮箱查",
    category: "contact",
    requiredRoles: ["advisor", "leader", "boss", "admin"],
    requiredWorkspaces: "global",
    rateLimit: 60,
    riskLevel: "low",
    entry: "index.mjs",
    tags: ["feishu", "contact", "lark"],
  },
  "web-search": {
    name: "web-search",
    description: "Web 搜索 (走 minimax web_search 工具 / DuckDuckGo)",
    category: "search",
    requiredRoles: ["advisor", "leader", "boss", "admin", "finance"],
    requiredWorkspaces: "global",
    rateLimit: 30,
    riskLevel: "low",
    entry: "index.mjs",
    tags: ["search", "web", "public"],
  },
  "github-cli": {
    name: "github-cli",
    description: "GitHub CLI 包装 (clone/pr/issue/repo)",
    category: "devops",
    requiredRoles: ["admin", "leader"],
    requiredWorkspaces: "global",
    rateLimit: 10,
    riskLevel: "high",
    entry: "index.mjs",
    tags: ["github", "gh", "devops"],
  },
  "minimax-quota-guard": {
    name: "minimax-quota-guard",
    description: "查 LLM key 配额, 80%/95% 告警 (走 src/lib/llm-key-manager)",
    category: "monitoring",
    requiredRoles: ["admin"],
    requiredWorkspaces: "global",
    rateLimit: 10,
    riskLevel: "low",
    entry: "index.mjs",
    tags: ["monitoring", "llm", "quota", "alert"],
  },
  "lark-task": {
    name: "lark-task",
    description: "飞书任务/清单管理 (create/list/complete/search)",
    category: "task",
    requiredRoles: ["advisor", "leader", "boss", "admin"],
    requiredWorkspaces: "global",
    rateLimit: 20,
    riskLevel: "medium",
    entry: "index.mjs",
    tags: ["feishu", "task", "lark"],
  },
};

// ============== 导入 skill 动态 meta ==============
//
// 导入 skill 的元数据来自 <导入目录>/.index.json (manifest), 不用数据库。
// 不做进程内长缓存: Next 多 route bundle 下缓存失效会不同步, manifest 很小, 按需读取即可。
// 只返回 enabled=true 的记录, 停用的 skill 不出现在注册表 / 鉴权里。

const VALID_IMPORTED_ROLES: ReadonlyArray<User["role"]> = ["advisor", "leader", "boss", "admin", "finance"];

function importedRecordToMeta(rec: ImportedSkillRecord): SkillMeta {
  const roles = (rec.roles || []).filter((r): r is User["role"] =>
    (VALID_IMPORTED_ROLES as readonly string[]).includes(r),
  );
  return {
    name: rec.name,
    description: rec.description,
    category: "imported",
    requiredRoles: roles,
    requiredWorkspaces: "global",
    rateLimit: 0,
    riskLevel: "low",
    entry: "",
    tags: ["imported"],
  };
}

function getDynamicSkillMetas(): Map<string, SkillMeta> {
  const map = new Map<string, SkillMeta>();
  try {
    for (const rec of listImportedRecords()) {
      if (!rec.enabled) continue;
      map.set(rec.name, importedRecordToMeta(rec));
    }
  } catch {
    // manifest 读失败视为无导入 skill
  }
  return map;
}

// ============== 鉴权 ==============

/**
 * 取 skill 元数据
 * 先查内置 SKILL_REGISTRY, 查不到再回落到导入 skill 的 manifest 动态 meta
 * @param name skill 名
 */
export function getSkillMeta(name: string): SkillMeta | null {
  if (SKILL_REGISTRY[name]) return SKILL_REGISTRY[name];
  return getDynamicSkillMetas().get(name) || null;
}

/**
 * 检查 user 是否被授权调用该 skill
 * 规则:
 *   1. skill 必须存在 registry
 *   2. user.role 必须在 requiredRoles 列表
 *   3. requiredWorkspaces="global" → 通过
 *      否则 user.workspaceId 必须在列表
 *
 * @param skillName skill 名
 * @param userRole user 角色
 * @param workspaceId user 所在 workspace (optional, 缺省视为 "global")
 */
export function isAuthorized(
  skillName: string,
  userRole: User["role"],
  workspaceId?: string | null,
): boolean {
  const meta = getSkillMeta(skillName);
  if (!meta) return false;
  if (meta.requiredRoles.length > 0 && !meta.requiredRoles.includes(userRole)) {
    return false;
  }
  if (meta.requiredWorkspaces === "global") return true;
  if (!workspaceId) return false;  // workspace 限制 + 没 ws → 拒绝
  return meta.requiredWorkspaces.includes(workspaceId);
}

/**
 * 列出所有 skill (内置 + 已启用的导入 skill, 供 admin UI / 调试)
 */
export function listAllSkills(): SkillMeta[] {
  const builtin = Object.values(SKILL_REGISTRY);
  const dynamic = Array.from(getDynamicSkillMetas().values());
  return [...builtin, ...dynamic].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * 按 category 过滤
 */
export function listSkillsByCategory(category: SkillCategory): SkillMeta[] {
  return listAllSkills().filter((s) => s.category === category);
}

/**
 * 按角色过滤: 这个 user 能看到的 skill 列表
 */
export function listSkillsForRole(userRole: User["role"], workspaceId?: string | null): SkillMeta[] {
  return listAllSkills().filter((s) => isAuthorized(s.name, userRole, workspaceId));
}

// ============== Rate Limit ==============

/**
 * 内存 LRU: skillName + userId → 滑动窗口调用次数
 * 用 Map<key, Array<timestamp>>, 自动清理 > 60s 前的记录
 *
 * 简化版: 不分多次窗口, 用单一滑动窗口 (60s 内最多 N 次)
 * 业务够用, 不引入 lru-cache 依赖
 */
const RATE_WINDOW_MS = 60 * 1000;  // 1 min
const callHistory: Map<string, number[]> = new Map();

/** rate limit key */
function rateKey(skillName: string, userId: string): string {
  return `${skillName}::${userId}`;
}

/**
 * 检查 + 记录一次调用
 * 走滑动窗口: 60s 内调用次数 < rateLimit 才允许
 *
 * 兜底 (DB 路径): 当 rate limit 配置为 0 (无限) 时, 直接通过
 * 当 skill 没在 registry (meta.rateLimit undefined) 时, 默认通过
 *
 * @returns true = 允许调用 (并已记录), false = 超限拒绝
 */
export function checkRateLimit(skillName: string, userId: string): boolean {
  const meta = getSkillMeta(skillName);
  if (!meta) return true;  // 未知 skill 不限
  const limit = meta.rateLimit ?? 0;
  if (limit <= 0) return true;  // 没设限 → 通过

  const key = rateKey(skillName, userId);
  const now = Date.now();
  const arr = callHistory.get(key) || [];
  // 清理过期
  const recent = arr.filter((t) => now - t < RATE_WINDOW_MS);
  if (recent.length >= limit) {
    callHistory.set(key, recent);
    return false;
  }
  recent.push(now);
  callHistory.set(key, recent);
  return true;
}

/**
 * 取当前 rate limit 状态 (调试 / 监控用)
 */
export function getRateLimitStatus(skillName: string, userId: string): {
  limit: number;
  used: number;
  remaining: number;
  windowResetMs: number;
} {
  const meta = getSkillMeta(skillName);
  const limit = meta?.rateLimit ?? 0;
  const key = rateKey(skillName, userId);
  const now = Date.now();
  const arr = callHistory.get(key) || [];
  const recent = arr.filter((t) => now - t < RATE_WINDOW_MS);
  // 最早一条的时间 + 60s = 窗口重置时间
  const oldest = recent[0] ?? now;
  return {
    limit,
    used: recent.length,
    remaining: Math.max(0, limit - recent.length),
    windowResetMs: Math.max(0, RATE_WINDOW_MS - (now - oldest)),
  };
}

/**
 * 重置某 user 的 rate limit (admin 调试用)
 */
export function resetRateLimit(skillName?: string, userId?: string): void {
  if (skillName && userId) {
    callHistory.delete(rateKey(skillName, userId));
  } else if (skillName) {
    // 清该 skill 所有 user
    const prefix = `${skillName}::`;
    for (const k of callHistory.keys()) {
      if (k.startsWith(prefix)) callHistory.delete(k);
    }
  } else {
    callHistory.clear();
  }
}

// ============== 调试用导出 ==============

/** 取 registry 全部 entry (测试用, 不应修改) */
export function _getRegistryForTest(): Record<string, SkillMeta> {
  return SKILL_REGISTRY;
}

/** 清 rate limit 缓存 (测试用) */
export function _clearRateLimitForTest(): void {
  callHistory.clear();
}
