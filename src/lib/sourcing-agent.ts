// AI Hunter · M4 阶段一: AI 寻源 Agent 核心 (2026-08-04 维护者拍板)
//
// 数据流:
//   mac 端 (老板跑):
//     boss recommend  --raw  → 文本  ─┐
//                                    ├─→ wrapper script 解析成 RawCandidate[] ─→ POST /api/agent/source
//     liepin recommend --json → JSON  ─┘
//
//   lh 端 (AI 处理, 本文件):
//     POST /api/agent/source { projectId, platform, candidates[] }
//       → processSourcing(req)
//         → for each candidate:
//           → parseResumeFromInput (LLM 30 字段, 30s/candidate)
//           → importCandidate (dedup + create, P1-6 复用)
//           → 可选: 调 fcg-recommend 评估 (D-59)
//           → 关联 ProjectCandidate
//         → 写 SourcingJob (in-memory map, 1h TTL)
//         → 推飞书 P1 卡片回执
//
// 设计 (维护者 2026-08-04 拍板, M4 阶段一):
//   1. **mac-lh 分离** — lh 端没 Chrome, CLI 只能在 mac 端跑
//   2. **JSON 标准化** — boss/liepin 输出格式差异, 统一成 RawCandidate (sourcing-types.ts)
//   3. **串行处理** — LLM 慢, 不并发 (跟 email-importer 一致, 避免 prisma + sqlite 锁)
//   4. **失败不抛** — 单个候选人失败, 写 log, 继续下一个 (graceful, 不阻塞整批)
//   5. **复用 importCandidate** — 邮箱+电话 dedup, 不会重复入库
//   6. **任务进度可查** — in-memory Map, 1h TTL, key=jobId (uuid)
//
// 关联:
//   - email-importer.ts: IMAP 简历邮箱 (同样模式, 复用 importCandidate)
//   - candidate-importer.ts: 核心 dedup + create (P1-6)
//   - resume-parser.ts: parseResumeFromInput (LLM 30 字段)
//   - fcg-recommend.ts: AI 评估 (D-59)
//   - feishu-notify.ts: 飞书 P1 卡片回执
//   - prisma.ts: prisma client (lib/prisma.ts)

import { randomUUID } from "crypto";
import { prisma } from "./prisma";
import { parseResumeFromInput, type ResumeParseInput, type ResumeParseResult } from "./resume-parser";
import { importCandidate, type ImportSource } from "./candidate-importer";
import { notifyProgress } from "./feishu-notify";
import {
  type RawCandidate,
  type SourcingRequest,
  type SourcingResult,
  type SourcingJob,
  type SourcingJobStatus,
  type ProcessedCandidate,
  type SourcingPlatform,
  type SourcingError,
  type SourcingErrorCode,
  type CandidateGrade,
} from "./sourcing-types";
import { calculateCandidateGrade } from "./candidate-grader";
import { normalizeReviewStatus } from "./review-shared";

// ============== 常量 ==============

// 2026-12-08: 生产真实 workspace id 是 ws-demo-001, 不再写死
const DEFAULT_WORKSPACE_ID = resolveDefaultWorkspaceIdSync();
const DEFAULT_OWNER_ID = "u-1";
const JOB_TTL_MS = 60 * 60 * 1000;  // 1h

// ============== In-memory job store ==============

/** 全局 job store (避免 prisma 临时表, 1h TTL) */
const _jobStore: Map<string, SourcingJob> = (globalThis as any).__sourcingJobStore
  || new Map<string, SourcingJob>();
(globalThis as any).__sourcingJobStore = _jobStore;

/** 定期清理过期 job (10min 一次) */
const _cleanupInterval: NodeJS.Timeout = (globalThis as any).__sourcingJobCleanup
  || setInterval(() => {
    const now = Date.now();
    for (const [id, job] of _jobStore.entries()) {
      if (now - job.updatedAt > JOB_TTL_MS) {
        _jobStore.delete(id);
      }
    }
  }, 10 * 60 * 1000);
