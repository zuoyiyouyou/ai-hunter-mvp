// AI Hunter · 小有 (Xiaoyou) 随手记 (Journal) 模块 (M2-5 / v0.8.40+)
// D-12 阶段 3 续: journal.ts 722 行 拆 3 文件 - 3/3 (主入口, re-export 全部)
//
// 职责: 5 个 tool 的业务实现: createNote / listNotes / getNote / updateNote / deleteNote
// 软删: deleteNote 不真删, 加 deletedAt 字段
// web-search 集成: createNote 时 searchWeb=true → 调 ai-hunter web-search skill
//
// 文件拆分 (D-12 阶段 3 续, 2026-08-19):
//   - journal.ts (本文件, ~80 行): re-export 全部
//   - journal-types.ts (~150 行): 7 类型 + NOTE_CATEGORIES + 1 测试 helper
//   - journal-core.ts (~620 行): 5 tool 业务 + checkNoteEditPermission + callWebSearch
//
// 1 个外部 import 路径不变:
//   - src/lib/xiaoyou/tools-handlers.ts: import { ... } from "./journal"

// ============== 导入 ==============

import {
  type NoteCategory,
  type CreateNoteInput,
  type ListNotesFilter,
  type UpdateNotePatch,
  type NoteView,
  type WebSearchResult,
  type WebSearchMeta,
  NOTE_CATEGORIES,
  _getWebSearchPathForTest,
} from "./journal-types";

import {
  checkNoteEditPermission,
  callWebSearch,
  createNote,
  listNotes,
  getNote,
  updateNote,
  deleteNote,
} from "./journal-core";

// ============== Re-export 1: 类型层 (7 类型 + 1 常量 + 1 helper) ==============

export {
  type NoteCategory,
  type CreateNoteInput,
  type ListNotesFilter,
  type UpdateNotePatch,
  type NoteView,
  type WebSearchResult,
  type WebSearchMeta,
  NOTE_CATEGORIES,
  _getWebSearchPathForTest,
};

// ============== Re-export 2: 业务层 (2 helper + 5 tool) ==============

export {
  checkNoteEditPermission,
  callWebSearch,
  createNote,
  listNotes,
  getNote,
  updateNote,
  deleteNote,
};
