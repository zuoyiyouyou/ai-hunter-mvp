// AI Hunter · 小有 (Xiaoyou) 猎头知识库 - Handler 实现层
// D-12 阶段 3 续: knowledge-base.ts 1149 行 拆 3 文件 - 2/3 (7 handler + webSearch + executeKnowledgeTool 路由)

// 跟 src/lib/xiaoyou/tools-handlers.ts (D-12 阶段 3 续 tools.ts 拆 3 文件) 风格一致

import { prisma } from "../prisma";
import type { ToolContext, ToolResult } from "./tools";
import {
  validateCategory, validateTitle, validateContent, validateTags, validateConfidence,
  parseMetadata, serializeEntry, serializeVersion,
  getUserWorkspaceId, Err, KNOWLEDGE_CATEGORIES,
  type CreateKnowledgeInput, type UpdateKnowledgeInput, type ListKnowledgeFilter,
  type SearchKnowledgeInput, type KnowledgeEntryOutput, type KnowledgeVersionOutput,
  type KnowledgeCategory, type KnowledgeMetadata, type WebSearchResult,
} from "./knowledge-base-types";

export function deriveSearchQuery(title: string, category: KnowledgeCategory): string {
  const base = title.trim();
  const yearHint = new Date().getFullYear();
  switch (category) {
    case "salary":
      return `${base} 薪酬 ${yearHint}`;
    case "persona":
      return `${base} 候选人画像 跳槽动机`;
    case "company":
      return `${base} 组织架构 晋升通道 氛围`;
    case "channel":
      return `${base} boolean search 技巧`;
    case "trend":
      return `${base} 行业趋势 ${yearHint}`;
    case "interview":
      return `${base} 面试题 经验`;
    case "general":
    default:
      return `${base}`;
  }
}

/** web 搜索结果 (WebSearchResult 类型从 ./knowledge-base-types 导入, 这里不重复定义) */

/**
 * 简易 web 搜索 (走 DuckDuckGo HTML 端点, 免 API key)
 * 失败返 null, 不抛错 — 让 caller 走 skipped 降级
 *
 * 实现:
 *   - fetch https://html.duckduckgo.com/html/?q=<query>
 *   - 用正则从 HTML 抠 title/url/snippet
 *   - 5s 超时, 任何异常 (timeout/404/parse) 返 null
 */
