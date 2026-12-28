// AI Hunter · 候选人自动入库核心库 (v0.8.42 / M3 阶段一 / P1-6)
//
// 数据流 (2 个 importer 复用):
//   1) IMAP importer (email-importer.ts) 拉简历邮箱附件 → 调 parseResume 拿 30 字段 → 调本文件 importCandidate
//   2) 飞书 webhook (feishu/webhook/route.ts) 收 file/image 消息 → 下载 → 调 parseResume → 调本文件 importCandidate
//
// 设计 (维护者 2026-08-03 拍板, M3 阶段一):
//   1. **dedup 强一致** — 按 email + phone 同时查重, 任一匹配就返 existing (避免重复入库)
//   2. **缺关键字段不创建** — name 必须有, 否则返 skipped="missing_name" (mail 解析失败常见)
//   3. **自动设置 owner** — 默认 ws-demo-001 的 u-1 李顾问, 后续 v0.8.43+ 多 HR 走 User.workspaceId
//   4. **失败不抛** — 返 ok: false + error, caller 写 log (跟 CalDAV sync 一致)
//   5. **写 Communication 记录** — type="auto_import", source="email"|"feishu-im", metadata 含 importId
//   6. **不跑 LLM** — 30 字段直接来自 parseResume (LLM 已经跑过了, 不重复)
//
// 复用:
//   - src/lib/resume-parser.ts: parseResume (LLM 30 字段)
//   - src/lib/resume-redactor.ts: redactResume (脱敏 PII)
//   - prisma.ts: candidate + communication

import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { prisma } from "./prisma";
import type { ResumeParseInput, ResumeParseResult } from "./resume-parser";
import { syncResumeSections, hasSectionInput } from "./resume-sections";
import { trackError } from "./error-tracker";
import { candidateFieldsFromParsed, resumeTextFor } from "./ingest-fields";

// 薪资字符串解析 ("30-50K" → 50) 已挪到 ingest-fields.numValue, 与其它数值字段同一口径。

// ============== 类型 ==============

export type ImportSource = "email" | "feishu-im" | "manual" | "platform";

export interface ImportCandidateInput {
  /** 30 字段 from parseResume */
  parsed: Partial<ResumeParseResult>;
  /** 来源: email / feishu-im / manual / platform */
  source: ImportSource;
  /** workspaceId (默认 ws-demo-001) */
  workspaceId?: string;
  /** owner userId (默认 u-1) */
  ownerId?: string;
  /** 来源 ID (邮件 Message-ID / 飞书 message_id) */
  sourceRef?: string;
  /** 原始文本 (脱敏后 + 完整原文 都保留) */
  rawText?: string;
}

export interface ImportCandidateResult {
  ok: boolean;
  /** 新创建的 candidate id (新创建时) */
  candidateId?: string;
  /** 查重命中的现有 candidate id (重复时) */
  duplicateId?: string;
  /** 跳过的 reason (如 missing_name / empty_parsed) */
  skipped?: string;
  /** 错误信息 */
  error?: string;
  /** 查重匹配字段 (email / phone) */
  dedupField?: string;
  /** 候选人名字 (创建/查重时返, log 用) */
  candidateName?: string;
}

const DEFAULT_WORKSPACE_ID = await resolveDefaultWorkspaceId();
const DEFAULT_OWNER_ID = "u-1";

// ============== 主入口 ==============

/**
 * 导入候选人 (dedup + create)
 *
 * @returns ImportCandidateResult
 *  - ok: true + candidateId: 新创建
 *  - ok: true + duplicateId: 命中现有 (跳过创建, 返 existing)
 *  - ok: false + skipped: 跳过 (如缺 name)
 *  - ok: false + error: 错误
 */
