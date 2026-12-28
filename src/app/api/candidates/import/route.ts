// AI Hunter · 候选人批量导入 API (2026-12-28 品聘借鉴 · 第 7 项)
//
// POST /api/candidates/import
// Body: {
//   candidates: Array<Record<string, any>>,   // 行对象 (键可以是规范 key / 中文表头 / 常见别名, 服务端统一归一)
//   dedupStrategy?: "skip" | "replace" | "attach" | "keep-both",  // 缺省 skip
//   source?: string                            // 缺省 ColdCall
// }
// Response: {
//   ok: true, strategy,
//   created, skipped, replaced, attached, failed,
//   summary: { created, skipped, replaced, attached, failed },
//   results: [{ index, name, action, candidateId?, duplicateOf?, matchFields?, message? }]
// }
//
// 品聘口径三策略:
//   - skip (默认): 重复简历不入库, 跳过并在结果中报告;
//   - replace (选项 A): 重复简历替换已存在简历, 原简历原文存为附件 (+ rawResumeHistory 历史);
//   - attach (选项 B): 重复简历存成原简历的附件 (不覆盖正文, 同时写入 rawResumeHistory);
//   - keep-both: 兼容现有去重策略 3 (新旧并存), 仅 API 接受, 不在界面暴露。
//
// 鉴权与归属: session 鉴权 (requireUser) + workspace 隔离 (查重与写入都限定在当前用户 workspace) +
//   ownerId = 当前登录用户 + 默认 source=ColdCall + candidateType=resume。

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { prisma } from "@/lib/prisma";
import { dedupCandidate } from "@/lib/dedup";
import {
  buildOverwriteData,
  candidateFieldsFromParsed,
  numValue,
  resumeTextFor,
} from "@/lib/ingest-fields";
import { syncResumeSections } from "@/lib/resume-sections";
import { archiveResumeTextAsAttachment } from "@/lib/resume-archive";
import { normalizeDuplicateStrategy, normalizeImportRow } from "@/lib/csv-parse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_ROWS = 2000;
const DEFAULT_SOURCE = "ColdCall";

interface ImportRowOutcome {
  index: number;
  name: string;
  action: "created" | "skipped" | "replaced" | "attached" | "failed";
  candidateId?: string;
  duplicateOf?: string;
  matchFields?: string[];
  attachmentId?: string | null;
  strategy?: string;
  message?: string;
}

/** 标签统一存成 JSON 数组字符串 (Candidate.tags 为 JSON 数组列) */
function normalizeTags(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (Array.isArray(raw)) {
    const arr = raw.map((x) => String(x ?? "").trim()).filter(Boolean);
    return arr.length ? JSON.stringify(arr) : null;
  }
  const s = String(raw).trim();
  if (!s) return null;
  try {
    const parsed = JSON.parse(s);
    if (Array.isArray(parsed)) {
      const arr = parsed.map((x) => String(x ?? "").trim()).filter(Boolean);
      return arr.length ? JSON.stringify(arr) : null;
    }
  } catch {
    // 普通文本标签, 按常见分隔符切
  }
  const arr = s.split(/[,，、;；|]/).map((x) => x.trim()).filter(Boolean);
  return arr.length ? JSON.stringify(arr) : null;
}

/** 工作经历如果正好是 JSON 数组 (导入中心/解析产物), 解析出来给查重的履历模糊维度用 */
function parseWorkExpArray(raw: unknown): Array<{ company: string; title?: string }> {
  if (Array.isArray(raw)) return raw.filter((x) => x && typeof x === "object");
  if (typeof raw === "string" && raw.trim().startsWith("[")) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.filter((x) => x && typeof x === "object");
    } catch {
      // 非 JSON (自由文本), 不参与履历模糊匹配
    }
  }
  return [];
}

/** 从出生日期 (如 1990-05-01 / 1990年5月 / 1990.5) 估算年龄, 只有年份合理时才给值 */
function ageFromBirthDate(raw: unknown): number | undefined {
  const s = String(raw ?? "").trim();
  if (!s) return undefined;
  const m = s.match(/(19|20)\d{2}/);
  if (!m) return undefined;
  const year = parseInt(m[0], 10);
  const nowYear = new Date().getFullYear();
  if (year < 1940 || year > nowYear) return undefined;
  return nowYear - year;
}

