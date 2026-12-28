// AI Hunter · D1 #5 工具 API (v2: 管理 + 文化契合)
// POST /api/match
// Body 模式 A (DB):     { candidateId, projectId }  -- dimensions 从 project.profile 自动拉取
// Body 模式 B (inline):  { candidateId, projectId, candidate: {...}, project: {...} }  -- 测试用
// Response: { ok: true, match } | { error, message }
//
// 流程 (跟 score/profile 对齐):
//   1) 校验 candidateId/projectId
//   2) 决定数据源: inline 模式 (测试) / DB 模式 (生产)
//   3) 决定 dimensions: 请求体 → project.profile.dimensions → 兜底 5 维默认
//   4) 调 matchByProfile (1 次 LLM 调用, 5 维 + evidence + 红绿黄 + 面试题)
//   5) 不持久化 (v2 设计; v0.7.7.8+ 可加)
//   6) 返回 { ok: true, match }
//
// 注意:
//   - 5 维 v2: skillMatch / experienceMatch / techDepth / management / cultureFit
//   - 不修改 prisma schema, 复用 Assessment 表的 skillMatchScore/experienceMatchScore/techDepthScore
//     可选: v0.7.7.8+ 持久化时, 把 management → potentialScore, cultureFit → educationScore (mapping)
//   - middleware 拦截 /api/*, 测试时 curl 加 -H "x-user-id: u-1" 即可

import { parseJsonSafe } from "@/lib/json-safe";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
// skills 列历史上有 JSON 串/逗号串/斜杠串多种写法, 统一走 parseStringList
import { parseStringList } from "@/lib/ingest-fields";
import {
  matchByProfile,
  validateMatchInput,
  MatchError,
  MATCH_DIMENSION_NAMES,
  type SessionUser,
} from "@/lib/match";
import { getScoreThresholds } from "@/lib/score-config";
import { getUsageSnapshot } from "@/lib/llm";
import { getSession, PLAIN_CREDENTIALS_ALLOWED } from "@/lib/admin-auth";

export const runtime = "nodejs"; // 需要 OpenAI SDK + Prisma, 不能 edge
export const dynamic = "force-dynamic";
export const maxDuration = 120; // 1 个 LLM 调用, 给 2 分钟

// rate-limit (跟 score/profile 一致)
const RATE_LIMIT_WINDOW = 60_000;
const RATE_LIMIT_MAX = 30;
const buckets = new Map<string, number[]>();

function checkRate(ip: string): boolean {
  const now = Date.now();
  const arr = buckets.get(ip) || [];
  const fresh = arr.filter((t) => now - t < RATE_LIMIT_WINDOW);
  if (fresh.length >= RATE_LIMIT_MAX) {
    buckets.set(ip, fresh);
    return false;
  }
  fresh.push(now);
  buckets.set(ip, fresh);
  return true;
}

function getClientIp(req: NextRequest): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "unknown"
  );
}

// ============== 解码 helper (SQLite String → 对象) ==============


/** Prisma Candidate → CandidateForMatch (decode 30 字段) */
function candidateToMatch(c: any) {
  return {
    id: c.id,
    name: c.name,
    currentCompany: c.currentCompany,
    currentPosition: c.currentPosition,
    currentLevel: c.currentLevel,
    totalWorkYears: c.totalWorkYears,
    expectedSalary: c.expectedSalary,
    age: c.age,
    gender: c.gender,
    location: c.location,
    skills: parseStringList(c.skills),
    workExperiences: parseJsonSafe(c.workExperiences, []),
    education: parseJsonSafe(c.education, []),
    projectExperiences: parseJsonSafe(c.projectExperiences, []),
    managementExp: parseJsonSafe(c.managementExp, null),
    industryExp: parseStringList(c.industryExp),
    companyTierHistory: parseStringList(c.companyTierHistory),
    businessFocus: parseStringList(c.businessFocus),
    softSkillsSignals: parseStringList(c.softSkillsSignals),
    potentialSignals: parseStringList(c.potentialSignals),
    redFlagSignals: parseStringList(c.redFlagSignals),
    rawResumeText: c.rawResumeText,
  };
}

/** Prisma Project → ProjectForMatch */
function projectToMatch(p: any) {
  return {
    id: p.id,
    title: p.title,
    jdText: p.jdText,
    jdParsed: parseJsonSafe(p.jdParsed, null),
    profile: parseJsonSafe(p.profile, null),
    profileRaw: p.profileRaw,
    budget: p.budget,
    // v0.8.50.5: SOP 职位分析 + 项目基础信息
    jobBrief: typeof p.jobBrief === "string" ? parseJsonSafe(p.jobBrief, null) : p.jobBrief ?? null,
    industry: p.industry ?? null,
    jobFunction: p.jobFunction ?? null,
    city: p.city ?? null,
    salaryMin: p.salaryMin ?? null,
    salaryMax: p.salaryMax ?? null,
    highlight: p.highlight ?? null,
  };
}

