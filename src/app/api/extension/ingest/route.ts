// AI Hunter 扩展 API · 候选人入库 (创建/更新/批量去重)
// POST /api/extension/ingest
// Body: { candidate, mode?: 'create' | 'update' | 'ingest-batch', candidateId?, dedupStrategy? }
// Response (create/update): { ok, action: 'created' | 'updated', id }
// Response (ingest-batch): { ok, action: 'ingested', results: [{candidateId, dedupAction, dedupMatchFields?}] }
//
// v0.7.7.7 决策: 批量导入 (一次性多份简历) 支持去重策略
//   - 'skip' (策略 1): 重复简历不入库 (跳过, 返原 candidate id)
//   - 'replace' (策略 2): 重复简历替换 (旧 candidate 删除, 新 candidate 创建; 旧 rawText 存 rawResumeHistory on new candidate)
//   - 'keep-both' (策略 3, 维护者拍板): 新旧并存 (旧 candidate 保留 + rawText 推入 rawResumeHistory; 新 candidate 创建 + mergedFromCandidateId 指向旧)

import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
// 2026-12-10: 扩展令牌通道 (Bearer) + 人的会话通道并存
import { resolveExtensionCaller, requireScope } from "@/lib/extension-auth";
// 2026-12-10: ownerId 必须解析成库里真实存在的 User (老代码兜底 "user-default-001" 在生产不存在 ⇒ 外键失败)
import { resolveDefaultOwnerId } from "@/lib/owner-default";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { dedupCandidate } from "@/lib/dedup";
import { syncResumeSections, hasSectionInput } from "@/lib/resume-sections";
import { trackError } from "@/lib/error-tracker";
import { buildOverwriteData, candidateFieldsFromParsed, resumeTextFor } from "@/lib/ingest-fields";
import { archiveResumeTextAsAttachment } from "@/lib/resume-archive";

interface IngestBody {
  candidate: {
    name?: string;
    email?: string;
    phone?: string;
    location?: string;
    currentCompany?: string;
    currentPosition?: string;
    currentLevel?: string;
    expectedPosition?: string;
    expectedSalary?: number;
    age?: number;
    years?: number;
    education?: string;
    skills?: string[];
    workExperience?: any[];
    workExperiences?: any[];
    rawUrl?: string;
    source?: string;
    [key: string]: any;
  };
  mode?: "create" | "update" | "ingest-batch";
  candidateId?: string;
  /** v0.7.7.7: 批量去重策略 (ingest-batch mode 生效)
   *  v0.7.18 加 'keep-history-only' (维护者拍板 12:21): 命中重复时仅把新简历存为附件, 不创建新 candidate */
  dedupStrategy?: "skip" | "replace" | "keep-both" | "keep-history-only";
}

/** 把 candidate 包装成 rawText (跟 prisma.rawResumeText 格式一致) */
function buildCandidateRawText(c: any): string {
  return JSON.stringify(c);
}



/** 创建 candidate 的核心逻辑 (复用给 create + keep-both 策略) */
async function createCandidate(candidate: IngestBody["candidate"], ctx: IngestCtx) {
  // 字段清单统一由 buildCreateData 提供 (原来这里和它各写一份, 两份都丢字段)
  const created = await prisma.candidate.create({ data: buildCreateData(candidate, ctx) });

  // 三张子表 (工作/项目/教育经历)。
  // 人才画像读的是子表而不是 Candidate 上的 JSON 列 (prisma.education.findMany 等),
  // 所以只写 JSON 列不建子表, 画像那边依然是空的。
  await syncSectionsSafe(created.id, candidate);

  return created;
}