export async function webSearch(query: string, limit: number = 3): Promise<WebSearchResult[] | null> {
  if (!query || typeof query !== "string") return null;

  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);

  try {
    const res = await fetch(url, {
      method: "GET",
      headers: {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
        "Accept": "text/html",
      },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const html = await res.text();

    // 简单正则抠搜索结果 (DuckDuckGo HTML 结构稳定)
    // 匹配: <a class="result__a" href="URL">TITLE</a> ... <a class="result__snippet" ...>SNIPPET</a>
    const results: WebSearchResult[] = [];
    const blockRe = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
    let m: RegExpExecArray | null;
    while ((m = blockRe.exec(html)) && results.length < limit) {
      const title = m[2].replace(/<[^>]+>/g, "").trim();
      const snippet = m[3].replace(/<[^>]+>/g, "").trim();
      const href = m[1].trim();
      if (!title || !href) continue;
      results.push({ title, url: href, snippet: snippet.slice(0, 300) });
    }
    return results.length > 0 ? results : null;
  } catch (e: any) {
    clearTimeout(timer);
    // 任何网络/解析错误, 返 null
    return null;
  }
}

/**
 * 富化 entry content (web-search 补充资料)
 * 成功: 合并 search results 到 content 末尾 + 写 metadata
 * 失败 (webSearch 返 null): content 不变, 写 metadata enrichmentStatus="skipped"
 */
// 2026-09-11 交接优化: webSearch 可替换 hook (测试用)
//   原测试试图直接改模块导出 kbMod.webSearch — ESM namespace 只读 (Cannot set property
//   which has only a getter), mock 从未生效。改为进程内可替换实现。
let _webSearchOverride: ((query: string, limit?: number) => Promise<WebSearchResult[] | null>) | null = null;
export function _setWebSearchOverride(fn: (query: string, limit?: number) => Promise<WebSearchResult[] | null> | null): void {
  _webSearchOverride = fn as any;
}
export function _resetWebSearchOverride(): void {
  _webSearchOverride = null;
}

async function enrichContent(
  content: string,
  title: string,
  category: KnowledgeCategory,
): Promise<{ content: string; metadata: KnowledgeMetadata }> {
  const query = deriveSearchQuery(title, category);
  const searchResults = await (_webSearchOverride ?? webSearch)(query, 3);

  if (!searchResults) {
    return {
      content,
      metadata: {
        enrichmentStatus: "skipped",
        enrichmentQuery: query,
        enrichedAt: new Date().toISOString(),
        reason: "webSearch 返回空 (网络/超时/解析失败)",
      },
    };
  }

  // 合并: 原文 + markdown 引用块
  const sources = searchResults
    .map((r, i) => `${i + 1}. [${r.title}](${r.url})\n   > ${r.snippet}`)
    .join("\n\n");
  const enriched = `${content}\n\n---\n\n## 补充资料 (web search)\n\n搜索 query: \`${query}\`\n\n${sources}\n`;

  return {
    content: enriched,
    metadata: {
      enrichmentStatus: "enriched",
      enrichmentQuery: query,
      enrichmentSources: searchResults,
      enrichedAt: new Date().toISOString(),
    },
  };
}

// ============== 7 个 Tool 业务函数 ==============

/**
 * 1. createKnowledge - 创建知识条目 (自动加 version 1)
 */

export async function createKnowledge(
  input: CreateKnowledgeInput,
  ctx: ToolContext,
): Promise<ToolResult> {
  const start = Date.now();
  try {
    // 0. ctx.user 必填
    if (!ctx?.user?.id) {
      return {
        ok: false, toolName: "xiaoyou_knowledge_create",
        error: "no_user", message: "ctx.user.id 必填",
        latencyMs: Date.now() - start,
      };
    }

    // 1. 校验入参
    const category = validateCategory(input.category);
    const title = validateTitle(input.title);
    let content = validateContent(input.content);
    const tags = validateTags(input.tags) ?? [];
    const confidence = validateConfidence(input.confidence);
    const source = input.source?.toString().trim().slice(0, 500) || null;

    // 2. workspace 隔离 (admin 走 ctx.workspaceId, 其他用 user.workspaceId)
    let workspaceId: string;
    if (ctx.user.role === "admin") {
      workspaceId = (ctx as any).workspaceId || (await getUserWorkspaceId(ctx.user)) || "ws-demo-001";
    } else {
      const userWs = await getUserWorkspaceId(ctx.user);
      if (!userWs) {
        return {
          ok: false, toolName: "xiaoyou_knowledge_create",
          error: "forbidden", message: "user 无 workspaceId, 无法创建知识",
          latencyMs: Date.now() - start,
        };
      }
      workspaceId = userWs;
    }

    // 3. 可选: web-search 富化
    let metadata: KnowledgeMetadata | null = null;
    if (input.enrichWithWebSearch) {
      const enriched = await enrichContent(content, title, category);
      content = enriched.content;
      metadata = enriched.metadata;
    }

    // 4. 写 DB (Entry + Version 1)
    const result = await prisma.$transaction(async (tx) => {
      const entry = await tx.knowledgeEntry.create({
        data: {
          workspaceId,
          category,
          title,
          content,
          tags: JSON.stringify(tags),
          source,
          confidence,
          version: 1,
          createdById: ctx.user.id,
          metadata: metadata ? JSON.stringify(metadata) : null,
        },
      });
      const ver = await tx.knowledgeVersion.create({
        data: {
          entryId: entry.id,
          version: 1,
          content: entry.content,
          title: entry.title,
          changedById: ctx.user.id,
          changeNote: "init version",
        },
      });
      return { entry, ver };
    });

    const out = serializeEntry({
      ...result.entry,
      createdBy: { name: ctx.user.name },
    });

    return {
      ok: true, toolName: "xiaoyou_knowledge_create",
      data: {
        ...out,
        versionId: result.ver.id,
        enrichmentStatus: metadata?.enrichmentStatus || null,
      },
      latencyMs: Date.now() - start,
    };
  } catch (e: any) {
    if (e instanceof Err) {
      return {
        ok: false, toolName: "xiaoyou_knowledge_create",
        error: e.code, message: e.message,
        latencyMs: Date.now() - start,
      };
    }
    return {
      ok: false, toolName: "xiaoyou_knowledge_create",
      error: "exception", message: e?.message || String(e),
      latencyMs: Date.now() - start,
    };
  }
}

/**
 * 2. updateKnowledge - 更新 (自动加新 version)
 */
export async function updateKnowledge(
  id: string,
  patch: UpdateKnowledgeInput,
  ctx: ToolContext,
): Promise<ToolResult> {
  const start = Date.now();
  try {
    if (!ctx?.user?.id) {
      return {
        ok: false, toolName: "xiaoyou_knowledge_update",
        error: "no_user", message: "ctx.user.id 必填",
        latencyMs: Date.now() - start,
      };
    }

    // 1. 校验
    if (!id || typeof id !== "string") {
      return {
        ok: false, toolName: "xiaoyou_knowledge_update",
        error: "missing_id", message: "id 必填",
        latencyMs: Date.now() - start,
      };
    }
    if (!patch.changeNote || typeof patch.changeNote !== "string" || patch.changeNote.trim().length === 0) {
      return {
        ok: false, toolName: "xiaoyou_knowledge_update",
        error: "missing_change_note", message: "changeNote 必填, 用于记录本次变更原因",
        latencyMs: Date.now() - start,
      };
    }

    // 2. 找 entry (鉴权: workspace)
    const existing = await prisma.knowledgeEntry.findUnique({
      where: { id },
    });
    if (!existing) {
      return {
        ok: false, toolName: "xiaoyou_knowledge_update",
        error: "not_found", message: `knowledge entry 不存在: ${id}`,
        latencyMs: Date.now() - start,
      };
    }
    if (existing.deletedAt) {
      return {
        ok: false, toolName: "xiaoyou_knowledge_update",
        error: "not_found", message: `entry 已删除, 不能 update: ${id}`,
        latencyMs: Date.now() - start,
      };
    }

    // workspace 隔离
    if (ctx.user.role !== "admin") {
      const userWs = await getUserWorkspaceId(ctx.user);
      if (userWs !== existing.workspaceId) {
        return {
          ok: false, toolName: "xiaoyou_knowledge_update",
          error: "forbidden", message: `无权更新其他 workspace 的 entry`,
          latencyMs: Date.now() - start,
        };
      }
    }

    // 3. 校验 patch
    const newCategory = patch.category !== undefined ? validateCategory(patch.category) : undefined;
    const newTitle = patch.title !== undefined ? validateTitle(patch.title) : undefined;
    const newContent = patch.content !== undefined ? validateContent(patch.content) : undefined;
    const newTags = patch.tags !== undefined ? validateTags(patch.tags) : undefined;
    const newConfidence = patch.confidence !== undefined ? validateConfidence(patch.confidence) : undefined;
    const newSource = patch.source !== undefined
      ? (patch.source?.toString().trim().slice(0, 500) || null)
      : undefined;

    // 至少一个字段被改
    const hasChange = [newCategory, newTitle, newContent, newTags, newSource, newConfidence]
      .some((v) => v !== undefined);
    if (!hasChange) {
      return {
        ok: false, toolName: "xiaoyou_knowledge_update",
        error: "no_changes", message: "至少要改一个字段 (category/title/content/tags/source/confidence)",
        latencyMs: Date.now() - start,
      };
    }

    // 4. 写 DB (Entry + 新 Version 事务)
    const newVersion = existing.version + 1;
    const updated = await prisma.$transaction(async (tx) => {
      const entry = await tx.knowledgeEntry.update({
        where: { id },
        data: {
          ...(newCategory !== undefined ? { category: newCategory } : {}),
          ...(newTitle !== undefined ? { title: newTitle } : {}),
          ...(newContent !== undefined ? { content: newContent } : {}),
          ...(newTags !== undefined ? { tags: JSON.stringify(newTags) } : {}),
          ...(newSource !== undefined ? { source: newSource } : {}),
          ...(newConfidence !== undefined ? { confidence: newConfidence } : {}),
          version: newVersion,
        },
      });
      const ver = await tx.knowledgeVersion.create({
        data: {
          entryId: id,
          version: newVersion,
          content: entry.content,
          title: entry.title,
          changedById: ctx.user.id,
          changeNote: patch.changeNote.trim().slice(0, 500),
        },
      });
      return { entry, ver };
    });

    const out = serializeEntry({
      ...updated.entry,
      createdBy: { name: ctx.user.name },
    });

    return {
      ok: true, toolName: "xiaoyou_knowledge_update",
      data: {
        ...out,
        versionId: updated.ver.id,
        previousVersion: existing.version,
        newVersion,
      },
      latencyMs: Date.now() - start,
    };
  } catch (e: any) {
    if (e instanceof Err) {
      return {
        ok: false, toolName: "xiaoyou_knowledge_update",
        error: e.code, message: e.message,
        latencyMs: Date.now() - start,
      };
    }
    return {
      ok: false, toolName: "xiaoyou_knowledge_update",
      error: "exception", message: e?.message || String(e),
      latencyMs: Date.now() - start,
    };
  }
}

/**
 * 3. listKnowledge - 列表 (按 category/tags/搜索)
 */
export async function listKnowledge(
  filter: ListKnowledgeFilter | undefined,
  ctx: ToolContext,
): Promise<ToolResult> {
  const start = Date.now();
  try {
    if (!ctx?.user?.id) {
      return {
        ok: false, toolName: "xiaoyou_knowledge_list",
        error: "no_user", message: "ctx.user.id 必填",
        latencyMs: Date.now() - start,
      };
    }
    const f = filter || {};

    // workspace 隔离
    let workspaceFilter: any = {};
    if (ctx.user.role !== "admin") {
      const userWs = await getUserWorkspaceId(ctx.user);
      if (!userWs) {
        return {
          ok: false, toolName: "xiaoyou_knowledge_list",
          error: "forbidden", message: "user 无 workspaceId",
          latencyMs: Date.now() - start,
        };
      }
      workspaceFilter.workspaceId = userWs;
    } else if ((ctx as any).workspaceId) {
      workspaceFilter.workspaceId = (ctx as any).workspaceId;
    }

    // 软删过滤
    if (!f.includeDeleted) {
      workspaceFilter.deletedAt = null;
    }

    // category 过滤
    if (f.category) {
      validateCategory(f.category);
      workspaceFilter.category = f.category;
    }

    // tag 过滤 (LIKE 包含, JSON 数组里找)
    if (f.tag) {
      workspaceFilter.tags = { contains: f.tag };
    }

    // 搜索 (title 或 content)
    if (f.search) {
      workspaceFilter.OR = [
        { title: { contains: f.search } },
        { content: { contains: f.search } },
      ];
    }

    // 排序
    let orderBy: any = { createdAt: "desc" };
    if (f.sortBy === "oldest") orderBy = { createdAt: "asc" };
    if (f.sortBy === "recentlyUpdated") orderBy = { updatedAt: "desc" };

    // 分页
    const page = Math.max(1, f.page || 1);
    const pageSize = Math.min(100, Math.max(1, f.pageSize || 20));
    const skip = (page - 1) * pageSize;

    const [items, total] = await Promise.all([
      prisma.knowledgeEntry.findMany({
        where: workspaceFilter,
        orderBy,
        skip,
        take: pageSize,
        include: { createdBy: { select: { name: true } } },
      }),
      prisma.knowledgeEntry.count({ where: workspaceFilter }),
    ]);

    return {
      ok: true, toolName: "xiaoyou_knowledge_list",
      data: {
        items: items.map(serializeEntry),
        total,
        page,
        pageSize,
        hasMore: skip + items.length < total,
      },
      latencyMs: Date.now() - start,
    };
  } catch (e: any) {
    if (e instanceof Err) {
      return {
        ok: false, toolName: "xiaoyou_knowledge_list",
        error: e.code, message: e.message,
        latencyMs: Date.now() - start,
      };
    }
    return {
      ok: false, toolName: "xiaoyou_knowledge_list",
      error: "exception", message: e?.message || String(e),
      latencyMs: Date.now() - start,
    };
  }
}

/**
 * 4. getKnowledge - 详情 (含所有 version 历史)
 */
export async function getKnowledge(
  id: string,
  ctx: ToolContext,
): Promise<ToolResult> {
  const start = Date.now();
  try {
    if (!ctx?.user?.id) {
      return {
        ok: false, toolName: "xiaoyou_knowledge_get",
        error: "no_user", message: "ctx.user.id 必填",
        latencyMs: Date.now() - start,
      };
    }
    if (!id || typeof id !== "string") {
      return {
        ok: false, toolName: "xiaoyou_knowledge_get",
        error: "missing_id", message: "id 必填",
        latencyMs: Date.now() - start,
      };
    }

    const entry = await prisma.knowledgeEntry.findUnique({
      where: { id },
      include: {
        createdBy: { select: { name: true } },
        versions: {
          orderBy: { version: "desc" },
          include: { changedBy: { select: { name: true } } },
        },
      },
    });
    if (!entry) {
      return {
        ok: false, toolName: "xiaoyou_knowledge_get",
        error: "not_found", message: `knowledge entry 不存在: ${id}`,
        latencyMs: Date.now() - start,
      };
    }
    // 软删默认 404
    if (entry.deletedAt) {
      return {
        ok: false, toolName: "xiaoyou_knowledge_get",
        error: "not_found", message: `entry 已删除: ${id} (deletedAt=${entry.deletedAt.toISOString()})`,
        latencyMs: Date.now() - start,
      };
    }
    // workspace 隔离
    if (ctx.user.role !== "admin") {
      const userWs = await getUserWorkspaceId(ctx.user);
      if (userWs !== entry.workspaceId) {
        return {
          ok: false, toolName: "xiaoyou_knowledge_get",
          error: "forbidden", message: `无权访问其他 workspace 的 entry`,
          latencyMs: Date.now() - start,
        };
      }
    }

    const out = serializeEntry(entry);
    const versions = entry.versions.map(serializeVersion);

    return {
      ok: true, toolName: "xiaoyou_knowledge_get",
      data: {
        ...out,
        versions,
        versionCount: versions.length,
      },
      latencyMs: Date.now() - start,
    };
  } catch (e: any) {
    return {
      ok: false, toolName: "xiaoyou_knowledge_get",
      error: "exception", message: e?.message || String(e),
      latencyMs: Date.now() - start,
    };
  }
}

/**
 * 5. searchKnowledge - 全文搜索 (LIKE 兜底, v0.8.42+ 升 FTS5)
 */
export async function searchKnowledge(
  input: SearchKnowledgeInput,
  ctx: ToolContext,
): Promise<ToolResult> {
  const start = Date.now();
  try {
    if (!ctx?.user?.id) {
      return {
        ok: false, toolName: "xiaoyou_knowledge_search",
        error: "no_user", message: "ctx.user.id 必填",
        latencyMs: Date.now() - start,
      };
    }
    if (!input || !input.query || typeof input.query !== "string" || input.query.trim().length === 0) {
      return {
        ok: false, toolName: "xiaoyou_knowledge_search",
        error: "missing_query", message: "query 必填且非空",
        latencyMs: Date.now() - start,
      };
    }

    // workspace 隔离
    const where: any = { deletedAt: null };
    if (ctx.user.role !== "admin") {
      const userWs = await getUserWorkspaceId(ctx.user);
      if (!userWs) {
        return {
          ok: false, toolName: "xiaoyou_knowledge_search",
          error: "forbidden", message: "user 无 workspaceId",
          latencyMs: Date.now() - start,
        };
      }
      where.workspaceId = userWs;
    } else if ((ctx as any).workspaceId) {
      where.workspaceId = (ctx as any).workspaceId;
    }

    // 可选 category 过滤
    if (input.category) {
      validateCategory(input.category);
      where.category = input.category;
    }

    // 全文搜索: title / content / tags 三个字段 OR 包含 (LIKE 兜底)
    const q = input.query.trim();
    where.OR = [
      { title: { contains: q } },
      { content: { contains: q } },
      { tags: { contains: q } },
    ];

    const limit = Math.min(50, Math.max(1, input.limit || 20));

    const items = await prisma.knowledgeEntry.findMany({
      where,
      orderBy: { updatedAt: "desc" },
      take: limit,
      include: { createdBy: { select: { name: true } } },
    });

    // 加 highlight 标记 (简单 substring → <mark>)
    const hl = (s: string): string => {
      if (!q) return s;
      const idx = s.toLowerCase().indexOf(q.toLowerCase());
      if (idx < 0) return s;
      return s.slice(0, idx) + "<mark>" + s.slice(idx, idx + q.length) + "</mark>" + s.slice(idx + q.length);
    };

    const out = items.map((it) => {
      const serialized = serializeEntry(it);
      return {
        ...serialized,
        // 截断 preview (200 字 + 高亮)
        preview: hl(serialized.content.slice(0, 200)),
        titleHighlight: hl(serialized.title),
      };
    });

    return {
      ok: true, toolName: "xiaoyou_knowledge_search",
      data: {
        query: q,
        items: out,
        total: out.length,
        limit,
        // 标记搜索模式 (M2-6 暂 LIKE 兜底, FTS5 v0.8.42+)
        searchMode: "like-substring",
      },
      latencyMs: Date.now() - start,
    };
  } catch (e: any) {
    if (e instanceof Err) {
      return {
        ok: false, toolName: "xiaoyou_knowledge_search",
        error: e.code, message: e.message,
        latencyMs: Date.now() - start,
      };
    }
    return {
      ok: false, toolName: "xiaoyou_knowledge_search",
      error: "exception", message: e?.message || String(e),
      latencyMs: Date.now() - start,
    };
  }
}

/**
 * 6. deleteKnowledge - 软删
 */
export async function deleteKnowledge(
  id: string,
  ctx: ToolContext,
): Promise<ToolResult> {
  const start = Date.now();
  try {
    if (!ctx?.user?.id) {
      return {
        ok: false, toolName: "xiaoyou_knowledge_delete",
        error: "no_user", message: "ctx.user.id 必填",
        latencyMs: Date.now() - start,
      };
    }
    if (!id || typeof id !== "string") {
      return {
        ok: false, toolName: "xiaoyou_knowledge_delete",
        error: "missing_id", message: "id 必填",
        latencyMs: Date.now() - start,
      };
    }

    const existing = await prisma.knowledgeEntry.findUnique({
      where: { id },
    });
    if (!existing) {
      return {
        ok: false, toolName: "xiaoyou_knowledge_delete",
        error: "not_found", message: `knowledge entry 不存在: ${id}`,
        latencyMs: Date.now() - start,
      };
    }
    if (existing.deletedAt) {
      // 重复删: 返 ok, 但标 alreadyDeleted
      return {
        ok: true, toolName: "xiaoyou_knowledge_delete",
        data: {
          id,
          alreadyDeleted: true,
          deletedAt: existing.deletedAt.toISOString(),
        },
        latencyMs: Date.now() - start,
      };
    }

    // workspace 隔离
    if (ctx.user.role !== "admin") {
      const userWs = await getUserWorkspaceId(ctx.user);
      if (userWs !== existing.workspaceId) {
        return {
          ok: false, toolName: "xiaoyou_knowledge_delete",
          error: "forbidden", message: `无权删除其他 workspace 的 entry`,
          latencyMs: Date.now() - start,
        };
      }
    }

    const deletedAt = new Date();
    await prisma.knowledgeEntry.update({
      where: { id },
      data: {
        deletedAt,
        deletedById: ctx.user.id,
      },
    });

    return {
      ok: true, toolName: "xiaoyou_knowledge_delete",
      data: {
        id,
        deletedAt: deletedAt.toISOString(),
        deletedById: ctx.user.id,
        alreadyDeleted: false,
      },
      latencyMs: Date.now() - start,
    };
  } catch (e: any) {
    return {
      ok: false, toolName: "xiaoyou_knowledge_delete",
      error: "exception", message: e?.message || String(e),
      latencyMs: Date.now() - start,
    };
  }
}

/**
 * 7. getKnowledgeHistory - 版本历史 (轻量版, 跟 getKnowledge 的 versions 区别: 单独可调)
 */
export async function getKnowledgeHistory(
  id: string,
  ctx: ToolContext,
): Promise<ToolResult> {
  const start = Date.now();
  try {
    if (!ctx?.user?.id) {
      return {
        ok: false, toolName: "xiaoyou_knowledge_history",
        error: "no_user", message: "ctx.user.id 必填",
        latencyMs: Date.now() - start,
      };
    }
    if (!id || typeof id !== "string") {
      return {
        ok: false, toolName: "xiaoyou_knowledge_history",
        error: "missing_id", message: "id 必填",
        latencyMs: Date.now() - start,
      };
    }

    const entry = await prisma.knowledgeEntry.findUnique({
      where: { id },
      select: { id: true, workspaceId: true, deletedAt: true, title: true },
    });
    if (!entry) {
      return {
        ok: false, toolName: "xiaoyou_knowledge_history",
        error: "not_found", message: `knowledge entry 不存在: ${id}`,
        latencyMs: Date.now() - start,
      };
    }
    // workspace 隔离
    if (ctx.user.role !== "admin") {
      const userWs = await getUserWorkspaceId(ctx.user);
      if (userWs !== entry.workspaceId) {
        return {
          ok: false, toolName: "xiaoyou_knowledge_history",
          error: "forbidden", message: `无权访问其他 workspace 的 entry`,
          latencyMs: Date.now() - start,
        };
      }
    }

    const versions = await prisma.knowledgeVersion.findMany({
      where: { entryId: id },
      orderBy: { version: "desc" },
      include: { changedBy: { select: { name: true } } },
    });

    return {
      ok: true, toolName: "xiaoyou_knowledge_history",
      data: {
        id: entry.id,
        title: entry.title,
        currentVersion: versions[0]?.version || 0,
        totalVersions: versions.length,
        versions: versions.map(serializeVersion),
      },
      latencyMs: Date.now() - start,
    };
  } catch (e: any) {
    return {
      ok: false, toolName: "xiaoyou_knowledge_history",
      error: "exception", message: e?.message || String(e),
      latencyMs: Date.now() - start,
    };
  }
}

// ============== 路由 (给 tools.ts executeTool 调) ==============

/**
 * 统一的 knowledge 工具路由
 * executeTool 看到 toolName 以 "xiaoyou_knowledge_" 开头时, 调本函数
 * @returns ToolResult (跟其他 handler 同一格式)
 */
export async function executeKnowledgeTool(
  toolName: string,
  args: any,
  ctx: ToolContext,
): Promise<ToolResult> {
  switch (toolName) {
    case "xiaoyou_knowledge_create":
      return createKnowledge(args, ctx);
    case "xiaoyou_knowledge_update":
      // args 形如 { id, ...patch }, 拆开
      return updateKnowledge(args?.id, args, ctx);
    case "xiaoyou_knowledge_list":
      return listKnowledge(args, ctx);
    case "xiaoyou_knowledge_get":
      return getKnowledge(args?.id, ctx);
    case "xiaoyou_knowledge_search":
      return searchKnowledge(args, ctx);
    case "xiaoyou_knowledge_delete":
      return deleteKnowledge(args?.id, ctx);
    case "xiaoyou_knowledge_history":
      return getKnowledgeHistory(args?.id, ctx);
    default:
      return {
        ok: false, toolName,
        error: "unknown_tool", message: `未知 knowledge tool: ${toolName}`,
        latencyMs: 0,
      };
  }
}
