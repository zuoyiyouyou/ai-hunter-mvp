import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { resolveCallerWorkspace } from "@/lib/workspace-guard";
// AI Hunter · 工具 #0 (v0.7.12 新增, 排第一)
// POST /api/candidates/search
// Body: { query: string, workspaceId?: string }
// Response: { ok: true, query, parsed: ParsedQuery, candidates: [...] } | { error, message }
//
// 流程:
//   1) 入参校验
//   2) 调 llmChat 解析自然语言 → 结构化过滤条件 (location/age/years/skills/companies/activeDays/level)
//   3) 拿解析结果查 prisma Candidate
//   4) 返回匹配候选人列表 + 解析后的过滤条件 (UI 可展示)
//
// v0.7.12 上线, minimax M3 (带 2 key failover)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { llmChat, getUsageSnapshot, safeJsonParse } from "@/lib/llm";
// 2026-11-29 第九轮: 这里原来是裸 JSON.parse(c.skills), 遇到逗号串/空串直接抛,
// 整个搜索接口 500; 而新入库的候选人 (所有 import/ingest 路径) 写的正是逗号串。
import { parseStringList } from "@/lib/ingest-fields";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const SYSTEM_PROMPT_SEARCH = `你是 AI Hunter 的智能搜索解析器, 负责把猎头顾问的自然语言查询解析成结构化过滤条件。
请严格按 JSON Schema 输出, 不要输出 JSON 之外的任何文字。
所有过滤字段都是可选的 (用户没提就 null)。
支持解析的过滤维度:
- location: 城市/地区, 如 "上海" / "北京" / "深圳" (string | null)
- minYears: 最少工作年限, 如 "30+ 岁" 不取, "5 年以上" 取 5 (number | null)
- maxYears: 最多工作年限 (number | null)
- minAge: 最小年龄 (number | null)
- maxAge: 最大年龄 (number | null)
- level: 职级, 如 "P6/P7/P8" / "高级/资深/架构师" (string | null)
- skills: 技能关键词数组, 如 ["Java", "Go", "Kubernetes"] (string[] | null)
- companies: 公司关键词数组, 如 ["阿里", "字节"] (string[] | null)
- industries: 行业关键词数组, 如 ["互联网", "金融"] (string[] | null)
- activeDays: 最近活跃天数, 如 "3 天内有活跃信号" → 3 (number | null)
- tags: 标签数组, 如 ["大厂", "高潜"] (string[] | null)

返回 Schema:
{
  "location": string | null,
  "minYears": number | null,
  "maxYears": number | null,
  "minAge": number | null,
  "maxAge": number | null,
  "level": string | null,
  "skills": string[] | null,
  "companies": string[] | null,
  "industries": string[] | null,
  "activeDays": number | null,
  "tags": string[] | null,
  "explanation": "用一句话解释你理解的查询意图"
}`;