export async function importCandidate(
  input: ImportCandidateInput
): Promise<ImportCandidateResult> {
  const startedAt = Date.now();
  const workspaceId = input.workspaceId || DEFAULT_WORKSPACE_ID;
  const ownerId = input.ownerId || DEFAULT_OWNER_ID;
  const source = input.source;

  try {
    // 1) 校验必填字段
    const name = (input.parsed.name || "").trim();
    if (!name) {
      return { ok: false, skipped: "missing_name", error: "name 字段为空" };
    }
    const email = (input.parsed.email || "").trim().toLowerCase() || null;
    const phone = (input.parsed.phone || "").trim() || null;

    if (!email && !phone) {
      return { ok: false, skipped: "no_contact", candidateName: name, error: "email 和 phone 都为空, 无法查重" };
    }

    // 2) 查重: 按 email + phone 同时查 (任一命中就 dedup)
    let existing: { id: string; name: string; email: string | null; phone: string | null } | null = null;
    let dedupField: string | undefined;
    if (email) {
      existing = await prisma.candidate.findFirst({
        where: { workspaceId, email, status: { not: "deleted" } },
        select: { id: true, name: true, email: true, phone: true },
      });
      if (existing) dedupField = "email";
    }
    if (!existing && phone) {
      // phone 字段可能存 "13900000004" 或 "+86 13900000004" 等, 简化用 exact match
      //   (后续 v0.8.43+ 加 normalize: 去空格/去国家码)
      existing = await prisma.candidate.findFirst({
        where: { workspaceId, phone, status: { not: "deleted" } },
        select: { id: true, name: true, email: true, phone: true },
      });
      if (existing) dedupField = "phone";
    }
    if (existing) {
      return {
        ok: true,
        duplicateId: existing.id,
        dedupField,
        candidateName: existing.name,
      };
    }

    // 3) 创建 Candidate
    //    - 必填字段 (Candidate schema 要求): skills / languages / certifications /
    //      industryExp / companyTierHistory / businessFocus / softSkillsSignals /
    //      potentialSignals / redFlagSignals (8 个 String 必填)
    //
    // 2026-11-29 第九轮: 这一段的字段清单原来是手写的 20 个, 漏了
    //   projectExperiences / education / managementExp / careerTimeline / careerGaps
    // 五个 —— 而"邮件附件自动入库""飞书 IM 自动入库""平台采集入库"三条路都走这里。
    //
    // 也就是说: 第八轮修好 `/api/extension/ingest` 只是修好了**拖拽导入**这条路,
    // 自动入库这条路的项目经历与管理经验仍在整批丢弃。生产库里"项目实操""团队管理"
    // 两个子指标长期缺数据, 根因就在这里。
    //
    // 现在字段清单唯一来源是 ingest-fields.candidateFieldsFromParsed —— 与
    // `/api/extension/ingest` 共用同一份, 两条入库链路不会再各漏各的。
    // 这里手写的只剩"入库前做过归一/查重"的 name/email/phone 和来源类字段。
    const parsedAny = input.parsed as Record<string, any>;

    const candidate = await prisma.candidate.create({
      data: {
        // v0.8.44 M4-1 修: workspace 关联 (FK 约束, 必须显式 connect), 不能用 workspaceId 直接写
        workspace: { connect: { id: workspaceId } },
        // name/email/phone 在上面已做 trim + 小写归一, 必须用归一后的值 (查重算的就是这几个)
        name,
        email: email || undefined,
        phone: phone || undefined,
        ...candidateFieldsFromParsed(parsedAny),
        // 原始文本 + 来源
        //
        // rawResumeText 不能只看 input.rawText: 飞书 webhook 那条路就没传 rawText,
        // 而解析器产出的 parsed.rawResumeText 一直是有值的 —— 结果飞书入库的候选人
        // 在库里没有简历原文。人才画像的"可溯源项目"要拿原文核对项目名, 原文一空
        // 这项校验就恒失败, 连带"技术深度"也退回按自述技能折算。
        rawResumeText: resumeTextFor({ rawText: input.rawText, rawResumeText: input.parsed.rawResumeText }),
        // sourceUrl 编码来源: "email://msg-id" / "feishu://msg-id"
        sourceUrl: input.sourceRef ? `${source}://${input.sourceRef}` : input.parsed.sourceUrl || undefined,
        status: "active",
        // owner 关联 — 走 prisma relation 字段, 不能用 ownerId 直接写 (FK 约束)
        owner: { connect: { id: ownerId } },
      } as any,
    });

    // 4) 写 Communication 记录 (审计 + 来源追溯)
    try {
      await prisma.communication.create({
        data: {
          // v0.8.44 M4-1 修: Communication 没 workspaceId/userId/metadata 字段
          candidate: { connect: { id: candidate.id } },
          type: "auto_import",
          subject: `[P1-6 自动入库] ${name} (${source})`,
          content: `${email ? ` (${email})` : ""}${phone ? ` / ${phone}` : ""} | sourceRef: ${input.sourceRef || "n/a"}`,
          direction: "internal",
        },
      });
    } catch (e: any) {
      // Communication 写失败不阻塞主流程
      console.warn(`[candidate-importer] Communication 记录失败:`, e?.message);
    }

    // 5) 把解析出的三段结构落进三张子表 (2026-11-28 补上的断链)
    //
    // 此前只有手工编辑弹窗会写子表, 自动导入从不写 —— 而四维画像恰恰是从子表读数据的,
    // 于是每个自动入库的候选人在教育/工作/项目三个维度上都是空的 (生产库实测三张子表 0 行)。
    // 写失败不阻塞入库: 候选人主数据已经建好了, 子表后面还能通过重新解析补。
    //
    // 2026-11-30 第二十一轮: 不再"只告警不抛"就完事 —— 那种写法让断链能静默存在很久。
    // 现在三种结果都留痕 (写 ErrorLog, 推飞书的阈值由 error-tracker 统一控制):
    //   成功有行   → info 日志
    //   成功 0 行 但输入有内容 → error, 这是"映射把每一行都丢了", 典型是字段名不认识
    //   抛异常     → error
    const sectionsInput = {
      workExperiences: input.parsed.workExperiences,
      projectExperiences: input.parsed.projectExperiences,
      education: input.parsed.education,
      source: `import:${source}`,
    };
    try {
      const counts = await syncResumeSections(prisma, candidate.id, sectionsInput);
      const total = counts.works + counts.projects + counts.educations;
      if (total > 0) {
        console.log(
          `[candidate-importer] 子表已同步: 工作 ${counts.works} / 项目 ${counts.projects} / 教育 ${counts.educations} (${candidate.name})`
        );
      } else if (hasSectionInput(sectionsInput)) {
        // 有解析结果却一行没落库 —— 候选人主表 JSON 里明明有内容, 画像却读不到。
        // 这正是第二十轮那批数据的形态 (JSON 用 title/start/end, 映射只认 position/start_date/end_date)。
        await trackError(
          new Error(
            `子表映射后 0 行 (输入有内容): ${candidate.name} (${candidate.id}) source=${source}`
          ),
          { source: "server", level: "error", url: "candidate-importer:sections" }
        );
      }
    } catch (e: any) {
      await trackError(
        new Error(`子表同步抛异常 (候选人已入库 ${candidate.id}): ${e?.message || e}`),
        { source: "server", level: "error", url: "candidate-importer:sections" }
      );
    }

    return {
      ok: true,
      candidateId: candidate.id,
      candidateName: candidate.name,
    };
  } catch (e: any) {
    return { ok: false, error: e?.message || "import_failed" };
  }
}

/**
 * 批量导入 (从 email / 飞书 IM 拉 N 个简历, 串行处理)
 * 简化: 不并发 (避免 prisma + sqlite 锁)
 */
export async function importCandidatesBatch(
  inputs: ImportCandidateInput[]
): Promise<{
  ok: boolean;
  total: number;
  created: number;
  duplicates: number;
  skipped: number;
  failed: number;
  results: ImportCandidateResult[];
}> {
  let created = 0;
  let duplicates = 0;
  let skipped = 0;
  let failed = 0;
  const results: ImportCandidateResult[] = [];
  for (const input of inputs) {
    const r = await importCandidate(input);
    results.push(r);
    if (r.ok) {
      if (r.candidateId) created++;
      else if (r.duplicateId) duplicates++;
      else if (r.skipped) skipped++;
    } else {
      if (r.skipped) skipped++;
      else failed++;
    }
  }
  return {
    ok: failed === 0,
    total: inputs.length,
    created,
    duplicates,
    skipped,
    failed,
    results,
  };
}
