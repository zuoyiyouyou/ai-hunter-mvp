// AI Hunter · 小有 (Xiaoyou) 猎头知识库 - 主入口 (M2-6 / v0.8.41+ P1-4)
// D-12 阶段 3 续: knowledge-base.ts 1149 行 拆 3 文件 - 3/3 (主入口, re-export 全部)
//
// 职责: 7 个 tool 的业务实现层 — AgentTool 调这个, 不直接调 prisma
// 数据流: LLM tool_call → AgentTool → executeKnowledgeTool → handler → prisma + webSearch
//
// 鉴权矩阵 (跟 M1.4 tool-wrapper 一致, 角色 + workspace 隔离):
//   - xiaoyou_knowledge_create:   advisor / leader / boss / admin
//   - xiaoyou_knowledge_update:   leader / boss / admin (advisor 不能 update)
//   - xiaoyou_knowledge_delete:   boss / admin (其他人不能删)
//   - xiaoyou_knowledge_list / _get / _search / _history: advisor/leader/boss/admin
//   - finance 全部 no_permission (业务数据, 跟 add_communication 一致)
//
// 文件拆分 (D-12 阶段 3 续, 2026-08-19):
//   - knowledge-base.ts (本文件, ~80 行): re-export 全部
//   - knowledge-base-types.ts (~280 行): 类型 + Err + 5 validate + 3 serialize + getUserWorkspaceId
//   - knowledge-base-handlers.ts (~870 行): 7 handler + webSearch + executeKnowledgeTool 路由
//
// 1 个外部 import 路径不变:
//   - src/lib/xiaoyou/tools-handlers.ts: import { executeKnowledgeTool } from "./knowledge-base"

// ============== 导入 ==============

import {
  KNOWLEDGE_CATEGORIES,
  parseMetadata,
  serializeEntry,
  serializeVersion,
  validateCategory,
  validateTitle,
  validateContent,
  validateTags,
  validateConfidence,
  getUserWorkspaceId,
  Err,
  KnowledgeError,
  type CreateKnowledgeInput,
  type UpdateKnowledgeInput,
  type ListKnowledgeFilter,
  type SearchKnowledgeInput,
  type KnowledgeEntryOutput,
  type KnowledgeVersionOutput,
  type KnowledgeMetadata,
  type KnowledgeCategory,
  type WebSearchResult,
} from "./knowledge-base-types";

import {
  deriveSearchQuery,
  webSearch,
  _setWebSearchOverride,
  _resetWebSearchOverride,
  createKnowledge,
  updateKnowledge,
  listKnowledge,
  getKnowledge,
  searchKnowledge,
  deleteKnowledge,
  getKnowledgeHistory,
  executeKnowledgeTool,
} from "./knowledge-base-handlers";

// ============== Re-export 1: 工具层 (常量 + 序列化 + 校验 + 鉴权 + Err) ==============

export {
  KNOWLEDGE_CATEGORIES,
  parseMetadata,
  serializeEntry,
  serializeVersion,
  validateCategory,
  validateTitle,
  validateContent,
  validateTags,
  validateConfidence,
  getUserWorkspaceId,
  Err,
  KnowledgeError,
};

// ============== Re-export 2: 业务层 (类型 + 7 handler + 路由) ==============

export {
  type CreateKnowledgeInput,
  type UpdateKnowledgeInput,
  type ListKnowledgeFilter,
  type SearchKnowledgeInput,
  type KnowledgeEntryOutput,
  type KnowledgeVersionOutput,
  type KnowledgeMetadata,
  type KnowledgeCategory,
  type WebSearchResult,
  deriveSearchQuery,
  webSearch,
  _setWebSearchOverride,
  _resetWebSearchOverride,
  createKnowledge,
  updateKnowledge,
  listKnowledge,
  getKnowledge,
  searchKnowledge,
  deleteKnowledge,
  getKnowledgeHistory,
  executeKnowledgeTool,
};
