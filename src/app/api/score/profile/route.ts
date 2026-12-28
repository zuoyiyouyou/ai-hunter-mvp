// AI Hunter · 工具 #5 API
// POST /api/score/profile
// Body 模式 A (DB):     { candidateId, projectId }  -- dimensions 从 project.profile 自动拉取
// Body 模式 B (inline):  { candidateId, projectId, candidate: {...}, project: {...} }  -- 测试用
// Response: { ok: true, assessment } | { error, message }
//
// 流程:
//   1) 校验 candidateId/projectId
//   2) 决定数据源: inline 模式 (测试) / DB 模式 (生产)
//   3) 决定 dimensions: 请求体 → project.profile.dimensions → 兜底 5 维平均
//   4) 调 scoreByProfile5D (1 次 LLM 调用, 5 维 + evidence)
//   5) DB 模式持久化到 Assessment; inline 模式不持久化
//   6) 返回 { ok: true, assessment }

import { parseJsonSafe } from "@/lib/json-safe";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
// skills 列历史上有 JSON 串/逗号串/斜杠串多种写法, 统一走 parseStringList
import { parseStringList } from "@/lib/ingest-fields";
import {
  scoreByProfile5D,
  persistAssessment,
  validateScoreInput,
  ProfileScorerError,
  DIMENSION_NAMES,
  type SessionUser,
} from "@/lib/profile-scorer";
import { getScoreThresholds } from "@/lib/score-config";
import { getUsageSnapshot } from "@/lib/llm";
import { getSession, PLAIN_CREDENTIALS_ALLOWED } from "@/lib/admin-auth";

export const runtime = "nodejs"; // 需要 OpenAI SDK + Prisma,不能 edge
export const dynamic = "force-dynamic";
export const maxDuration = 120; // 1 个 LLM 调用, 给 2 分钟

// 简单 rate-limit (与 jd/parse 一致)
const RATE_LIMIT_WINDOW = 60_000;
const RATE_LIMIT_MAX = 30; // 评分是核心调用, 30/min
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


/** 把 Prisma Candidate 记录 → CandidateForScore (decode 30 字段) */
function candidateToScore(c: any) {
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
    businessFocus: parseStringList(c.businessFocus),
    companyTierHistory: parseStringList(c.companyTierHistory),
    softSkillsSignals: parseStringList(c.softSkillsSignals),
    potentialSignals: parseStringList(c.potentialSignals),
    redFlagSignals: parseStringList(c.redFlagSignals),
    rawResumeText: c.rawResumeText,
  };
}