export async function POST(req: NextRequest) {
  // 2026-12-04 安全收口: 原实现无任何身份校验。
  //   src/middleware.ts:88-96 在生产只检查 ai-hunter-session cookie 是否存在、不验签,
  //   ⇒ 任意伪造 cookie 即可调用本端点。补路由级守卫 (requireUser)。
  //   GET 仍公开: 返回的是纯静态工具元数据, 无 DB 访问、无数据。
  let caller;
  try {
    caller = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体格式错误" }, { status: 400 });
  }

  const query = String(body.query || "").trim();
  if (!query) {
    return NextResponse.json({ error: "missing_query", message: "query 必填" }, { status: 400 });
  }

  // 2026-12-04 安全收口: workspaceId 原先取自请求体 (body.workspaceId) ⇒ 调用方可指定任意 workspace,
  //   跨租户读候选人 + rawResumeText。改为服务端按调用方身份裁定
  //   (src/lib/workspace-guard.ts:70 resolveCallerWorkspace —— 全仓唯一权威实现)。
  //   附带修一个既有 bug: 生产 u-9 的 workspaceId 是 ws-demo-001, 而旧硬编码默认是 ws-default-001,
  //   ⇒ 之前 u-9 实际在搜别人的工作空间 (只看到 4 个候选人, 自己工作空间有 14 个)。
  const wsRes = await resolveCallerWorkspace(caller.id);
  if (!wsRes.ok) {
    return NextResponse.json(
      { error: "workspace_forbidden", message: `无法确定调用方工作空间 (${wsRes.reason})` },
      { status: 403 },
    );
  }
  const workspaceId = wsRes.workspaceId;

  // 1. 调 LLM 解析自然语言
  // 2026-12-10: maxTokens 800 → 2000。
  //   背景: 主力模型是 reasoning 模型 (MiniMax-M3.1-Flash), 推理一旦被触发就吃输出预算,
  //   800 太小 ⇒ 正文 JSON 被截断 (实测报 Unterminated string in JSON at position 42)。
  //   参照同仓同类端点 (cron-templates: "至少 1500, M3 reasoning 留余量")。
  // 2026-12-10: 改用 safeJsonParse (仓库统一口径: 多轮 fallback + 宽松提取第一个 {...} 块),
  //   裸 JSON.parse 遇到模型多包一层 ```json 就整条端点 502。
  let parsed: any = {};
  try {
    const raw = await llmChat(SYSTEM_PROMPT_SEARCH, `用户查询: ${query}`, { temperature: 0.2, maxTokens: 2000 });
    parsed = safeJsonParse(raw);
  } catch (e: any) {
    console.error("[candidates/search] LLM 解析失败:", e?.message?.slice(0, 200));
    return NextResponse.json({
      error: "llm_parse_failed",
      message: `自然语言解析失败: ${e?.message?.slice(0, 100)}`,
      query,
    }, { status: 502 });
  }

  // 2. 拿所有候选人 (workspace 范围内) - 然后 in-memory 过滤
  // 后续优化: prisma where 表达式直接过滤
  let allCandidates: any[] = [];
  try {
    allCandidates = await prisma.candidate.findMany({
      where: { workspaceId },
      select: {
        id: true, name: true, currentCompany: true, currentLevel: true, currentPosition: true,
        totalWorkYears: true, age: true, location: true, expectedSalary: true,
        skills: true, industryExp: true, softSkillsSignals: true, potentialSignals: true,
        updatedAt: true, rawResumeText: true,
      },
    });
  } catch (e: any) {
    console.error("[candidates/search] prisma 查询失败:", e?.message?.slice(0, 200));
    return NextResponse.json({
      error: "db_error",
      message: `数据库查询失败: ${e?.message?.slice(0, 100)}`,
    }, { status: 500 });
  }

  // 3. 内存过滤
  const matches: any[] = [];
  for (const c of allCandidates) {
    let pass = true;
    if (parsed.location && c.location && !c.location.includes(parsed.location)) pass = false;
    if (pass && parsed.minYears != null && c.totalWorkYears != null && c.totalWorkYears < parsed.minYears) pass = false;
    if (pass && parsed.maxYears != null && c.totalWorkYears != null && c.totalWorkYears > parsed.maxYears) pass = false;
    if (pass && parsed.minAge != null && c.age != null && c.age < parsed.minAge) pass = false;
    if (pass && parsed.maxAge != null && c.age != null && c.age > parsed.maxAge) pass = false;
    if (pass && parsed.level) {
      // v0.7.13 修: level 匹配要查 currentLevel + currentPosition + title 三个字段
      // 老逻辑只查 currentLevel, "P7 资深架构师" 的 currentLevel="P7" 不含"架构师" → 漏掉
      const lvl = parsed.level.toLowerCase();
      const matchLevel = (c.currentLevel || "").toLowerCase().includes(lvl)
        || (c.currentPosition || "").toLowerCase().includes(lvl)
        || (c.rawResumeText || "").toLowerCase().includes(lvl);
      if (!matchLevel) pass = false;
    }
    if (pass && Array.isArray(parsed.skills) && parsed.skills.length > 0) {
      const candSkills = parseStringList(c.skills);
      const hasAny = parsed.skills.some((s: string) => candSkills.some((cs: string) => cs.toLowerCase().includes(s.toLowerCase())));
      if (!hasAny) pass = false;
    }
    if (pass && Array.isArray(parsed.companies) && parsed.companies.length > 0) {
      const matchComp = parsed.companies.some((comp: string) => (c.currentCompany || "").includes(comp));
      if (!matchComp) pass = false;
    }
    if (pass && parsed.activeDays != null) {
      const daysSince = c.updatedAt ? (Date.now() - new Date(c.updatedAt).getTime()) / (1000 * 60 * 60 * 24) : 999;
      if (daysSince > parsed.activeDays) pass = false;
    }
    if (pass) matches.push(c);
  }

  // 4. 简化输出 (避免泄漏大段 rawResumeText)
  const out = matches.slice(0, 50).map((c) => ({
    id: c.id,
    name: c.name,
    currentCompany: c.currentCompany,
    currentLevel: c.currentLevel,
    currentPosition: c.currentPosition,
    totalWorkYears: c.totalWorkYears,
    age: c.age,
    location: c.location,
    expectedSalary: c.expectedSalary,
    skills: parseStringList(c.skills),
    updatedAt: c.updatedAt,
  }));

  return NextResponse.json({
    ok: true,
    query,
    parsed,
    count: matches.length,
    total: allCandidates.length,
    candidates: out,
    _usage: getUsageSnapshot(),
  });
}

export async function GET() {
  return NextResponse.json({
    status: "ok",
    tool: "smart-search",
    version: "1.0.0",
    spec: "v0.7.12 / 智能搜索 (排第一)",
    inputs: {
      query: "string (required, 自然语言查询, 如 '上海 30+ 的 Java 架构师 3 天内活跃的')",
      workspaceId: "string (optional, 默认 ws-default-001)",
    },
    outputs: ["query (原文)", "parsed (结构化过滤条件)", "candidates (匹配候选人列表, 最多 50 个)"],
  });
}