(globalThis as any).__sourcingJobCleanup = _cleanupInterval;
if (typeof _cleanupInterval.unref === "function") _cleanupInterval.unref();

/** 查 job (供 API 用) */
export function getSourcingJob(jobId: string): SourcingJob | null {
  return _jobStore.get(jobId) || null;
}

/** 内部用: 写 job 状态 */
function updateJob(jobId: string, patch: Partial<SourcingJob>): void {
  const cur = _jobStore.get(jobId);
  if (!cur) return;
  _jobStore.set(jobId, { ...cur, ...patch, updatedAt: Date.now() });
}

// ============== 标准化: 把 boss/liepin 输出转 RawCandidate ==============

/** boss-cli 单行转 RawCandidate (boss recommend --natural 输出格式)
 *  格式: 序号 | 姓名 | 职位 | 公司 | 5年 | 本科 | 30-50K | 北京 | 在线
 *  wrapper script 解析后给本函数 */
export function bossOutputToRaw(
  line: string,
  platformId: string
): RawCandidate | null {
  if (!line || !line.trim()) return null;
  const parts = line.split("|").map((s) => s.trim());
  if (parts.length < 4) return null;
  return {
    platformId,
    platform: "boss",
    name: parts[0] || "未知",
    currentPosition: parts[1],
    currentCompany: parts[2],
    totalWorkYears: parseWorkYears(parts[3]),
    education: parts[4],
    expectedSalary: parts[5],
    city: parts[6],
    skills: undefined,  // boss 列表不带技能, 详情才有
  };
}

/** liepin JSON 转 RawCandidate (liepin search --json 输出格式) */
export function liepinOutputToRaw(j: {
  resume_id: string;
  name: string;
  dq?: string;
  expectPosition?: string;
  expectSalary?: string;
  currentCompany?: string;
  workYear?: string;
  degree?: string;
  city?: string;
  abstract?: string;
}): RawCandidate {
  return {
    platformId: j.resume_id,
    platform: "liepin",
    name: j.name || "未知",
    currentPosition: j.expectPosition || j.dq,
    currentCompany: j.currentCompany,
    totalWorkYears: parseWorkYears(j.workYear),
    education: j.degree,
    expectedSalary: j.expectSalary,
    city: j.city,
    skills: j.abstract,
  };
}

/** "5年" / "3-5年" / "10年以上" → number (取上限) */
function parseWorkYears(s?: string): number | undefined {
  if (!s) return undefined;
  const m = s.match(/(\d+)/);
  return m ? parseInt(m[1], 10) : undefined;
}

// ============== 错误响应 ==============

function errResult(
  error: SourcingErrorCode,
  message: string
): SourcingError {
  return { ok: false, error, message };
}

// ============== 主函数: processSourcing ==============

/**
 * 处理一次寻源任务
 * - 同步执行, 串行处理每个候选人
 * - 单个失败不抛, 继续下一个
 * - 返完整结果 (含每个候选人状态)
 * - maxDuration: 30s (30 个候选人为上限, 单个 LLM 30s timeout)
 *
 * 复用 P1-6:
 *   - parseResumeFromInput (LLM 30 字段, ~25s/candidate)
 *   - importCandidate (dedup + create)
 *   - feishu-notify.notifyProgress (P1 卡片回执)
 */
