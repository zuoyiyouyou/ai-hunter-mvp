// AI Hunter · 小有随手记 (M2 周任务 #2, v0.8.50+)
// D-12 阶段 3 续: notebook.ts 385 行 拆 3 文件 - 3/3 (主入口, re-export 全部)
//
// 职责: 一句话文字归档 + LLM 1 维分类 (6 类) + 自动 title + 自动 tags
// 跟 M2-5 P1-3 完整笔记 (journal.ts) 区分: notebook 是飞书私聊/lh 端快速按钮, LLM 帮分类
//
// 文件拆分 (D-12 阶段 3 续, 2026-08-19):
//   - notebook.ts (本文件, ~70 行): re-export 全部
//   - notebook-types.ts (~100 行): 4 类型 + 3 常量
//   - notebook-core.ts (~330 行): 业务实现 + LLM 1 维分类 + 落 XiaoyouNote
//
// 1 个外部 import 路径不变:
//   - src/app/api/cron/xiaoyou-notebook/route.ts: import { ... } from "./notebook"

// ============== 导入 ==============

import {
  type NoteCategory,
  type ClassifyResult,
  type CreateNoteResult,
  type QuickNoteUserTarget,
  type CreateQuickNoteInput,
  type BatchCreateResult,
  NOTE_CATEGORIES,
  QUICK_NOTE_USER_TARGETS,
  DEFAULT_QUICK_NOTE_USER,
} from "./notebook-types";

import {
  classifyNoteContent,
  resolveWorkspaceIdForUser,
  createQuickNote,
  createQuickNoteForAllRoles,
} from "./notebook-core";

// ============== Re-export 1: 类型层 (4 类型 + 3 常量) ==============

export {
  type NoteCategory,
  type ClassifyResult,
  type CreateNoteResult,
  type QuickNoteUserTarget,
  type CreateQuickNoteInput,
  type BatchCreateResult,
  NOTE_CATEGORIES,
  QUICK_NOTE_USER_TARGETS,
  DEFAULT_QUICK_NOTE_USER,
};

// ============== Re-export 2: 业务层 (4 函数) ==============

export {
  classifyNoteContent,
  resolveWorkspaceIdForUser,
  createQuickNote,
  createQuickNoteForAllRoles,
};
