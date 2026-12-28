// AI Hunter · 小有 (Xiaoyou) 猎头知识库 - 类型定义
// D-12 阶段 3 续: knowledge-base.ts 1149 行 拆 3 文件 - 1/3 (类型 + Err class + serialize + validate + getUserWorkspaceId helper)
//
// 跟 src/lib/xiaoyou/tools-types.ts (D-12 阶段 3 续 tools.ts 拆 3 文件) 风格一致
//
// 拆分说明:
//   - knowledge-base.ts (主入口, ~80 行): re-export 全部 + executeKnowledgeTool 路由
//   - knowledge-base-types.ts (本文件, ~280 行): 类型 + Err + serialize + validate + getUserWorkspaceId
//   - knowledge-base-handlers.ts (~820 行): 7 handler 实现 + webSearch + deriveSearchQuery
//
// 1 个外部 import 路径完全不变 (向后兼容):
//   - src/lib/xiaoyou/tools-handlers.ts: import { executeKnowledgeTool } from "./knowledge-base" (主入口 re-export)

// ============== 类型定义 ==============

/** 知识分类 (跟 schema.prisma 注释一致) */
export const KNOWLEDGE_CATEGORIES = [
  "salary",      // 行业薪酬
  "persona",     // 候选人画像常识
  "company",     // 公司画像
  "channel",     // 寻访渠道经验
  "trend",       // 行业趋势
  "interview",   // 面试经验
  "general",     // 其他
] as const;
export type KnowledgeCategory = (typeof KNOWLEDGE_CATEGORIES)[number];

/** createKnowledge 入参 */
export interface CreateKnowledgeInput {
  category: KnowledgeCategory;
  title: string;
  content: string;
  tags?: string[];
  source?: string;
  confidence?: number;       // 0-100
  /** M2-6 富化: 创建时自动调 web_search 搜补充信息, 失败时降级 */
  enrichWithWebSearch?: boolean;
}

/** updateKnowledge 入参 */
export interface UpdateKnowledgeInput {
  /** 必填: 变更备注, 写到 KnowledgeVersion.changeNote */
  changeNote: string;
  category?: KnowledgeCategory;
  title?: string;
  content?: string;
  tags?: string[];
  source?: string;
  confidence?: number;
}

/** listKnowledge filter */
export interface ListKnowledgeFilter {
  category?: KnowledgeCategory;
  tag?: string;          // 单 tag 过滤
  search?: string;       // title/content 包含 (LIKE)
  /** 是否包含已软删的 (admin 调试用), 默认 false */
  includeDeleted?: boolean;
  /** 排序: "newest" (默认) / "oldest" / "recentlyUpdated" */
  sortBy?: "newest" | "oldest" | "recentlyUpdated";
  page?: number;         // 默认 1
  pageSize?: number;     // 默认 20, max 100
}

/** searchKnowledge 入参 (跟 listKnowledge 的 search 字段独立) */
export interface SearchKnowledgeInput {
  query: string;         // 必填, 全文搜索关键词
  category?: KnowledgeCategory;
  limit?: number;        // 默认 20, max 50
}

/** 输出的 knowledge entry (序列化, Date → ISO) */
export interface KnowledgeEntryOutput {
  id: string;
  workspaceId: string;
  category: string;
  title: string;
  content: string;
  tags: string[];
  source: string | null;
  confidence: number;
  version: number;
  createdById: string;
  metadata: KnowledgeMetadata | null;
  deletedAt: string | null;
  deletedById: string | null;
  createdAt: string;
  updatedAt: string;
  /** 可选: 创建人 / 最新变更人 名字 (e2e / UI 用) */
  createdByName?: string;
  lastChangedByName?: string;
}

/** KnowledgeVersion 序列化 */
export interface KnowledgeVersionOutput {
  id: string;
  entryId: string;
  version: number;
  content: string;
  title: string;
  changedById: string;
  changeNote: string | null;
  createdAt: string;
  changedByName?: string;
}

/** metadata 字段解析 (string → JSON) */
export interface KnowledgeMetadata {
  enrichmentStatus?: "enriched" | "skipped" | "failed";
  enrichmentQuery?: string;
  enrichmentSources?: Array<{ title: string; url: string; snippet: string }>;
  enrichedAt?: string;
  // 其他自定义字段
  [k: string]: any;
}

/** webSearch 返的搜索结果 (用于 enrich 补充信息) */
export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

// ============== Err class (内部错误, 携带 code + status) ==============

/** 内部错误类 (handler 内抛, 外面 catch 转 ToolResult) */
export class KnowledgeError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status: number = 400) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = "KnowledgeError";
  }
}

/** 兼容旧名 (原文件用 class Err, 拆完后改 KnowledgeError 避免冲突, 但保留别名向后兼容) */
export const Err = KnowledgeError;
export type Err = KnowledgeError;