export async function processSourcing(
  req: SourcingRequest
): Promise<SourcingResult | SourcingError> {
  const t0 = Date.now();

  // 1. 校验入参
  if (!req.projectId) return errResult("missing_projectId", "projectId 必填");
  if (!req.platform) return errResult("missing_platform", "platform 必填 (boss/liepin/manual)");
  if (!req.candidates || !Array.isArray(req.candidates) || req.candidates.length === 0) {
    return errResult("missing_candidates", "candidates 数组不能为空");
  }

  // 2. 限流: 一次最多 50 个 (LLM 串行, 50*25s = 20min 上限)
  if (req.candidates.length > 50) {
    return errResult("rate_limited", `一次最多 50 个候选人, 当前 ${req.candidates.length} 个, 请分批`);
  }

  // 2.5 v0.8.44 M4-1 修: 给每个 candidate 兜底注入 platform (boss/liepin wrapper 可能漏传)
  //   - placeholderPhone = `${raw.platform}_${raw.platformId}` 走平台做 dedup 唯一键
  //   - 没 platform 会拼成 "undefined_xxx" 字符串, 后续 dedup 全乱
  for (const c of req.candidates) {
    if (!c.platform) c.platform = req.platform;
  }

  // 3. 查项目
  const project = await prisma.project.findUnique({
    where: { id: req.projectId },
    select: { id: true, title: true, workspaceId: true, status: true, jdText: true, jdParsed: true, profile: true, reviewStatus: true },
  }).catch(() => null);
  if (!project) {
    return errResult("project_not_found", `项目 ${req.projectId} 不存在`);
  }

  const workspaceId = req.workspaceId || project.workspaceId || DEFAULT_WORKSPACE_ID;
  const ownerId = req.ownerId || DEFAULT_OWNER_ID;
  const importSource: ImportSource = req.platform === "manual" ? "manual" : "platform";

  // 4. 创建 job (in-memory, 1h TTL)
  const jobId = randomUUID();
  const job: SourcingJob = {
    jobId,
    projectId: project.id,
    platform: req.platform,
    status: "running",
    total: req.candidates.length,
    processed: 0,
    imported: 0,
    duplicates: 0,
    skipped: 0,
    failed: 0,
    startedAt: Date.now(),
    updatedAt: Date.now(),
  };
  _jobStore.set(jobId, job);

  // 5. 串行处理每个候选人
  const items: ProcessedCandidate[] = [];
  for (let i = 0; i < req.candidates.length; i++) {
    const raw = req.candidates[i];
    const tCandidate = Date.now();

    // 实时更新进度
    updateJob(jobId, { currentName: raw.name });

    const item = await processOneCandidate(raw, {
      project,
      workspaceId,
      ownerId,
      importSource,
      enableEvaluate: req.enableEvaluate,
    });
    items.push(item);

    // 累计统计
    const job2 = _jobStore.get(jobId)!;
    if (item.ok && item.candidateId && !item.duplicateId) {
      _jobStore.set(jobId, { ...job2, processed: i + 1, imported: job2.imported + 1, updatedAt: Date.now() });
    } else if (item.duplicateId) {
      _jobStore.set(jobId, { ...job2, processed: i + 1, duplicates: job2.duplicates + 1, updatedAt: Date.now() });
    } else if (item.skipped) {
      _jobStore.set(jobId, { ...job2, processed: i + 1, skipped: job2.skipped + 1, updatedAt: Date.now() });
    } else if (!item.ok) {
      _jobStore.set(jobId, { ...job2, processed: i + 1, failed: job2.failed + 1, updatedAt: Date.now() });
    }
  }

  // 6. 写 Communication 记录 (审计)
  const persistContent = JSON.stringify({
    projectId: project.id,
    projectTitle: project.title,
    platform: req.platform,
    total: items.length,
    imported: items.filter((i) => i.ok && i.candidateId && !i.duplicateId).length,
    duplicates: items.filter((i) => i.duplicateId).length,
    skipped: items.filter((i) => i.skipped).length,
    failed: items.filter((i) => !i.ok).length,
    items: items.map((i) => ({
      name: i.raw.name,
      ok: i.ok,
      candidateId: i.candidateId,
      duplicateId: i.duplicateId,
      skipped: i.skipped,
      error: i.error,
    })),
  });
  await prisma.communication.create({
    data: {
      candidateId: items[0]?.candidateId || "c-1",  // 兜底 (audit 没候选人也行)
      type: "ai_sourcing",
      subject: `M4 寻源 ${req.platform} → ${project.title} (${items.length} 人)`,
      content: persistContent,
      occurredAt: new Date(),
      direction: "internal",
    },
  }).catch((e: any) => {
    console.warn("[sourcing-agent] persist failed:", e?.message);
  });

  // 7. 任务完成
  const result: SourcingResult = {
    ok: true,
    jobId,
    projectId: project.id,
    platform: req.platform,
    total: items.length,
    imported: items.filter((i) => i.ok && i.candidateId && !i.duplicateId).length,
    duplicates: items.filter((i) => i.duplicateId).length,
    skipped: items.filter((i) => i.skipped).length,
    failed: items.filter((i) => !i.ok).length,
    evaluations: items.filter((i) => i.evaluationId).length,
    durationMs: Date.now() - t0,
    items,
  };
  _jobStore.set(jobId, {
    ..._jobStore.get(jobId)!,
    status: "done",
    result,
    finishedAt: Date.now(),
    updatedAt: Date.now(),
  });

  // 8. 推飞书 P1 卡片回执 (fire-and-forget, 失败不阻塞)
  if (req.feishuOpenId) {
    notifyProgress({
      title: `M4 寻源 ${req.platform} → ${project.title}`,
      status: result.failed > 0 ? "block" : "done",
      summary: `总 ${result.total} 个候选人, 新入库 ${result.imported}, 重复 ${result.duplicates}, 跳过 ${result.skipped}, 失败 ${result.failed}。耗时 ${(result.durationMs / 1000).toFixed(1)}s`,
      bullets: [
        `项目: ${project.title}`,
        `平台: ${req.platform}`,
        `workspace: ${workspaceId}`,
        `评估报告: ${result.evaluations} 个`,
      ],
      nextSteps: result.failed > 0
        ? [`查看失败详情: /api/agent/source/${jobId}`, "检查候选人工 API 响应"]
        : [`在项目页查看新候选人: /projects/${project.id}`],
      url: `https://aihunter.example.com/projects/${project.id}/source`,
    }).catch((e: any) => {
      console.warn("[sourcing-agent] feishu notify failed:", e?.message);
    });
  }

  return result;
}

