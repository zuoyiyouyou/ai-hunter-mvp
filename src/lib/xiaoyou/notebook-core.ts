// AI Hunter · 小有随手记 (M2 周任务 #2, v0.8.50+)
// D-12 阶段 3 续: notebook.ts 385 行 拆 3 文件 - 2/3 (业务层, 4 函数 + LLM 1 维分类)
//
// 职责:
//   1) 一句话文字归档 (飞书私聊/lh 端快速按钮入口)
//   2) LLM 1 维分类: 6 类 (candidate/project/market/interview/followup/general)
//      + 自动 title (≤30 字) + 自动 tags (≤5 个)
//   3) 落 XiaoyouNote 表 (v0.8.40 M2-5 已建, schema.prisma 末尾)
//
// 跟 M2-5 P1-3 完整笔记 (lh 端完整编辑器) 区分:
//   - M2-5: 完整编辑器, 顾问自己选 category/title/content/tags, 走 journal.ts
//   - M2-#2 (本模块): 文字一句话快录, LLM 帮分类 + 起标题 + 起标签, 适合飞书私聊/移动端快记
//
// 数据流:
//   1. 入参 { text, userId? } (userId 不传则默认 u-9 维护者 admin 兜底)
//   2. LLM classifyNoteContent(text) → { category, title, tags }
//   3. prisma.xiaoyouNote.create({workspaceId, userId, category, title, content, tags})
//   4. 返 { ok, noteId, category, title, tags, durationMs }
//
// 错误兜底 (跨项目铁律):
//   - DB 失败: 返 db_error
//   - LLM 失败: 返 llm_unavailable (但不影响卡片生成, 走 fallback category=general + title=text 前 30 字)
//   - 无效入参: 返 invalid_input (text 为空/超长)
//
// 复用 (不修改):
//   - src/lib/prisma.ts: prisma client
//   - src/lib/llm.ts: llmChat + safeJsonParse (clientPool + SmartFailover 走这里)
//   - prisma.xiaoyouNote: model (prisma/schema.prisma 1664 行, M2-5 阶段已建)
//   - 5 角色映射: 跟 daily-report.ts DAILY_REPORT_TARGETS 对齐
//
// 文件拆分 (D-12 阶段 3 续, 2026-08-19):
//   - notebook.ts (主入口, ~70 行): re-export 全部
//   - notebook-types.ts (~100 行): 4 类型 + 3 常量
//   - notebook-core.ts (本文件, ~330 行): 业务实现 + LLM 1 维分类 + 落 XiaoyouNote

import { prisma } from "../prisma";
import { llmChat, safeJsonParse } from "../llm";
import {
  NOTE_CATEGORIES,
  QUICK_NOTE_USER_TARGETS,
  DEFAULT_QUICK_NOTE_USER,
  type NoteCategory,
  type ClassifyResult,
  type CreateNoteResult,
  type CreateQuickNoteInput,
  type BatchCreateResult,
} from "./notebook-types";

// ============== LLM 分类 Prompt ==============

const SYSTEM_PROMPT_CLASSIFY = `你是 AI Hunter 的"小有"智能助理,负责给顾问随手记的一句话文字做自动分类。

任务: 读一段中文一句话笔记, 输出 1 个最匹配的分类 (6 选 1), 提炼标题 (≤30 字), 提取 1-5 个关键标签。

风格: 客观、简洁、不夸张, 不用 emoji (维护者 7/30 拍板严禁 emoji)。

6 种分类语义:
- candidate: 候选人相关 (候选人的意向/背景/评价/动态)
- project:   项目相关 (项目预算/客户/岗位/进度)
- market:    市场观察 (行业趋势/公司动态/薪酬行情)
- interview: 面试相关 (面试时间/面试官/题目/反馈)
- followup:  跟进相关 (待办/催办/超时/承诺)
- general:   其他通用 (个人备忘/工作感想/与上述 5 类都不匹配的)

严格按 JSON Schema 输出 (jsonMode=true, 不要有 JSON 外的任何文字, 不要 markdown 代码块):
{
  "category": "candidate" | "project" | "market" | "interview" | "followup" | "general",
  "title": "≤30 字的标题, 体现核心信息",
  "tags": ["1-5 个简短标签, 用于快速检索, 不含 # 符号"],
  "reason": "≤80 字, 解释为什么分到这个类别",
  "confidence": 0.0-1.0 (分类置信度)
}`;

