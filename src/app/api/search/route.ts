// AI Hunter · 综合搜索 API (M3 阶段一 / v0.8.42+)
// GET /api/search?q=...&types=candidate,client,project,note,knowledge&workspaceId=...
//
// 中文 LIKE 搜索(纯 SQL,不走 LLM,快且不烧 token)
// 支持 5 类: candidate / client / project / note(M2 XiaoyouNote) / knowledge(M2 KnowledgeEntry)
// workspace 隔离(从 user 拿,query 可覆盖)
//
// Response: { ok, q, results: { candidate: [...], client: [...], ... }, count: {...} }
// 每个 result 返 raw 字段 + _highlights 标记匹配位置(前端用 React 渲染 mark)
//
// 复用: src/lib/admin-auth.ts requireUser
// 设计: 维护者 2026-08-03 拍板(M3 阶段一,业务深度)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const SUPPORTED_TYPES = ["candidate", "client", "project", "note", "knowledge"] as const;
type SearchType = (typeof SUPPORTED_TYPES)[number];

/** 转义 regex 元字符(避免 LIKE / contains 注入) */
function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 在 text 中找 q 的所有匹配位置(返回 index 数组,前端用 mark 渲染) */
function findMatchPositions(text: string | null | undefined, q: string): number[] {
  if (!text || !q) return [];
  const positions: number[] = [];
  const re = new RegExp(escapeRegex(q), "gi");
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    positions.push(m.index);
    if (m.index === re.lastIndex) re.lastIndex++; // 防 0 长度匹配死循环
  }
  return positions;
}

/** 从 raw 行构造 result 项(_highlights 标记 + _type 标识) */
function makeResult<T extends Record<string, any>>(row: T, q: string, highlightFields: (keyof T)[], type: SearchType) {
  const highlights: Record<string, number[]> = {};
  for (const f of highlightFields) {
    highlights[f as string] = findMatchPositions(row[f] as string, q);
  }
  return { ...row, _highlights: highlights, _type: type };
}