// ============== getUserWorkspaceId helper ==============

import { prisma } from "../prisma";
import type { User } from "../data";

/** 取 user 的 workspaceId (admin 返 null bypass) */
export async function getUserWorkspaceId(user: User): Promise<string | null> {
  if (user.role === "admin") {
    // admin 可指定 workspace, 缺省走 ctx
    return null;  // admin workspace 隔离 bypass
  }
  const u = await prisma.user.findUnique({
    where: { id: user.id },
    select: { workspaceId: true },
  });
  return u?.workspaceId ?? null;
}

// ============== Helpers (parse/serialize) ==============

/** 解析 metadata 字段 (DB 存的是 JSON 字符串) */
export function parseMetadata(raw: string | null | undefined): KnowledgeMetadata | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** 序列化为 output (Date → ISO, JSON 字符串 → 数组) */
export function serializeEntry(entry: any): KnowledgeEntryOutput {
  let tags: string[] = [];
  if (entry.tags) {
    try {
      const t = JSON.parse(entry.tags);
      if (Array.isArray(t)) tags = t.filter((x) => typeof x === "string");
    } catch { /* ignore */ }
  }
  return {
    id: entry.id,
    workspaceId: entry.workspaceId,
    category: entry.category,
    title: entry.title,
    content: entry.content,
    tags,
    source: entry.source ?? null,
    confidence: entry.confidence,
    version: entry.version,
    createdById: entry.createdById,
    metadata: parseMetadata(entry.metadata),
    deletedAt: entry.deletedAt ? entry.deletedAt.toISOString() : null,
    deletedById: entry.deletedById ?? null,
    createdAt: entry.createdAt.toISOString(),
    updatedAt: entry.updatedAt.toISOString(),
    createdByName: entry.createdBy?.name,
    lastChangedByName: entry.lastChangedBy?.name,
  };
}

/** 序列化为 version output */
export function serializeVersion(v: any): KnowledgeVersionOutput {
  return {
    id: v.id,
    entryId: v.entryId,
    version: v.version,
    content: v.content,
    title: v.title,
    changedById: v.changedById,
    changeNote: v.changeNote ?? null,
    createdAt: v.createdAt.toISOString(),
    changedByName: v.changedBy?.name,
  };
}

// ============== Validate helpers (5 个, 跟原文件 100% 一致) ==============

/** 校验 category (白名单: 7 个固定值) */
export function validateCategory(category: string): KnowledgeCategory {
  if (!KNOWLEDGE_CATEGORIES.includes(category as KnowledgeCategory)) {
    throw new KnowledgeError("invalid_category", `category 必须是 ${KNOWLEDGE_CATEGORIES.join("/")} 之一, 实际: ${category}`);
  }
  return category as KnowledgeCategory;
}

/** 校验 title (≤ 200 字) */
export function validateTitle(title: string): string {
  if (!title || typeof title !== "string") {
    throw new KnowledgeError("missing_title", "title 必填且是非空字符串");
  }
  const trimmed = title.trim();
  if (trimmed.length === 0) {
    throw new KnowledgeError("missing_title", "title 不能是纯空白");
  }
  if (trimmed.length > 200) {
    throw new KnowledgeError("title_too_long", `title 不能超过 200 字, 实际: ${trimmed.length}`);
  }
  return trimmed;
}

/** 校验 content (≤ 50000 字) */
export function validateContent(content: string): string {
  if (!content || typeof content !== "string") {
    throw new KnowledgeError("missing_content", "content 必填且是非空字符串");
  }
  if (content.length > 50000) {
    throw new KnowledgeError("content_too_long", `content 不能超过 50000 字, 实际: ${content.length}`);
  }
  return content;
}

/** 校验 tags (数组, ≤ 20 个, 每个 ≤ 50 字, 去重) */
export function validateTags(tags: any): string[] | undefined {
  if (tags === undefined || tags === null) return undefined;
  if (!Array.isArray(tags)) {
    throw new KnowledgeError("invalid_tags", "tags 必须是字符串数组");
  }
  if (tags.length > 20) {
    throw new KnowledgeError("too_many_tags", `tags 数量不能超过 20, 实际: ${tags.length}`);
  }
  const cleaned = tags
    .filter((t) => typeof t === "string" && t.trim().length > 0)
    .map((t) => t.trim().slice(0, 50));
  return Array.from(new Set(cleaned));
}

/** 校验 confidence (0-100, 默认 80) */
export function validateConfidence(c: any): number {
  if (c === undefined || c === null) return 80;
  const n = Number(c);
  if (!Number.isFinite(n) || n < 0 || n > 100) {
    throw new KnowledgeError("invalid_confidence", "confidence 必须是 0-100 的数字");
  }
  return Math.round(n);
}