/** 把 Prisma Project 记录 → ProjectForScore (decode jdParsed + profile) */
function projectToScore(p: any) {
  return {
    id: p.id,
    title: p.title,
    jdText: p.jdText,
    jdParsed: parseJsonSafe(p.jdParsed, null),
    profile: parseJsonSafe(p.profile, null),
    profileRaw: p.profileRaw,
    budget: p.budget,
    // v0.8.50.5: SOP 职位分析 + 项目基础信息全部送进 5 维评分 prompt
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
      { error: "rate_limited", message: "请求过于频繁,请稍后再试" },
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

  // 3. 决定数据源: inline 模式 vs DB 模式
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
    // inline 模式: candidate/project 从请求体来, 不查 DB, 不持久化
    candidate = body.candidate;
    project = body.project;
    workspaceId = body.workspaceId || "ws-inline-test";
  } else {
    // DB 模式
    try {
      candidate = await prisma.candidate.findUnique({
        where: { id: candidateId },
      });
      project = await prisma.project.findUnique({
        where: { id: projectId },
      });
    } catch (e: any) {
      console.error("[score/profile] prisma 查询失败:", e);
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
    // DB 模式: 用 db schema 字段 (decode 30 字段)
    candidate = candidateToScore(candidate);
    project = projectToScore(project);
  }

  // 4. 决定 dimensions: 优先用请求体 → fallback 到 project.profile.dimensions → 兜底 5 维平均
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
    // 兜底: 5 维平均
    dimensions = DIMENSION_NAMES.map((n) => ({
      name: n,
      weight: 0.2,
      required: n === "skillMatch" || n === "experienceMatch",
      description: `默认 ${n} 维度`,
      keywords: [],
    }));
  }

  // 5. 校验入参 (用完整 candidate/project + 决定好的 dimensions)
  let validated;
  try {
    validated = validateScoreInput({
      candidateId,
      projectId,
      dimensions,
      candidate,
      project,
    });
  } catch (e: any) {
    // D1 #5 v0.8.24 修: 用 duck typing 抓 ProfileScorerError (跨模块边界 instanceof 不稳)
    if (e?.name === "ProfileScorerError" && e?.code && e?.status) {
      return NextResponse.json(
        { error: e.code, message: e.message },
        { status: e.status }
      );
    }
    throw e;
  }

  // 6. 调业务函数 (1 次 LLM 调用)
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
    const score = await scoreByProfile5D(validated, sessionUser);

    // 7. 持久化 (DB 模式才做; inline 模式不持久化,避免测试污染)
    let assessment: any = null;
    if (!inline) {
      assessment = await persistAssessment({
        workspaceId: workspaceId!,
        score,
      });
    }

    // 8. 构造响应
    const assessmentOut: any = inline
      ? {
          // inline 模式: 不持久化, 返回 score 的 in-memory 结果
          candidateId: score.candidateId,
          projectId: score.projectId,
          skillMatchScore: score.skillMatch.score,
          experienceMatchScore: score.experienceMatch.score,
          techDepthScore: score.techDepth.score,
          educationScore: score.education.score,
          potentialScore: score.potential.score,
          overallScore: score.overallScore,
          recommendationLevel: score.recommendationLevel,
          hardPassRate: score.hardPassRate,
          weightedOverall: score.weightedOverall,
          keySignalHits: score.keySignalHits,
          redFlagHits: score.redFlagHits,
          hardChecks: score.hardChecks,
          strengths: score.strengths,
          weaknesses: score.weaknesses,
          matchBreakdown: score.matchBreakdown,
          summary: score.summary,
          recommendedAction: score.recommendedAction,
          model: score.model,
          _inline: true,
        }
      : {
          id: assessment.id,
          candidateId: assessment.candidateId,
          projectId: assessment.projectId,
          skillMatchScore: assessment.skillMatchScore,
          experienceMatchScore: assessment.experienceMatchScore,
          techDepthScore: assessment.techDepthScore,
          educationScore: assessment.educationScore,
          potentialScore: assessment.potentialScore,
          overallScore: assessment.overallScore,
          recommendationLevel: assessment.recommendationLevel,
          hardPassRate: assessment.hardPassRate,
          weightedOverall: assessment.weightedOverall,
          keySignalHits: JSON.parse(assessment.keySignalHits || "[]"),
          redFlagHits: JSON.parse(assessment.redFlagHits || "[]"),
          // v0.8.50.5: 硬性条件逐条判定 (持久化在 matchBreakdown JSON 里)
          hardChecks: (() => {
            try {
              return JSON.parse(assessment.matchBreakdown || "{}").hardChecks || [];
            } catch {
              return [];
            }
          })(),
          strengths: JSON.parse(assessment.strengths || "[]"),
          weaknesses: JSON.parse(assessment.weaknesses || "[]"),
          matchBreakdown: assessment.matchBreakdown,
          summary: assessment.summary,
          recommendedAction: assessment.recommendedAction,
          model: assessment.model,
          createdAt: assessment.createdAt,
        };

    return NextResponse.json({
      ok: true,
      assessment: assessmentOut,
      thresholds: getScoreThresholds(),
      _usage: getUsageSnapshot(),
    });
  } catch (e: any) {
    console.error("[score/profile] 评分失败:", e);
    const msg = e?.message || "未知错误";
    // D1 #5 v0.8.24 修: 用 duck typing 抓 ProfileScorerError (workspace_mismatch 等业务错)
    //   - 跨模块边界 instanceof 在 next.js dev mode 偶尔失败 (ProfileScorerError class 编译过几次)
    //   - duck typing 更稳: 自定义 error 都有 .name + .code + .status
    if (e?.name === "ProfileScorerError" && e?.code && e?.status) {
      return NextResponse.json(
        { error: e.code, message: e.message },
        { status: e.status }
      );
    }
    if (/所有 key 都失败|insufficient|quota|exceeded/i.test(msg)) {
      return NextResponse.json(
        { error: "llm_unavailable", message: "AI 服务暂不可用,请稍后再试或联系管理员" },
        { status: 503 }
      );
    }
    if (/JSON|safeJsonParse|所有 fallback/i.test(msg)) {
      return NextResponse.json(
        { error: "llm_invalid_response", message: "AI 输出无法解析,请重试" },
        { status: 502 }
      );
    }
    return NextResponse.json(
      { error: "internal_error", message: msg },
      { status: 500 }
    );
  }
}

export async function GET() {
  return NextResponse.json({
    status: "ok",
    tool: "score-profile-5d",
    version: "1.0.0",
    spec: "7-ai-tools-spec/v1.0-spec.md §工具 #5",
    inputs: {
      candidateId: "string (required, Candidate.id)",
      projectId: "string (required, Project.id)",
      dimensions:
        "ProfileDimension[] (optional, 不传时从 project.profile.dimensions 拉取, 兜底 5 维平均)",
      candidate: "object (optional, inline 模式 - 测试用, 包含 30 字段结构化数据)",
      project: "object (optional, inline 模式 - 测试用, 包含 jdParsed, profile)",
    },
    outputs: [
      "assessment.skillMatchScore/experienceMatchScore/techDepthScore/educationScore/potentialScore (0-100)",
      "assessment.overallScore (0-100, weighted)",
      "assessment.recommendationLevel (S/A/B/C)",
      "assessment.hardPassRate (0-100, required 维度通过率)",
      "assessment.weightedOverall (0-100)",
      "assessment.keySignalHits/redFlagHits (数组)",
      "assessment.matchBreakdown (JSON, 5 维 evidence)",
      "assessment.summary/recommendedAction (自然语言)",
    ],
    rateLimit: `${RATE_LIMIT_MAX} req / ${RATE_LIMIT_WINDOW / 1000}s per IP`,
    thresholds: getScoreThresholds(),
  });
}