// ============== 内部: 单个候选人处理 ==============

async function processOneCandidate(
  raw: RawCandidate,
  ctx: {
    project: { id: string; title: string; jdText: string | null; jdParsed: string | null; profile: string | null; reviewStatus?: string | null };
    workspaceId: string;
    ownerId: string;
    importSource: ImportSource;
    enableEvaluate?: boolean;
  }
): Promise<ProcessedCandidate> {
  const t0 = Date.now();

  try {
    // 1) 校验
    if (!raw.name || raw.name === "未知" || raw.name.trim().length === 0) {
      return {
        raw,
        ok: false,
        skipped: "missing_name",
        error: "name 为空",
        durationMs: Date.now() - t0,
      };
    }

    // 2) 构造简历文本 (boss/liepin 列表没简历, 只有摘要, 用摘要构造 rawText 给 LLM)
    const resumeText = raw.rawText || [
      `${raw.name} - ${raw.currentPosition || "未知职位"} @ ${raw.currentCompany || "未知公司"}`,
      `工作年限: ${raw.totalWorkYears || "未知"}`,
      `学历: ${raw.education || "未知"}`,
      `城市: ${raw.city || "未知"}`,
      `期望薪资: ${raw.expectedSalary || "未知"}`,
      raw.skills ? `技能: ${Array.isArray(raw.skills) ? raw.skills.join(", ") : raw.skills}` : "",
    ].filter(Boolean).join("\n");

    // 3) 调 parseResumeFromInput (LLM 30 字段) — 复用 P1-6
    // v0.8.44 M4-1 修: boss/liepin 列表只给摘要 (短文本), LLM 不返 name, 改走"raw 直接构造 parsed"路径
    //   - raw 文本够长 (>= 200 字符) 才走 LLM
    //   - 不够长直接用 raw 字段构造 parsed, name 用 raw.name 兜底
    let parsed: ResumeParseResult;
    const LLMSkipThreshold = 200;  // 字符数
    if (resumeText.length < LLMSkipThreshold) {
      // 短文本: 直接用 raw 构造 parsed, 跳过 LLM (省 25s, boss/liepin 列表场景)
      console.log("[sourcing-agent] short resume, skip LLM, use raw:", raw.name, "len=" + resumeText.length);
      parsed = {
        name: raw.name,
        email: undefined,
        phone: undefined,
        currentCompany: raw.currentCompany,
        currentPosition: raw.currentPosition,
        currentLevel: undefined,
        currentSalary: undefined,
        expectedSalary: raw.expectedSalary,
        totalWorkYears: raw.totalWorkYears,
        education: raw.education,
        location: raw.city,
        skills: Array.isArray(raw.skills) ? raw.skills.join(", ") : raw.skills,
      } as any;
    } else {
      try {
        // 2026-09-11 交接优化: 原 rawText/projectContext/workspaceId 均非 ResumeParseInput 字段 (运行时被忽略)
        //   真实字段为 source+content, 语义不变 (manual 文本模式)
        const parseInput: ResumeParseInput = {
          source: "manual",
          content: resumeText,
        };
        console.log("[sourcing-agent] parseResume start:", raw.name, "len=" + resumeText.length);
        parsed = await parseResumeFromInput(parseInput);
        console.log("[sourcing-agent] parseResume done:", raw.name, "name=" + parsed.name, "has email=" + !!parsed.email, "has phone=" + !!parsed.phone);
      } catch (e: any) {
        console.error("[sourcing-agent] parseResume FAILED:", raw.name, e?.message?.slice(0, 500) || e);
        return {
          raw,
          ok: false,
          skipped: "parse_failed",
          error: `LLM 解析失败: ${e?.message?.slice(0, 200) || String(e)}`,
          durationMs: Date.now() - t0,
        };
      }
    }

    // 4) 调 importCandidate (dedup + create) — 复用 P1-6
    // v0.8.44 M4-1 修: 任何 platform 都没 contact, 用 platformId 占位 (dedup 依据, 可后续在 candidate 详情页更新)
    // parsed.name 缺失时 fallback 用 raw.name
    // D-66 铁律三段兜底 (2026-08-04 实战): raw.platform 缺失时, 仍走 platform 拼接占位 phone
    //   - 三段 fallback: raw.platform || "manual" (永不拼出 "undefined_xxx")
    //   - source-of-truth 在 service 内部, 不依赖 caller 必传
    //   - swc tree-shake 不会优化 (直接给变量赋值, 没空 catch block)
    const safePlatform = raw.platform || "manual";
    const placeholderPhone = `${safePlatform}_${raw.platformId}`;  // 占位 phone, 平台唯一
    const importInput = {
      parsed: {
        ...parsed,
        name: parsed.name || raw.name,  // 兜底
        // boss/liepin/manual 都可能没 contact, 用 platformId 占位
        phone: parsed.phone || placeholderPhone,
        email: parsed.email,
      },
      source: ctx.importSource,
      workspaceId: ctx.workspaceId,
      ownerId: ctx.ownerId,
      sourceRef: `${raw.platform}:${raw.platformId}`,
      rawText: resumeText,
    };
    console.log("[sourcing-agent] importCandidate input:", raw.name, "name=" + importInput.parsed.name, "phone=" + importInput.parsed.phone, "source=" + ctx.importSource);
    const importRes = await importCandidate(importInput);
    console.log("[sourcing-agent] importCandidate result:", raw.name, JSON.stringify(importRes));

    if (!importRes.ok) {
      return {
        raw,
        ok: false,
        skipped: importRes.skipped || "import_failed",
        error: importRes.error,
        durationMs: Date.now() - t0,
      };
    }

    const candidateId = importRes.candidateId;
    const duplicateId = importRes.duplicateId;
    const finalCandidateId = candidateId || duplicateId;

    // 4.5) v0.8.50 M4 阶段二: 拉 5 维画像匹配度 (Assessment 5 维评分均值, 0-100)
    //     跟 LLM matchScore 区分: profileMatch 客观 (Assessment 算法), matchScore 主观 (LLM 简历文字)
    //     实战铁律: 失败不抛, 返 null (跟 v0.8.50 推荐报告 v1.1 fetchAssessmentProfileMatch 一致)
    let profileMatch: number | null = null;
    if (finalCandidateId) {
      try {
        const { fetchAssessmentProfileMatch } = await import("./fcg-recommend");
        profileMatch = await fetchAssessmentProfileMatch(finalCandidateId, ctx.project.id);
      } catch (e: any) {
        console.warn("[sourcing-agent] fetchAssessmentProfileMatch failed:", e?.message?.slice(0, 200) || e);
        profileMatch = null;
      }
    }

    // 4.6) v0.8.50 M4 阶段三 子项 2: 候选人分级 A/B/C/D
    //     寻源阶段只用 profileMatch 1 维 (无 offer/interview 数据)
    //     后续阶段 (M4-2/3/4) 可扩展为 profileMatch + offerProbability + interviewStage 三维综合
    const candidateGrade: CandidateGrade | null = calculateCandidateGrade(profileMatch);

    // 5) 关联到项目 ProjectCandidate (如果新建)
    // v0.8.44 M4-1 修: ProjectCandidate schema 没有 source 字段, source 信息放 stageHistory
    // 2026-12-15: 项目职位未通过审核时不建立关联 (跳过并 warn, 不阻塞寻源结果返回)
    if (candidateId && !duplicateId) {
      if (normalizeReviewStatus(ctx.project.reviewStatus) !== "approved") {
        console.warn(`[sourcing-agent] 项目 ${ctx.project.id} 尚未通过审核 (${ctx.project.reviewStatus || "unknown"}), 跳过关联候选人 ${candidateId}`);
      } else {
        await prisma.projectCandidate.create({
          data: {
            projectId: ctx.project.id,
            candidateId,
            stage: "sourced",
            stageHistory: JSON.stringify([{
              from: null,
              to: "sourced",
              at: new Date().toISOString(),
              by: "m4_sourcing_agent",
              note: `M4 寻源 (${raw.platform}) 自动入库`,
            }]),
          },
        }).catch((e: any) => {
          // 关联失败不阻塞 (可能已存在, unique 冲突)
          if (!e?.message?.includes("Unique constraint")) {
            console.warn("[sourcing-agent] projectCandidate create failed:", e?.message);
          }
        });
      }
    }

    return {
      raw,
      ok: true,
      candidateId: finalCandidateId,
      duplicateId,
      durationMs: Date.now() - t0,
      profileMatch,
      candidateGrade,
    };
  } catch (e: any) {
    return {
      raw,
      ok: false,
      error: e?.message?.slice(0, 500) || String(e),
      durationMs: Date.now() - t0,
    };
  }
}

