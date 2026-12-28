// AI Hunter · 小有 (Xiaoyou) 随手记 (Journal) · 类型层 (D-12 阶段 3 续, 2026-08-19)
// journal.ts 722 行 拆 3 文件 - 1/3
//
// 职责: 7 类型 + NOTE_CATEGORIES 常量 + 1 测试 helper
// 0 业务逻辑, 0 prisma 依赖 (可纯单测)
//
// 文件拆分:
//   - journal-types.ts (本文件, ~150 行): 7 类型 + NOTE_CATEGORIES + 1 测试 helper
//   - journal-core.ts (~620 行): 5 tool 业务 + checkNoteEditPermission + callWebSearch
//   - journal.ts (~80 行): re-export 全部

import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// ============== 路径常量 (供 core + test helper 共用) ==============

/** 工具根 (从 import.meta.url 反推, 不依赖 cwd) */
const TOOL_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** web-search skill 路径 */
const WEB_SEARCH_SKILL = join(TOOL_ROOT, "skills", "web-search", "index.mjs");

// ============== 类型定义 (7 个) ==============

/** 6 种分类 (跟 schema 一致) */
export type NoteCategory =
  | "candidate"
  | "project"
  | "market"
  | "interview"
  | "followup"
  | "general";

export const NOTE_CATEGORIES: NoteCategory[] = [
  "candidate",
  "project",
  "market",
  "interview",
  "followup",
  "general",
];

/** createNote 入参 */
export interface CreateNoteInput {
  title: string;
  content: string;
  category: NoteCategory;
  candidateId?: string;
  projectId?: string;
  tags?: string[];
  pinned?: boolean;
  /** 走 web-search 搜补充信息 (ai-hunter web-search skill) */
  searchWeb?: boolean;
  /** web-search 自定义 query (不传则根据 candidateId 自动拼 "候选人 + 公司") */
  webSearchQuery?: string;
}

/** listNotes filter */
export interface ListNotesFilter {
  category?: NoteCategory;
  candidateId?: string;
  projectId?: string;
  pinned?: boolean;
  /** 默认 true: 排除软删的, false: 包含软删的 (admin 调试用) */
  includeDeleted?: boolean;
  limit?: number;
  offset?: number;
}

/** updateNote patch */
export interface UpdateNotePatch {
  title?: string;
  content?: string;
  category?: NoteCategory;
  tags?: string[] | null;
  pinned?: boolean;
  candidateId?: string | null;
  projectId?: string | null;
}

/** 笔记返回结构 (prisma 转 plain object, 给 LLM/前端用) */
export interface NoteView {
  id: string;
  workspaceId: string;
  userId: string;
  candidateId: string | null;
  projectId: string | null;
  category: string;
  title: string;
  content: string;
  tags: string[];
  pinned: boolean;
  metadata: Record<string, any> | null;
  lastEditorId: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  deletedBy: string | null;
}

/** web-search 搜索结果 (跟 skills/web-search/index.mjs 输出对齐) */
export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
  source: string;
}

/** web-search metadata (存到 note.metadata) */
export interface WebSearchMeta {
  webSearch: {
    query: string;
    results: WebSearchResult[];
    usedAt: string;  // ISO
    skipped: boolean;
    skipReason?: string;
  };
}

// ============== 测试 helper (1 个) ==============

/** 暴露 web-search skill 路径 (测试用) */
export function _getWebSearchPathForTest(): string {
  return WEB_SEARCH_SKILL;
}