/**
 * 一行导入数据 → 解析产物形态 (供 candidateFieldsFromParsed / buildOverwriteData 复用)。
 * 30 个品聘字段里 Candidate 没有独立列的 (出生日期/职能/主题/电话/户口/婚姻/学历/培训/部门/期望地点/备注/学校/QQ/微信)
 * 全部保留在 rawResumeText 的 JSON 原文里, 不丢数据。
 */
function buildParsedFromRow(row: Record<string, any>, source: string): Record<string, any> {
  const r = normalizeImportRow(row);
  const email = r.email ? r.email.trim().toLowerCase() : undefined;
  const age = numValue(r.age) ?? ageFromBirthDate(r.birthDate);
  const rawText = r.rawResumeText || JSON.stringify(r);
  return {
    ...r,
    name: (r.name || "").trim(),
    email,
    phone: r.phone || r.altPhone || undefined,
    gender: r.gender || undefined,
    age,
    location: r.location || r.expectedLocation || undefined,
    currentCompany: r.currentCompany || undefined,
    currentPosition: r.currentPosition || undefined,
    totalWorkYears: r.totalWorkYears || undefined,
    currentSalary: r.currentSalary || undefined,
    expectedSalary: r.expectedSalary || undefined,
    industryExp: r.industryExp || r.jobFunction || "",
    languages: r.languages || "",
    certifications: r.certifications || r.trainingExperiences || "",
    education:
      r.education ||
      [r.school, r.educationDegree].filter(Boolean).join(" ") ||
      undefined,
    workExperiences: r.workExperiences || r.workExperience || undefined,
    skills: r.skills || "",
    tags: r.tags || undefined,
    rawResumeText: rawText,
    rawText,
    source: r.source || source,
    sourceUrl: r.sourceUrl || r.source || source,
  };
}

/** 解析产物 → Candidate 可写列 (跟 /api/extension/ingest 的 buildCreateData 同一份字段口径) */
function toCreateData(parsed: Record<string, any>, ctx: { workspaceId: string; ownerId: string }) {
  const normalized = {
    ...parsed,
    currentPosition: parsed.currentPosition ?? parsed.expectedPosition,
    totalWorkYears: parsed.totalWorkYears ?? parsed.years,
    workExperiences: parsed.workExperiences ?? parsed.workExperience,
  };
  return {
    workspaceId: ctx.workspaceId,
    ownerId: ctx.ownerId,
    name: parsed.name,
    email: parsed.email ?? null,
    phone: parsed.phone ?? null,
    ...candidateFieldsFromParsed(normalized),
    sourceUrl: parsed.sourceUrl ?? null,
    rawResumeText: resumeTextFor(parsed),
    tags: normalizeTags(parsed.tags),
    candidateType: "resume",
    status: "active",
  };
}

/** 三张简历子表 (工作/项目/教育) 同步; 失败不阻塞主流程 */
async function syncSectionsSafe(candidateId: string, parsed: Record<string, any>) {
  try {
    await syncResumeSections(prisma, candidateId, {
      workExperiences: parsed.workExperiences,
      projectExperiences: parsed.projectExperiences,
      education: parsed.educations ?? parsed.education,
    });
  } catch (e: any) {
    console.warn(`[candidates/import] 子表写入失败 (候选人 ${candidateId}):`, e?.message || e);
  }
}