/**
 * 子表同步的统一入口 (三个创建分支都调)。
 * 失败不抛 —— 候选人已入库, 子表失败不该让整单回滚。
 *
 * 2026-11-30 第二十一轮: 从"console.warn 一行"改为写 ErrorLog。
 * 原来那种写法等于把断链藏起来: 候选人正常入库、界面也正常 (界面读主表 JSON),
 * 只有画像在挨饿, 而画像表现成"数据不足"看着像正常状态。这次 3 位真实候选人
 * 就是这么静默丢了全部经历。
 */
async function syncSectionsSafe(candidateId: string, candidate: IngestBody["candidate"]) {
  const input = {
    workExperiences: candidate.workExperiences ?? candidate.workExperience,
    projectExperiences: candidate.projectExperiences,
    // 2026-12-10: 优先用**结构化**的 educations 数组 (采集侧给的是 [{school,degree,major,...}])。
    //   原来只认 candidate.education (单值字符串, 形如 "本科") ⇒ 会走自由文本兜底路径,
    //   把 "本科" 当成学校名 ⇒ 教育子表出现 school="本科" / degree="本科" 的错数据。
    //   保留 education 兜底: 早期调用方 (以及库里 education = "清华大学 本科" 这种手工形态) 仍能工作。
    education: (candidate as any).educations ?? candidate.education,
  };
  try {
    const counts = await syncResumeSections(prisma, candidateId, input);
    const total = counts.works + counts.projects + counts.educations;
    if (total === 0 && hasSectionInput(input)) {
      await trackError(
        new Error(`子表映射后 0 行 (输入有内容): candidate=${candidateId} name=${candidate.name ?? "?"}`),
        { source: "api", level: "error", url: "/api/extension/ingest", method: "POST" }
      );
    }
  } catch (e: any) {
    await trackError(
      new Error(`子表写入失败 (候选人已入库 ${candidateId}): ${e?.message || e}`),
      { source: "api", level: "error", url: "/api/extension/ingest", method: "POST" }
    );
  }
}

/** 本次请求要用的 workspace/owner (请求内解析, 不再用模块级常量) */
interface IngestCtx {
  workspaceId: string;
  ownerId: string;
}