export async function GET(req: NextRequest) {
  // 1. 鉴权(从 cookie 拿 userId,再用 prisma 拿真实 workspaceId)
  let user;
  try {
    user = requireUser(req);
  } catch (e: any) {
    return NextResponse.json(
      { ok: false, error: "unauthorized", message: e?.message || "未登录" },
      { status: 401 },
    );
  }

  // 2. 解析参数
  const { searchParams } = new URL(req.url);
  const q = (searchParams.get("q") || "").trim();

  // 2.1 拿真实 workspaceId(从 prisma User 表查,不用 mock data)
  //     admin-auth.getSession 用 TEAM_MEMBERS mock,workspaceId 是 undefined
  //     这里直接查 prisma 拿真实 workspaceId
  let userWorkspaceId: string | null = null;
  try {
    const dbUser = await prisma.user.findUnique({
      where: { id: user.id },
      select: { workspaceId: true },
    });
    userWorkspaceId = dbUser?.workspaceId || null;
  } catch {
    // prisma 查不到(罕见),留 null 走 fallback
  }
  const workspaceId =
    searchParams.get("workspaceId") || userWorkspaceId || (await resolveDefaultWorkspaceId());
  const typesParam = searchParams.get("types") || "candidate,client,project";
  const types = new Set(
    typesParam
      .split(",")
      .map((t) => t.trim())
      .filter((t): t is SearchType => SUPPORTED_TYPES.includes(t as SearchType)),
  );
  const limitParsed = parseInt(searchParams.get("limit") || String(DEFAULT_LIMIT), 10);
  const limit = isNaN(limitParsed)
    ? DEFAULT_LIMIT
    : Math.min(Math.max(limitParsed, 1), MAX_LIMIT);

  // 3. 校验
  if (!q || q.length < 1) {
    return NextResponse.json(
      { ok: false, error: "invalid_args", message: "q 参数必填" },
      { status: 400 },
    );
  }
  if (q.length > 200) {
    return NextResponse.json(
      { ok: false, error: "invalid_args", message: "q 长度不能超过 200" },
      { status: 400 },
    );
  }
  if (types.size === 0) {
    return NextResponse.json({ ok: true, q, results: {}, count: {} });
  }

  // 4. 并行查 5 类(SQLite 单线程,顺序查避免锁)
  const results: Record<string, any[]> = {};

  // --- Candidate ---
  if (types.has("candidate")) {
    const rows = await prisma.candidate.findMany({
      where: {
        workspaceId,
        OR: [
          { name: { contains: q } },
          { email: { contains: q } },
          { phone: { contains: q } },
          { currentCompany: { contains: q } },
          { currentPosition: { contains: q } },
          { location: { contains: q } },
          { skills: { contains: q } },
          { tags: { contains: q } },
        ],
        status: { not: "deleted" },
      },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        currentCompany: true,
        currentPosition: true,
        location: true,
        status: true,
        ownerId: true,
        updatedAt: true,
      },
      take: limit,
      orderBy: { updatedAt: "desc" },
    });
    results.candidate = rows.map((c) =>
      makeResult(
        c,
        q,
        ["name", "currentCompany", "currentPosition", "location"],
        "candidate",
      ),
    );
  }

  // --- Client ---
  if (types.has("client")) {
    const rows = await prisma.client.findMany({
      where: {
        workspaceId,
        OR: [
          { name: { contains: q } },
          { industry: { contains: q } },
          { address: { contains: q } },
          { invoiceTitle: { contains: q } },
        ],
      },
      select: {
        id: true,
        name: true,
        industry: true,
        tag: true,
        address: true,
        invoiceTitle: true,
        updatedAt: true,
      },
      take: limit,
      orderBy: { updatedAt: "desc" },
    });
    results.client = rows.map((c) =>
      makeResult(c, q, ["name", "industry", "address"], "client"),
    );
  }

  // --- Project ---
  if (types.has("project")) {
    // 2026-12-24: 非项目成员看不到项目 (admin 例外)
    const { visibleProjectWhere } = await import("@/lib/project-visibility");
    const visible = await visibleProjectWhere(user.id);
    const projectFilters: any[] = [
      {
        OR: [
          { title: { contains: q } },
          { jdText: { contains: q } },
          { profileRaw: { contains: q } },
          { clientContact: { contains: q } },
        ],
      },
    ];
    if (visible.OR) projectFilters.push({ OR: visible.OR });
    const rows = await prisma.project.findMany({
      where: {
        workspaceId,
        AND: projectFilters,
      },
      select: {
        id: true,
        title: true,
        stage: true,
        status: true,
        clientId: true,
        updatedAt: true,
      },
      take: limit,
      orderBy: { updatedAt: "desc" },
    });
    results.project = rows.map((p) =>
      makeResult(p, q, ["title"], "project"),
    );
  }

  // --- XiaoyouNote (M2 小有随手记) ---
  if (types.has("note")) {
    try {
      const rows = await prisma.xiaoyouNote.findMany({
        where: {
          workspaceId,
          OR: [
            { title: { contains: q } },
            { content: { contains: q } },
            { tags: { contains: q } },
          ],
          deletedAt: null,
        },
        select: {
          id: true,
          title: true,
          content: true,
          category: true,
          tags: true,
          userId: true,
          updatedAt: true,
        },
        take: limit,
        orderBy: { updatedAt: "desc" },
      });
      results.note = rows.map((n) =>
        makeResult(n, q, ["title", "content"], "note"),
      );
    } catch {
      // 兼容 prisma client 还没生成 XiaoyouNote model 的情况
      results.note = [];
    }
  }

  // --- KnowledgeEntry (M2 知识库) ---
  if (types.has("knowledge")) {
    try {
      const rows = await prisma.knowledgeEntry.findMany({
        where: {
          workspaceId,
          OR: [
            { title: { contains: q } },
            { content: { contains: q } },
            { tags: { contains: q } },
          ],
          deletedAt: null,
        },
        select: {
          id: true,
          title: true,
          content: true,
          category: true,
          tags: true,
          confidence: true,
          updatedAt: true,
        },
        take: limit,
        orderBy: { updatedAt: "desc" },
      });
      results.knowledge = rows.map((k) =>
        makeResult(k, q, ["title", "content"], "knowledge"),
      );
    } catch {
      // 兼容 prisma client 还没生成 KnowledgeEntry model 的情况
      results.knowledge = [];
    }
  }

  // 5. 返结果
  const count: Record<string, number> = {};
  for (const k of Object.keys(results)) {
    count[k] = results[k].length;
  }
  return NextResponse.json({ ok: true, q, workspaceId, results, count });
}