export async function POST(req: NextRequest) {
  let me: ReturnType<typeof requireUser>;
  try {
    me = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体不是合法 JSON" }, { status: 400 });
  }

  // 兼容直接 POST 数组或 { candidates: [...] }
  const rawRows: any[] = Array.isArray(body) ? body : Array.isArray(body?.candidates) ? body.candidates : [];
  if (!Array.isArray(rawRows) || rawRows.length === 0) {
    return NextResponse.json(
      { error: "empty_candidates", message: "没有可导入的数据行" },
      { status: 400 },
    );
  }
  if (rawRows.length > MAX_ROWS) {
    return NextResponse.json(
      { error: "too_many_rows", message: `单次最多导入 ${MAX_ROWS} 行, 请拆分文件后重试` },
      { status: 400 },
    );
  }

  const strategy = normalizeDuplicateStrategy(body?.dedupStrategy);
  const source = (typeof body?.source === "string" && body.source.trim()) || DEFAULT_SOURCE;

  // workspace / owner: 查当前用户在库里的 workspaceId (session 用户带 workspace 隔离), 查不到回退默认 workspace
  let workspaceId = "";
  try {
    const dbUser = await prisma.user.findUnique({
      where: { id: me.id },
      select: { id: true, workspaceId: true },
    });
    workspaceId = dbUser?.workspaceId || (await resolveDefaultWorkspaceId());
  } catch (e: any) {
    console.warn("[candidates/import] 解析 workspace 失败, 回退默认:", e?.message || e);
    workspaceId = await resolveDefaultWorkspaceId();
  }
  const ctx = { workspaceId, ownerId: me.id };

  let createdCount = 0;
  let skippedCount = 0;
  let replacedCount = 0;
  let attachedCount = 0;
  let failedCount = 0;
  const results: ImportRowOutcome[] = [];

  for (let i = 0; i < rawRows.length; i++) {
    const parsed = buildParsedFromRow(rawRows[i], source);
    const name = parsed.name || "";
    if (!name) {
      failedCount++;
      results.push({ index: i, name: "", action: "failed", message: "缺少姓名" });
      continue;
    }

    try {
      const workExpArr = parseWorkExpArray(parsed.workExperiences);
      const dedup = await dedupCandidate(
        {
          name,
          email: parsed.email,
          phone: parsed.phone,
          currentCompany: parsed.currentCompany,
          currentPosition: parsed.currentPosition,
          workExperiences: workExpArr as any,
        },
        {
          workspaceId: ctx.workspaceId,
          // 没给结构化履历时跳过 LLM 履历模糊匹配 (省调用、结果稳定); 精确/公司匹配照常
          skipFuzzy: workExpArr.length === 0,
        },
      );
      const top = dedup.matches?.[0];
      const isDup = dedup.isDuplicate && !!top && top.confidence >= 0.7;

      if (!isDup) {
        const created = await prisma.candidate.create({ data: toCreateData(parsed, ctx) as any });
        await syncSectionsSafe(created.id, parsed);
        createdCount++;
        results.push({ index: i, name, action: "created", candidateId: created.id });
        continue;
      }

      const existing = await prisma.candidate.findUnique({ where: { id: top!.candidateId } });
      if (!existing) {
        // 查重命中但记录刚好被删: 按新建处理, 不丢数据
        const created = await prisma.candidate.create({ data: toCreateData(parsed, ctx) as any });
        await syncSectionsSafe(created.id, parsed);
        createdCount++;
        results.push({ index: i, name, action: "created", candidateId: created.id });
        continue;
      }
      const matchFields = top!.matchFields || [];

      // 默认策略: 重复简历不入库 (跳过并报告)
      if (strategy === "skip") {
        skippedCount++;
        results.push({
          index: i,
          name,
          action: "skipped",
          candidateId: existing.id,
          duplicateOf: existing.id,
          matchFields,
          message: `重复：${existing.name}`,
        });
        continue;
      }

      // 选项 A (replace): 重复简历替换已存在简历, 原简历存成附件
      //   采用原地覆盖 (buildOverwriteData) 而不是新建记录: 与批量导入「覆盖旧档案」/ ingest update 现有
      //   归档机制最贴近 —— 旧 rawResumeText 会压入 rawResumeHistory, 同时再存一份 txt 附件挂到原候选人下。
      if (strategy === "replace") {
        const prevRaw = existing.rawResumeText || "";
        const { data: overwriteData, archived } = buildOverwriteData(parsed, existing as any);
        const updated = await prisma.candidate.update({
          where: { id: existing.id },
          data: { ...overwriteData, candidateType: "resume" } as any,
        });
        let attachmentId: string | null = null;
        if (prevRaw.trim()) {
          attachmentId = await archiveResumeTextAsAttachment({
            candidateId: updated.id,
            rawText: prevRaw,
            label: "旧简历",
            uploadedById: me.id,
            note: "重复简历替换前的原简历 (品聘借鉴)",
          });
        }
        await syncSectionsSafe(updated.id, parsed);
        replacedCount++;
        results.push({
          index: i,
          name,
          action: "replaced",
          candidateId: updated.id,
          duplicateOf: existing.id,
          matchFields,
          attachmentId,
          message: archived ? "已用新简历替换，原简历已存为附件" : "已用新简历替换",
        });
        continue;
      }

      // 选项 B (attach): 重复简历存成原简历的附件 (不覆盖正文)
      //   已有候选人正文字段一律不动: 新简历压入 rawResumeHistory + 存一份 txt 附件挂到原候选人下。
      if (strategy === "attach") {
        const newRaw = resumeTextFor(parsed);
        let hist: any[] = [];
        try {
          const parsedHist = existing.rawResumeHistory ? JSON.parse(existing.rawResumeHistory) : [];
          if (Array.isArray(parsedHist)) hist = parsedHist;
        } catch {
          hist = [];
        }
        hist.push({
          capturedAt: new Date().toISOString(),
          rawText: newRaw,
          source: parsed.source || "import_center",
          mergedFromCandidateId: null,
          note: "重复简历存为附件 (品聘借鉴 attach)",
        });
        await prisma.candidate.update({
          where: { id: existing.id },
          data: { rawResumeHistory: JSON.stringify(hist), dedupedAt: new Date() } as any,
        });
        const attachmentId = await archiveResumeTextAsAttachment({
          candidateId: existing.id,
          rawText: newRaw,
          label: "重复简历",
          uploadedById: me.id,
          note: "重复简历存为附件，不覆盖原简历 (品聘借鉴)",
        });
        attachedCount++;
        results.push({
          index: i,
          name,
          action: "attached",
          candidateId: existing.id,
          duplicateOf: existing.id,
          matchFields,
          attachmentId,
        });
        continue;
      }

      // 兼容现有去重策略 3 (keep-both 新旧并存): 旧候选人保留并归档, 新建候选人关联旧
      if (strategy === "keep-both") {
        if (existing.rawResumeText) {
          let oldHist: any[] = [];
          try {
            const parsedHist = existing.rawResumeHistory ? JSON.parse(existing.rawResumeHistory) : [];
            if (Array.isArray(parsedHist)) oldHist = parsedHist;
          } catch {
            oldHist = [];
          }
          oldHist.push({
            capturedAt: existing.updatedAt,
            rawText: existing.rawResumeText,
            source: existing.sourceUrl || "previous_ingest",
            mergedFromCandidateId: null,
          });
          await prisma.candidate.update({
            where: { id: existing.id },
            data: { rawResumeHistory: JSON.stringify(oldHist), dedupedAt: new Date() } as any,
          });
          await archiveResumeTextAsAttachment({
            candidateId: existing.id,
            rawText: existing.rawResumeText,
            label: "旧简历",
            uploadedById: me.id,
            note: "重复简历并存时的旧简历 (品聘借鉴)",
          });
        }
        const created = await prisma.candidate.create({
          data: {
            ...toCreateData(parsed, ctx),
            mergedFromCandidateId: existing.id,
            dedupedAt: new Date(),
          } as any,
        });
        await syncSectionsSafe(created.id, parsed);
        createdCount++;
        results.push({
          index: i,
          name,
          action: "created",
          strategy: "keep-both",
          candidateId: created.id,
          duplicateOf: existing.id,
          matchFields,
        });
        continue;
      }

      // 理论上不会走到这里 (策略已归一化), 兜底按跳过处理
      skippedCount++;
      results.push({ index: i, name, action: "skipped", candidateId: existing.id, duplicateOf: existing.id, matchFields });
    } catch (e: any) {
      failedCount++;
      results.push({
        index: i,
        name,
        action: "failed",
        message: String(e?.message || e).slice(0, 200),
      });
    }
  }

  return NextResponse.json({
    ok: true,
    strategy,
    source,
    created: createdCount,
    skipped: skippedCount,
    replaced: replacedCount,
    attached: attachedCount,
    failed: failedCount,
    summary: {
      created: createdCount,
      skipped: skippedCount,
      replaced: replacedCount,
      attached: attachedCount,
      failed: failedCount,
    },
    results,
  });
}