export async function POST(req: NextRequest) {
  let body: IngestBody;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const { candidate, mode = "create", candidateId, dedupStrategy = "keep-both" } = body;

  // =========================================================
  // 鉴权 (2026-12-10 补上)
  // =========================================================
  // ⚠️ 这个端点之前**完全没有身份校验** —— middleware 把 /api/extension/ingest
  //   放进了 PUBLIC_PATHS, 而 middleware 在生产只检查 cookie **是否存在**、不验签,
  //   且端点内没有 requireUser ⇒ **任何人都能往生产库塞候选人** (实测确认)。
  //   现在改成: 人的 session (requireUser) 或 扩展令牌 (Bearer aiext_xxx, 按 scope 判)。
  const auth = await resolveExtensionCaller(req);
  if (!auth.ok) return auth.response!;
  // 扩展令牌按动作细分权限; 人的会话 (scopes === "all") 一律放行
  const needScope =
    mode === "update"
      ? "candidate:update"
      : mode === "ingest-batch" && dedupStrategy === "keep-history-only"
        ? "attachment:save"
        : "candidate:create";
  const scopeErr = requireScope(auth.caller!, needScope as any);
  if (scopeErr) return scopeErr;

  // 2026-12-10: workspace/owner 在**请求内**解析 (原来用模块级顶层 await 常量,
  //   模块加载时求值一次 ⇒ 那一刻解析不到就永久固定成不存在的 id)。
  //   ownerId 尤其关键: 老兜底值 "user-default-001" 在生产 User 表里不存在
  //   ⇒ 候选人入库必撞外键失败 (实测 2026-12-10)。
  let ctx: IngestCtx;
  try {
    ctx = {
      workspaceId: await resolveDefaultWorkspaceId(),
      ownerId: await resolveDefaultOwnerId(),
    };
  } catch (e: any) {
    return NextResponse.json(
      { error: "workspace_owner_unresolved", message: String(e?.message || e).slice(0, 200) },
      { status: 500 },
    );
  }

  if (!candidate?.name) {
    return NextResponse.json({ error: "missing_name" }, { status: 400 });
  }

  try {
    // === 更新已存在候选人 (单条) — 批量导入勾选"覆盖旧档案"也走这里 ===
    if (mode === "update" && candidateId) {
      const existing = await prisma.candidate.findUnique({ where: { id: candidateId } });
      if (!existing) {
        return NextResponse.json(
          { error: "candidate_not_found", message: `候选人 ${candidateId} 不存在` },
          { status: 404 },
        );
      }
      // 2026-12-18: 字段清单统一走 candidateFieldsFromParsed (跟创建同一套, 不再手写漏字段);
      //   覆盖前旧 rawResumeText 归档进 rawResumeHistory, 旧简历仍可追溯。
      const { data: overwriteData, archived } = buildOverwriteData(candidate as any, existing as any);
      const prevRaw = existing.rawResumeText || "";
      const updated = await prisma.candidate.update({
        where: { id: candidateId },
        data: overwriteData as any,
      });
      // 2026-12-22 品聘借鉴: 覆盖前旧简历存一份 txt 附件 (失败不阻塞)
      let archivedAttachmentId: string | null = null;
      if (archived && prevRaw.trim()) {
        archivedAttachmentId = await archiveResumeTextAsAttachment({
          candidateId: updated.id,
          rawText: prevRaw,
          label: "旧简历",
          uploadedById: (auth?.caller as any)?.userId || null,
          note: "覆盖前旧简历 (品聘借鉴: 旧简历存附件)",
        });
      }
      // 子表随更新重建 (与手工编辑接口同语义)
      try {
        await syncResumeSections(prisma, updated.id, {
          workExperiences: candidate.workExperiences ?? candidate.workExperience,
          projectExperiences: candidate.projectExperiences,
          education: (candidate as any).educations ?? candidate.education,
        });
      } catch (e: any) {
        console.warn(`[ingest] 更新时子表写入失败 (候选人 ${updated.id}):`, e?.message || e);
      }
      return NextResponse.json({ ok: true, action: "updated", id: updated.id, archivedPrevious: archived, archivedAttachmentId });
    }

    // === v0.7.7.7: 批量去重 (单条入口) ===
    // 用 dedup.ts 查现有库, 命中按 dedupStrategy 处理
    if (mode === "ingest-batch") {
      const dedupResult = await dedupCandidate({
        name: candidate.name!,
        email: candidate.email,
        phone: candidate.phone,
        currentCompany: candidate.currentCompany,
        workExperiences: candidate.workExperiences ?? candidate.workExperience,
      } as any, { workspaceId: ctx.workspaceId });

      const topMatch = dedupResult.matches?.[0];

      // 情况 1: 没命中重复, 正常创建
      if (!dedupResult.isDuplicate || (topMatch && topMatch.confidence < 0.6)) {
        const created = await createCandidate(candidate, ctx);
        return NextResponse.json({
          ok: true,
          action: "ingested",
          results: [{
            candidateId: created.id,
            dedupAction: "created",
            dedupMatchFields: [],
          }],
        });
      }

      // 情况 2: 命中重复
      const existingId = topMatch!.candidateId;
      const matchFields = topMatch!.matchFields;

      if (dedupStrategy === "skip") {
        // 策略 1: 跳过 (返原 candidate id)
        return NextResponse.json({
          ok: true,
          action: "ingested",
          results: [{
            candidateId: existingId,
            dedupAction: "skipped",
            dedupMatchFields: matchFields,
          }],
        });
      }

      if (dedupStrategy === "replace") {
        // 策略 2: 替换 — 旧 candidate 删除, 新 candidate 创建, 旧 rawText 存到新 rawResumeHistory
        const existing = await prisma.candidate.findUnique({ where: { id: existingId } });
        const oldRawHistory: any[] = existing?.rawResumeHistory ? JSON.parse(existing.rawResumeHistory) : [];
        // 把旧 rawResumeText 也存一份进 history (这样新 candidate 的 history 包含 2 个版本: 老老 + 老)
        if (existing?.rawResumeText) {
          oldRawHistory.push({
            capturedAt: existing.updatedAt,
            rawText: existing.rawResumeText,
            source: existing.sourceUrl || "previous_ingest",
            mergedFromCandidateId: null,
          });
        }
        // 创建新 candidate (主键, 持有最新 rawText)
        const created = await prisma.candidate.create({
          data: {
            ...(await buildCreateData(candidate, ctx)),
            rawResumeHistory: JSON.stringify(oldRawHistory),
            mergedFromCandidateId: existingId,
            dedupedAt: new Date(),
          } as any,
        });
        await syncSectionsSafe(created.id, candidate);
        // 2026-12-22 品聘借鉴: 被替换的旧简历原文也存成附件 (挂在 surviving 记录上)
        if (existing?.rawResumeText) {
          await archiveResumeTextAsAttachment({
            candidateId: created.id,
            rawText: existing.rawResumeText,
            label: "旧简历",
            note: "替换前的旧简历 (品聘借鉴)",
          });
        }
        // 软删除旧 candidate (合并到新, 关联保留 via mergedFromCandidateId)
        // v0.7.18 修: prisma Candidate schema 没 status 字段, 改用 mergedFromCandidateId 双向关联
        await prisma.candidate.update({
          where: { id: existingId },
          data: { mergedFromCandidateId: created.id } as any,
        });
        // v0.8.14 D1 #9 v1.1 #3: 旧 candidate 的 Communication 全部迁到新 candidate
        //   包含 calendarEventId (跟 Communication 一起搬, 飞书日历事件保持原状)
        //   后续新 candidate 触发 sync 时会创建新 event, 旧 event 自然过期 (飞书日历上保留, 顾问/PM 看到 title 还是旧名)
        const migratedComms = await prisma.communication.updateMany({
          where: { candidateId: existingId },
          data: { candidateId: created.id },
        });

        // v0.8.15 D1 #9 v1.1 #3 完美迁移: 删旧 event + 让新 candidate 同步时建新 event
        //   (v0.8.14 阶段: 旧 event 飞书日历上保留, 顾问/PM 看到 title 还是旧名 — 不完美)
        //   流程:
        //     1) 查迁过来的 Communication, 找所有有 calendarEventId 的
        //     2) 串行 delete 旧 event (并发删可能 race condition, lark-cli 不保证原子)
        //     3) 清空 Communication.calendarEventId (sync 时建新 event)
        //     4) 写 AuditLog 记录完美迁移
        //   失败处理: 跟之前铁律一致 — 日历同步失败不阻塞主流程, try-catch 包住, 失败 fallback 到 v0.8.14 行为
        let deletedCalendarEventIds: string[] = [];
        let calendarMigrationFailed: string | null = null;
        try {
          const commsWithEvent = await prisma.communication.findMany({
            where: {
              candidateId: created.id,
              calendarEventId: { not: null },
            },
            select: { id: true, calendarEventId: true },
          });

          if (commsWithEvent.length > 0) {
            // 串行 delete (lark-cli 不并发)
            for (const c of commsWithEvent) {
              if (!c.calendarEventId) continue;
              try {
                const { deleteCalendarEvent } = await import("@/lib/feishu-calendar");
                const dr = await deleteCalendarEvent(c.calendarEventId, { needNotification: false });
                if (dr.ok) {
                  deletedCalendarEventIds.push(c.calendarEventId);
                } else {
                  // 缺 scope 或失败, 记录但不阻塞
                  console.warn(`[ingest/replaced] delete event ${c.calendarEventId} 失败:`, dr.message);
                }
              } catch (e: any) {
                console.warn(`[ingest/replaced] delete event ${c.calendarEventId} 异常:`, e?.message);
              }
            }

            // 清空 calendarEventId, 让 sync 时建新 event
            if (deletedCalendarEventIds.length > 0) {
              await prisma.communication.updateMany({
                where: {
                  candidateId: created.id,
                  calendarEventId: { in: deletedCalendarEventIds },
                },
                data: {
                  calendarEventId: null,
                  calendarSyncStatus: "pending", // 触发 sync 时新建
                  calendarSyncedAt: null,
                },
              });
            }
          }
        } catch (e: any) {
          // 完美迁移失败, 退到 v0.8.14 行为 (旧 event 保留)
          calendarMigrationFailed = e?.message || "未知错误";
          console.error(`[ingest/replaced] 完美日历迁移失败, 退到 v0.8.14 行为:`, calendarMigrationFailed);
        }

        // 写 AuditLog 记录迁移 (跟 merge 一起, 便于审计)
        await prisma.auditLog.create({
          data: {
            workspaceId: candidate.workspaceId || ctx.workspaceId,
            userId: ctx.ownerId,
            action: "communication_migrate_on_candidate_merge",
            resource: "candidate",
            resourceId: created.id,
            metadata: JSON.stringify({
              fromCandidateId: existingId,
              toCandidateId: created.id,
              migratedCount: migratedComms.count,
              includesCalendarEventIds: true,
              // v0.8.15 加: 完美迁移标志
              calendarMigration: calendarMigrationFailed
                ? { status: "fallback_v0814", reason: calendarMigrationFailed }
                : {
                    status: deletedCalendarEventIds.length > 0 ? "perfect" : "no_calendar_events",
                    deletedEventIds: deletedCalendarEventIds,
                  },
              at: new Date().toISOString(),
            }),
          },
        });
        return NextResponse.json({
          ok: true,
          action: "ingested",
          results: [{
            candidateId: created.id,
            dedupAction: "replaced",
            dedupMatchFields: matchFields,
            oldCandidateId: existingId,
            migratedCommunications: migratedComms.count,
            // v0.8.15 加: 完美迁移结果
            calendarMigration: calendarMigrationFailed
              ? { status: "fallback_v0814" }
              : { status: "perfect", deletedEventCount: deletedCalendarEventIds.length },
          }],
        });
      }

      // 策略 3 (keep-both, 维护者拍板): 新旧并存
      // 1) 旧 candidate 保留, 旧 rawResumeText 推入 rawResumeHistory
      if (dedupStrategy === "keep-both") {
        const existing = await prisma.candidate.findUnique({ where: { id: existingId } });
        const oldHistory: any[] = existing?.rawResumeHistory ? JSON.parse(existing.rawResumeHistory) : [];
        if (existing?.rawResumeText) {
          oldHistory.push({
            capturedAt: existing.updatedAt,
            rawText: existing.rawResumeText,
            source: existing.sourceUrl || "previous_ingest",
            mergedFromCandidateId: null,
          });
        }
        await prisma.candidate.update({
          where: { id: existingId },
          data: {
            rawResumeHistory: JSON.stringify(oldHistory),
            dedupedAt: new Date(),
          } as any,
        });
        // 2) 新 candidate 创建 (新版本入主库, 关联旧 candidate)
        const created = await prisma.candidate.create({
          data: {
            ...(await buildCreateData(candidate, ctx)),
            mergedFromCandidateId: existingId,
            dedupedAt: new Date(),
          } as any,
        });
        await syncSectionsSafe(created.id, candidate);
        // 2026-12-22 品聘借鉴: 旧候选人的旧简历原文存成附件
        if (existing?.rawResumeText) {
          await archiveResumeTextAsAttachment({
            candidateId: existingId,
            rawText: existing.rawResumeText,
            label: "旧简历",
            note: "重复简历并存时的旧简历 (品聘借鉴)",
          });
        }
        return NextResponse.json({
          ok: true,
          action: "ingested",
          results: [{
            candidateId: created.id,
            dedupAction: "kept-both",
            dedupMatchFields: matchFields,
            oldCandidateId: existingId,
          }],
        });
      }

      // v0.7.18 策略 4 (维护者拍板 12:21): keep-history-only — 旧 candidate 不动, 把新简历作为附件存到旧 candidate 的 rawResumeHistory
      if (dedupStrategy === "keep-history-only") {
        const existing2 = await prisma.candidate.findUnique({ where: { id: existingId } });
        if (!existing2) {
          return NextResponse.json({ error: "candidate_not_found", message: `existing candidate ${existingId} not found` }, { status: 404 });
        }
        const hist: any[] = (existing2 as any).rawResumeHistory ? JSON.parse((existing2 as any).rawResumeHistory) : [];
        hist.push({
          capturedAt: new Date().toISOString(),
          rawText: buildCandidateRawText(candidate),
          source: candidate.source || candidate.rawUrl || "manual_attachment",
          mergedFromCandidateId: null,
          note: "存为附件 (v0.7.18 keep-history-only)",
        });
        await prisma.candidate.update({
          where: { id: existingId },
          data: {
            rawResumeHistory: JSON.stringify(hist),
            dedupedAt: new Date(),
          } as any,
        });
        // 2026-12-22 品聘借鉴: 新来的简历存成附件挂在原候选人下
        await archiveResumeTextAsAttachment({
          candidateId: existingId,
          rawText: buildCandidateRawText(candidate),
          label: "新简历",
          note: "重复导入存为附件 (品聘借鉴)",
        });
        return NextResponse.json({
          ok: true,
          action: "ingested",
          results: [{
            candidateId: existingId,
            dedupAction: "kept-history-only",
            dedupMatchFields: matchFields,
            attachmentCount: hist.length,
          }],
        });
      }
    }

    // === 默认: 创建新候选人 (mode=create) ===
    const created = await createCandidate(candidate, ctx);
    return NextResponse.json({ ok: true, action: "created", id: created.id });
  } catch (e: any) {
    console.error("[ingest] error:", e);
    return NextResponse.json(
      { error: "internal_error", message: e?.message || "未知错误" },
      { status: 500 }
    );
  }
}