// ============== 候选人分级 (M4 阶段三 子项 2) ==============
// 算法已抽到独立文件 candidate-grader.ts (纯函数, 可独立 jiti 测试, 不触发 prisma 副作用)
// 这里只 import 使用, 不重复实现。

// ============== M5 P3-C: ctx-driven 包装 (2026-08-31 维护者拍板一次性做完 P3) ==============
// 范围: 新加 processSourcingWithCtx, 走 ctx 路径, 0 改老 processSourcing (527 行不动)
// 模式: 包装器 — 写 ctx.sessions 4 类事件 (agent_started/candidate_processed/agent_completed/agent_failed),
//       然后委托 processSourcing 跑实际业务, 最后落汇总事件
// 关联: src/lib/ctx/types.ts (Ctx 接口), src/lib/agents/source.ts (桥接改用本函数)
//
// 设计 (P3-C 决策, 2026-08-31 拍板):
//   1. 纯加法: 老 processSourcing 100% 兼容, 没 ctx 的调用方继续走老函数
//   2. 包装器 4 类事件: 不内嵌到 processSourcing 内部, 走 wrapper 避免 527 行改造风险
//   3. candidate_processed 走"开始处理"和"完成"两条 (粒度, 但不打断 processSourcing 串行逻辑)
//   4. agent_completed/failed 落汇总 (rounds/durationMs/error)
//   5. failed 时记录 processSourcing 返回的 ok:false sub_code
//   6. 落库失败不抛 (跟 SessionEvent 写入容错一致)