/**
 * LLM 一维分类: 输入一句话文字, 输出 { category, title, tags, reason, confidence }
 * 失败降级: category=general + title=text.slice(0, 30) + tags=[] + confidence=0
 */
export async function classifyNoteContent(text: string): Promise<ClassifyResult> {
  const cleaned = (text || "").trim().slice(0, 500);  // 入参控 500 字 (避免 LLM 上下文爆)
  if (!cleaned) {
    return {
      category: "general",
      title: "(空笔记)",
      tags: [],
      reason: "输入文本为空",
      confidence: 0,
      source: "fallback",
      model: null,
      error: "empty_input",
    };
  }

  const userPrompt = `原文 (≤500 字):
"""
${cleaned}
"""

请按 JSON Schema 输出分类结果。`;

  try {
    const raw = await llmChat(SYSTEM_PROMPT_CLASSIFY, userPrompt, {
      temperature: 0.2,  // 低温度, 分类任务要稳
      jsonMode: true,
      maxTokens: 300,    // 1 维 JSON 不需要太多 token
    });
    const parsed = safeJsonParse<Partial<ClassifyResult>>(raw);

    // 校验 category 是否合法
    const category: NoteCategory = NOTE_CATEGORIES.includes(parsed.category as NoteCategory)
      ? (parsed.category as NoteCategory)
      : "general";

    // 校验 title (兜底取原文前 30 字)
    const titleRaw = (parsed.title || "").trim();
    const title = titleRaw ? titleRaw.slice(0, 30) : cleaned.slice(0, 30);

    // 校验 tags (1-5 个, 去重)
    const tagsRaw = Array.isArray(parsed.tags) ? parsed.tags : [];
    const tags: string[] = [...new Set(
      tagsRaw
        .filter((t: any) => typeof t === "string" && t.trim().length > 0)
        .map((t: string) => t.trim().replace(/^#/, ""))
        .slice(0, 5),
    )];

    // 校验 confidence
    const conf = typeof parsed.confidence === "number"
      ? Math.max(0, Math.min(1, parsed.confidence))
      : 0.7;

    return {
      category,
      title,
      tags,
      reason: (parsed.reason || "").slice(0, 80),
      confidence: conf,
      source: "llm",
      model: "minimax-failover",
    };
  } catch (e: any) {
    console.error("[notebook] LLM 分类失败, 降级 fallback:", e?.message || e);
    return {
      category: "general",
      title: cleaned.slice(0, 30),
      tags: [],
      reason: "LLM 调用失败, 降级为通用分类",
      confidence: 0,
      source: "fallback",
      model: null,
      error: e?.message || String(e),
    };
  }
}

// ============== workspaceId 解析 ==============

/**
 * 给定 userId, 查 prisma user 的 workspaceId
 * 失败兜底: 返第一个 active workspace (跟 daily-report 一致, v0.8.48 多角色改造后)
 */
export async function resolveWorkspaceIdForUser(userId: string): Promise<string | null> {
  try {
    const user = await (prisma as any).user.findUnique({
      where: { id: userId },
      select: { workspaceId: true, status: true },
    });
    if (user?.workspaceId) return user.workspaceId;

    // 兜底: 第一个 workspace
    const ws = await (prisma as any).workspace.findFirst({
      select: { id: true },
      take: 1,
    });
    return ws?.id || null;
  } catch (e: any) {
    console.error("[notebook] resolveWorkspaceId 失败:", e?.message || e);
    return null;
  }
}

// ============== 主入口: 一句话创建随手记 ==============

export async function createQuickNote(input: CreateQuickNoteInput): Promise<CreateNoteResult> {
  const start = Date.now();

  // 1) 入参校验
  const text = (input.text || "").trim();
  if (!text) {
    return {
      ok: false,
      errorKind: "invalid_input",
      error: "text 不能为空",
      durationMs: Date.now() - start,
    };
  }
  if (text.length > 500) {
    return {
      ok: false,
      errorKind: "invalid_input",
      error: "text 超过 500 字限制 (实际 " + text.length + " 字)",
      durationMs: Date.now() - start,
    };
  }

  const userId = input.userId || DEFAULT_QUICK_NOTE_USER;

  // 2) 解析 workspaceId
  const workspaceId = await resolveWorkspaceIdForUser(userId);
  if (!workspaceId) {
    return {
      ok: false,
      errorKind: "db_error",
      error: "无法解析 user.workspaceId, db 可能异常",
      durationMs: Date.now() - start,
    };
  }

  // 3) LLM 分类 (forceCategory 跳过 LLM)
  let classification: ClassifyResult;
  if (input.forceCategory && NOTE_CATEGORIES.includes(input.forceCategory)) {
    // 强制分类: 不调 LLM, 直接用
    classification = {
      category: input.forceCategory,
      title: text.slice(0, 30),
      tags: [],
      reason: "forceCategory 跳过 LLM 分类",
      confidence: 1,
      source: "fallback",
      model: null,
    };
  } else {
    classification = await classifyNoteContent(text);
  }

  // 4) 合并 extraTags
  const finalTags = [...classification.tags];
  if (Array.isArray(input.extraTags)) {
    for (const t of input.extraTags) {
      if (typeof t === "string" && t.trim().length > 0) {
        const clean = t.trim().replace(/^#/, "");
        if (!finalTags.includes(clean) && finalTags.length < 5) {
          finalTags.push(clean);
        }
      }
    }
  }

  // 5) 落库
  try {
    const created = await (prisma as any).xiaoyouNote.create({
      data: {
        workspaceId,
        userId,
        category: classification.category,
        title: classification.title,
        content: text,        // 原文当 content
        tags: finalTags.length > 0 ? JSON.stringify(finalTags) : null,
        pinned: false,
        lastEditorId: userId, // 创建者即最后编辑者
      },
    });

    return {
      ok: true,
      noteId: created.id,
      category: classification.category,
      title: classification.title,
      tags: finalTags,
      workspaceId,
      userId,
      classification,
      durationMs: Date.now() - start,
    };
  } catch (e: any) {
    console.error("[notebook] 落库失败:", e?.message || e);
    return {
      ok: false,
      errorKind: "db_error",
      error: e?.message || String(e),
      classification,
      durationMs: Date.now() - start,
    };
  }
}

// ============== 批量入口: 给 5 角色逐个 (cron 模式) ==============

/**
 * cron 批处理: 给 5 角色各跑一遍 (适配 M2 周统一节奏)
 * 实际场景: 飞书私聊/lh 端随手记大多走单条 (createQuickNote), 这个 batch 留给:
 *   - e2e 测试: 5 角色同时跑
 *   - 未来: cron 批导入 (邮件/IMAP 自动归档等)
 */
export async function createQuickNoteForAllRoles(
  text: string,
  forceCategory?: NoteCategory,
): Promise<BatchCreateResult> {
  const start = Date.now();
  const results: (CreateNoteResult & { targetUserId: string; targetLabel: string })[] = [];

  for (const target of QUICK_NOTE_USER_TARGETS) {
    const r = await createQuickNote({ text, userId: target.userId, forceCategory });
    results.push({ ...r, targetUserId: target.userId, targetLabel: target.label });
  }

  const success = results.filter((r) => r.ok).length;
  return {
    total: results.length,
    success,
    failed: results.length - success,
    results,
    durationMs: Date.now() - start,
  };
}