/**
 * 抽出 create 数据 (create / keep-both / replace 三个策略共用)。
 *
 * 2026-11-29 第八轮: 原先这里和后文 createCandidate 各写一份, 两份都把
 * techStack / projectExperiences / managementExp / 行业经验等十几个字段硬编码成 null。
 * 现在收敛成这一份, 并且走 richFields 统一归一 —— 丢掉一个字段就是丢一批人的画像数据。
 */
function buildCreateData(candidate: IngestBody["candidate"], ctx: IngestCtx) {
  // 字段清单只从 ingest-fields.candidateFieldsFromParsed 取 (2026-11-29 第九轮)。
  // 这一段和 candidate-importer 原来各写一份, 各漏各的字段 —— 见 ingest-fields 里的说明。
  // 这里只额外补三件它不该管的事: 别名归一 (expectedPosition/years/workExperience)、
  // 默认 workspace/owner、以及来源与原文。
  const normalized = {
    ...candidate,
    currentPosition: candidate.currentPosition ?? candidate.expectedPosition,
    totalWorkYears: candidate.totalWorkYears ?? candidate.years,
    workExperiences: candidate.workExperiences ?? candidate.workExperience,
  };
  return {
    workspaceId: ctx.workspaceId,
    ownerId: ctx.ownerId,
    name: candidate.name!,
    email: candidate.email ?? null,
    phone: candidate.phone ?? null,
    ...candidateFieldsFromParsed(normalized),
    sourceUrl: candidate.rawUrl ?? null,
    rawResumeText: resumeTextFor(candidate),
  } as any;
}