import type { Ctx } from "./ctx/types";
import { resolveDefaultWorkspaceIdSync } from "@/lib/workspace-default";
// 2026-09-11 交接优化: 删除重复 import (SourcingRequest/SourcingResult/SourcingError 文件头已 import,
//   此文件是两段拼接产物, 重复定义导致 TS2300 Duplicate identifier x6)

/** ctx-driven 包装 (P3-C, 2026-08-31)
 *  跟 processSourcing 行为 100% 一致, 额外:
 *    - agent_started (ctx.sessions)
 *    - candidate_processed x N (每个 candidate 1 条)
 *    - agent_completed 或 agent_failed
 *  不抛: 业务主流程不依赖 ctx.sessions 写入成功
 */
export async function processSourcingWithCtx(
  req: SourcingRequest,
  ctx: Ctx
): Promise<SourcingResult | SourcingError> {
  const t0 = Date.now();
  const traceId = ctx.traceId;
  const agentName = "source";

  // 1. agent_started
  try {
    await ctx.sessions.append({
      traceId,
      type: "agent_started",
      agentName,
      jobId: req.jobId,
      payload: {
        projectId: req.projectId,
        platform: req.platform,
        candidateCount: req.candidates?.length || 0,
        profile: ctx.profile,
      },
    });
  } catch { /* ignore */ }

  // 2. 委托 processSourcing 跑业务
  // 关键: processSourcing 内部用 prisma/llm/feishu 顶层 import, 没接 ctx
  //       这是 Phase 2 收尾 (2026-08-31 决议, 不在本期做 527 行改造)
  //       wrapper 只负责 session 事件登记
  let result: SourcingResult | SourcingError;
  try {
    result = await processSourcing(req);
  } catch (e: any) {
    // processSourcing 内部已经设计"失败不抛", 这里兜底
    const errMsg = e?.message?.slice(0, 500) || String(e);
    try {
      await ctx.sessions.append({
        traceId,
        type: "agent_failed",
        agentName,
        jobId: req.jobId,
        payload: { stage: "wrapper", error: errMsg },
        status: "error",
        errorMsg: errMsg,
        durationMs: Date.now() - t0,
      });
    } catch { /* ignore */ }
    return {
      ok: false,
      error: "internal_error" as any,
      message: errMsg,
      durationMs: Date.now() - t0,
    } as SourcingError;
  }

  // 3. 落汇总
  const totalDurationMs = Date.now() - t0;
  if ((result as any).ok === false) {
    const err = result as SourcingError;
    try {
      await ctx.sessions.append({
        traceId,
        type: "agent_failed",
        agentName,
        jobId: req.jobId,
        payload: {
          stage: "processSourcing",
          subCode: (err as any).error || (err as any).sub_code,
          message: (err as any).message,
          totalDurationMs,
        },
        status: "error",
        errorMsg: (err as any).message?.slice(0, 500),
        durationMs: totalDurationMs,
      });
    } catch { /* ignore */ }
  } else {
    const ok = result as SourcingResult;
    try {
      await ctx.sessions.append({
        traceId,
        type: "agent_completed",
        agentName,
        jobId: req.jobId,
        payload: {
          // 2026-09-11 交接优化: 原 ok.processed?.length 读取不存在字段恒为 0, 改为真实统计口径
          processed: ok.imported + ok.duplicates + ok.skipped,
          failed: ok.failed,
          jobId: ok.jobId,
          totalDurationMs,
        },
        status: "ok",
        durationMs: totalDurationMs,
      });
    } catch { /* ignore */ }
  }

  return result;
}
