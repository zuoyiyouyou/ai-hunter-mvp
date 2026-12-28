// AI Hunter · 小有随手记 (M2 周任务 #2, v0.8.50+)
// D-12 阶段 3 续: notebook.ts 385 行 拆 3 文件 - 1/3 (类型层, 0 业务逻辑)
//
// 职责: 4 类型 + 3 常量, 全部 0 业务逻辑 (类型 + 常量 集中放)
//   - NoteCategory: 6 选 1 union (跟 XiaoyouNote schema 一致)
//   - ClassifyResult: LLM 1 维分类结果
//   - CreateNoteResult: 落库结果
//   - CreateQuickNoteInput: 单条入参
//   - BatchCreateResult: 批量结果
//   - QuickNoteUserTarget: 5 角色映射单元
//
// 文件拆分 (D-12 阶段 3 续, 2026-08-19):
//   - notebook.ts (主入口, ~70 行): re-export 全部
//   - notebook-types.ts (本文件, ~100 行): 4 类型 + 3 常量
//   - notebook-core.ts (~330 行): 业务实现 + LLM 1 维分类 + 落 XiaoyouNote

// ============== 类型定义 ==============

/** 6 种分类 (跟 XiaoyouNote schema 一致) */
export type NoteCategory =
  | "candidate"
  | "project"
  | "market"
  | "interview"
  | "followup"
  | "general";

/** LLM 分类结果 (1 维 JSON 输出) */
export interface ClassifyResult {
  category: NoteCategory;
  title: string;       // ≤30 字
  tags: string[];      // ≤5 个
  /** LLM 备注 (≤80 字, 解释分类理由, 失败时降级为空) */
  reason: string;
  /** 分类置信度 0-1, 失败时 0 */
  confidence: number;
  source: "llm" | "fallback";
  model: string | null;
  error?: string;
}

/** 落库结果 */
export interface CreateNoteResult {
  ok: boolean;
  noteId?: string;
  category?: NoteCategory;
  title?: string;
  tags?: string[];
  workspaceId?: string;
  userId?: string;
  classification?: ClassifyResult;
  durationMs?: number;
  errorKind?: "invalid_input" | "db_error" | "llm_unavailable" | "unknown";
  error?: string;
}

// ============== 5 角色映射 (跟 daily-report.ts 对齐) ==============

export interface QuickNoteUserTarget {
  userId: string;
  /** 5 角色中文标签 (给日志/卡片用) */
  label: string;
}

// ============== 常量 ==============

export const NOTE_CATEGORIES: NoteCategory[] = [
  "candidate",
  "project",
  "market",
  "interview",
  "followup",
  "general",
];

export const QUICK_NOTE_USER_TARGETS: QuickNoteUserTarget[] = [
  { userId: "u-1", label: "顾问" },
  { userId: "u-7", label: "组长" },
  { userId: "u-8", label: "老板" },
  { userId: "u-9", label: "管理员" },
  { userId: "u-10", label: "财务" },
];

/** 默认 user (维护者 u-9 admin 兜底, 跟 M2-#1 日报 cron 行为一致: 不传 userId 时归 u-9) */
export const DEFAULT_QUICK_NOTE_USER = "u-9";

// ============== 入参/批量结果 (跟函数紧密耦合, 集中放 types) ==============

export interface CreateQuickNoteInput {
  /** 文字一句话 (≤500 字, 会被截断) */
  text: string;
  /** 创建者 userId (不传则默认 u-9 admin 兜底) */
  userId?: string;
  /** 可选: 强制指定 category (LLM 跳过分类, 直接用这个) */
  forceCategory?: NoteCategory;
  /** 可选: 强制指定 tags (合并到 LLM 输出 tags) */
  extraTags?: string[];
}

export interface BatchCreateResult {
  total: number;
  success: number;
  failed: number;
  results: (CreateNoteResult & { targetUserId: string; targetLabel: string })[];
  durationMs: number;
}