// ============== POST handler ==============

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);
  if (!checkRate(ip)) {
    return NextResponse.json(
      { error: "rate_limited", message: "请求过于频繁, 请稍后再试" },
      { status: 429, headers: { "Retry-After": "60" } }
    );
  }

  // 1. 解析 JSON
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "invalid_json", message: "请求体格式错误 (需要 application/json)" },
      { status: 400 }
    );
  }

  // 2. 校验 candidateId / projectId
  const candidateId = String(body.candidateId || "").trim();
  const projectId = String(body.projectId || "").trim();
  if (!candidateId) {
    return NextResponse.json(
      { error: "missing_candidate_id", message: "candidateId 必填" },
      { status: 400 }
    );
  }
  if (!projectId) {
    return NextResponse.json(
      { error: "missing_project_id", message: "projectId 必填" },
      { status: 400 }
    );
  }

  // 3. 决定数据源
  const inline = !!(body.candidate && body.project);
  let candidate: any = null;
  let project: any = null;
  let workspaceId: string | null = null;

  if (inline) {
    // 2026-11-26 strict (维护者拍板 "生产只认 HMAC session"):
    //   inline 模式原来完全跳过鉴权 ⇒ 伪造任意 cookie 就能匿名调 LLM 匹配/评分 (还烧 token)
    //   生产环境 inline 同样要求有效 HMAC session; dev 保留免登录 (inline 本来就是测试用)
    if (!PLAIN_CREDENTIALS_ALLOWED) {
      const inlineSession = getSession(req);
      if (!inlineSession) {
        return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });
      }
    }
    candidate = body.candidate;
    project = body.project;
    workspaceId = body.workspaceId || "ws-inline-test";
  } else {
    try {
      candidate = await prisma.candidate.findUnique({ where: { id: candidateId } });
      project = await prisma.project.findUnique({ where: { id: projectId } });
    } catch (e: any) {
      console.error("[match] prisma 查询失败:", e);
      return NextResponse.json(
        { error: "db_error", message: `数据库查询失败: ${e?.message?.slice(0, 100)}` },
        { status: 500 }
      );
    }
    if (!candidate) {
      return NextResponse.json(
        { error: "candidate_not_found", message: `候选人不存在: ${candidateId}` },
        { status: 404 }
      );
    }
    if (!project) {
      return NextResponse.json(
        { error: "project_not_found", message: `项目不存在: ${projectId}` },
        { status: 404 }
      );
    }
    workspaceId = candidate.workspaceId;
    candidate = candidateToMatch(candidate);
    project = projectToMatch(project);
  }

  // 4. 决定 dimensions
  let dimensions = Array.isArray(body.dimensions) ? body.dimensions : null;
  if (
    (!dimensions || dimensions.length === 0) &&
    project.profile &&
    Array.isArray(project.profile.dimensions) &&
    project.profile.dimensions.length > 0
  ) {
    dimensions = project.profile.dimensions;
  }
  if (!dimensions || dimensions.length === 0) {
    // 兜底: 5 维默认 (skill/exp/tech/management/cultureFit)
    dimensions = MATCH_DIMENSION_NAMES.map((n) => ({
      name: n,
      weight: 0.2,
      required: n === "skillMatch" || n === "experienceMatch" || n === "management",
      description: `默认 ${n} 维度 (v2)`,
      keywords: [],
    }));
  }

  // 5. 校验入参
  let validated;
  try {
    validated = validateMatchInput({
      candidateId,
      projectId,
      dimensions,
      candidate,
      project,
    });
  } catch (e: any) {
    // D1 #5 v0.8.24 修: 用 duck typing 抓 MatchError (跨模块边界 instanceof 不稳)
    if (e?.name === "MatchError" && e?.code && e?.status) {
      return NextResponse.json({ error: e.code, message: e.message }, { status: e.status });
    }
    throw e;
  }

  // 6. 调业务函数
  //   D1 #5 v0.8.24 增量: DB 模式传 sessionUser 触发 workspace 隔离
  //     - inline 模式 (body 传 candidate + project) 不传 sessionUser, 业务层跳过
  //     - DB 模式 (从 prisma 查 candidate + project) 传 sessionUser, 业务层查 prisma 拿 workspaceId 校验
  //   - middleware 已强制未登录 401 (无 cookie 早被拦), getSession 不会返 null
  let sessionUser: SessionUser | undefined = undefined;
  if (!inline) {
    const session = getSession(req);
    if (!session) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });
    sessionUser = {
      id: session.id,
      role: session.role,
      name: session.name,
    };
  }

  try {
    const m = await matchByProfile(validated, sessionUser);

    // 7. 不持久化 (v2 设计); 构造响应
    const matchOut = {
      candidateId: m.candidateId,
      projectId: m.projectId,

      // 5 维 (v2: management + cultureFit 替代 education + potential)
      skillMatchScore: m.skillMatch.score,
      experienceMatchScore: m.experienceMatch.score,
      techDepthScore: m.techDepth.score,
      managementScore: m.management.score,        // ⭐ v2 新增
      cultureFitScore: m.cultureFit.score,        // ⭐ v2 新增

      // 综合
      overallScore: m.weightedOverall,
      weightedOverall: m.weightedOverall,
      recommendationLevel: m.recommendationLevel,

      // 画像匹配 v2
      hardPassRate: m.hardPassRate,
      requiredTotal: m.requiredTotal,
      requiredPassed: m.requiredPassed,
      hardFailTriggered: m.hardFailTriggered,

      // 命中/红旗
      keySignalHits: m.keySignalHits,
      redFlagHits: m.redFlagHits,
      matchBreakdown: m.matchBreakdown,
      strengths: m.strengths,
      weaknesses: m.weaknesses,

      // 自然语言
      summary: m.summary,
      recommendedAction: m.recommendedAction,
      interviewQuestions: m.interviewQuestions,    // ⭐ v2 新增 (针对性问题)

      // 元数据
      model: m.model,
      _version: "v2-5d-match",
      _inline: inline,
      _workspaceId: workspaceId,
    };

    return NextResponse.json({
      ok: true,
      match: matchOut,
      thresholds: getScoreThresholds(),
      _usage: getUsageSnapshot(),
    });
  } catch (e: any) {
    console.error("[match] 评分失败:", e);
    const msg = e?.message || "未知错误";
    // D1 #5 v0.8.24 修: 用 duck typing 抓 MatchError (workspace_mismatch 等业务错)
    if (e?.name === "MatchError" && e?.code && e?.status) {
      return NextResponse.json({ error: e.code, message: e.message }, { status: e.status });
    }
    if (/所有 key 都失败|insufficient|quota|exceeded/i.test(msg)) {
      return NextResponse.json(
        { error: "llm_unavailable", message: "AI 服务暂不可用, 请稍后再试或联系管理员" },
        { status: 503 }
      );
    }
    if (/JSON|safeJsonParse|所有 fallback/i.test(msg)) {
      return NextResponse.json(
        { error: "llm_invalid_response", message: "AI 输出无法解析, 请重试" },
        { status: 502 }
      );
    }
    return NextResponse.json({ error: "internal_error", message: msg }, { status: 500 });
  }
}

export async function GET() {
  return NextResponse.json({
    status: "ok",
    tool: "match-5d-v2",
    version: "1.0.0",
    spec: "7-ai-tools-spec/v1.0-spec.md §工具 #5 (v2: 管理 + 文化契合)",
    note: "v2 平行于 score/profile (v1), 5 维改为 skillMatch/experienceMatch/techDepth/management/cultureFit. 关注管理能力 + 文化契合, 弱化学历.",
    inputs: {
      candidateId: "string (required, Candidate.id)",
      projectId: "string (required, Project.id)",
      dimensions:
        "MatchDimension[] (optional, 不传时从 project.profile.dimensions 拉取, 兜底 5 维默认)",
      candidate: "object (optional, inline 模式 - 测试用, 包含 30 字段结构化数据)",
      project: "object (optional, inline 模式 - 测试用, 包含 jdParsed, profile)",
    },
    outputs: [
      "match.skillMatchScore/experienceMatchScore/techDepthScore/managementScore/cultureFitScore (0-100)",
      "match.overallScore (0-100, weighted)",
      "match.recommendationLevel (S/A/B/C)",
      "match.hardPassRate (0-100, required 维度通过率)",
      "match.weightedOverall (0-100)",
      "match.keySignalHits/redFlagHits (数组)",
      "match.matchBreakdown (JSON, 5 维 evidence)",
      "match.summary/recommendedAction (自然语言)",
      "match.interviewQuestions (数组, 针对性面试题) ⭐ v2 新增",
    ],
    rateLimit: `${RATE_LIMIT_MAX} req / ${RATE_LIMIT_WINDOW / 1000}s per IP`,
    thresholds: getScoreThresholds(),
  });
}
