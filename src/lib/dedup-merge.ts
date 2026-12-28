// AI Hunter · D1 #3 工具: 候选人合并
// 规格: ai-hunter-deliverables/7-ai-tools-spec/v1.0-spec.md (工具 #3)
//
// 设计要点
// - 保留原 ID (merge 后的记录用 targetId, 不创建新 ID)
// - 不删除原 ProjectCandidate / Communication / Assessment 关联
// - 字段合并策略: target 已有的不覆盖(非空优先), 新数据补全 target 的空字段
// - 履历段: 去重合并 (按 company + title + start 三元组)
// - 记录 merge 历史 (谁合并/合并了哪些字段) → 写入 AuditLog

import { prisma } from "./prisma.ts";
import type { DedupWorkExperience } from "./dedup.ts";

export interface MergeInput {
  /** 已存在的 candidate ID (合并目标, 保留) */
  targetId: string;
  /** 新数据 (从简历解析/浏览器扩展) */
  incoming: {
    name?: string;
    email?: string;
    phone?: string;
    gender?: string;
    age?: number;
    location?: string;
    currentCompany?: string;
    currentPosition?: string;
    currentLevel?: string;
    expectedSalary?: number;
    totalWorkYears?: number;
    workExperiences?: DedupWorkExperience[];
    skills?: string[];
    languages?: string[];
    certifications?: string[];
    rawResumeText?: string;
    sourceUrl?: string;
  };
  /** 合并操作人 (顾问 userId, 用于 AuditLog) */
  mergedById: string;
  /** 合并原因 (如 "extension 查重命中: name+phone") */
  reason?: string;
}

export interface MergeFieldChange {
  field: string;
  before: any;
  after: any;
  action: "kept" | "filled" | "replaced" | "merged";
}

export interface MergeResult {
  /** 合并后的 candidate (target 已是这个状态) */
  candidate: any;
  /** 字段级变更记录 */
  changes: MergeFieldChange[];
  /** 工作履历合并详情 */
  workHistoryChanges: {
    added: DedupWorkExperience[];
    kept: DedupWorkExperience[];
    skipped: DedupWorkExperience[];
  };
}

// ============== 工具函数 ==============

function pickFill<T>(target: T | null | undefined, incoming: T | undefined): { value: T | null | undefined; changed: boolean; action: "kept" | "filled" } {
  if (incoming === undefined || incoming === null || incoming === "") {
    return { value: target, changed: false, action: "kept" };
  }
  if (target === null || target === undefined || target === "") {
    return { value: incoming, changed: true, action: "filled" };
  }
  // 都非空 → 保留 target 原值, 不覆盖 (保守)
  return { value: target, changed: false, action: "kept" };
}

function parseJsonArr(raw: string | null | undefined): any[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    if (Array.isArray(arr)) return arr;
  } catch {}
  return [];
}

function serializeJsonArr(arr: any[]): string {
  return JSON.stringify(arr);
}

/** 三元组: company + title + start 视为同一段履历 */
function workExpKey(e: DedupWorkExperience): string {
  return `${(e.company || "").trim()}|${(e.title || "").trim()}|${(e.start || "").trim()}`;
}

function mergeWorkExperiences(
  target: DedupWorkExperience[],
  incoming: DedupWorkExperience[]
): { merged: DedupWorkExperience[]; added: DedupWorkExperience[]; kept: DedupWorkExperience[]; skipped: DedupWorkExperience[] } {
  const targetKeys = new Set(target.map(workExpKey));
  const merged = [...target];
  const added: DedupWorkExperience[] = [];
  const kept: DedupWorkExperience[] = [...target];
  const skipped: DedupWorkExperience[] = [];

  for (const e of incoming) {
    const k = workExpKey(e);
    if (targetKeys.has(k)) {
      skipped.push(e); // 已存在
    } else {
      merged.push(e);
      added.push(e);
      targetKeys.add(k);
    }
  }
  return { merged, added, kept, skipped };
}

function mergeStringArrays(target: string[], incoming: string[]): string[] {
  const set = new Set([...target, ...incoming].map((s) => s.trim()).filter(Boolean));
  return Array.from(set);
}

// ============== 核心: merge ==============

export async function mergeCandidate(input: MergeInput): Promise<MergeResult> {
  const { targetId, incoming, mergedById, reason } = input;

  const target = await prisma.candidate.findUnique({ where: { id: targetId } });
  if (!target) {
    throw new Error(`[dedup-merge] target candidate ${targetId} 不存在`);
  }

  // ===== 字段级合并 (非空优先) =====
  const changes: MergeFieldChange[] = [];

  const scalarFields: Array<{ key: keyof typeof incoming; dbKey: keyof typeof target; type: "string" | "number" }> = [
    { key: "email", dbKey: "email", type: "string" },
    { key: "phone", dbKey: "phone", type: "string" },
    { key: "gender", dbKey: "gender", type: "string" },
    { key: "age", dbKey: "age", type: "number" },
    { key: "location", dbKey: "location", type: "string" },
    { key: "currentCompany", dbKey: "currentCompany", type: "string" },
    { key: "currentPosition", dbKey: "currentPosition", type: "string" },
    { key: "currentLevel", dbKey: "currentLevel", type: "string" },
    { key: "expectedSalary", dbKey: "expectedSalary", type: "number" },
    { key: "totalWorkYears", dbKey: "totalWorkYears", type: "number" },
  ];

  const updateData: Record<string, any> = {};

  for (const f of scalarFields) {
    const r = pickFill(target[f.dbKey] as any, incoming[f.key] as any);
    if (r.changed) {
      updateData[f.dbKey as string] = r.value;
      changes.push({ field: f.dbKey as string, before: target[f.dbKey], after: r.value, action: "filled" });
    } else {
      changes.push({ field: f.dbKey as string, before: target[f.dbKey], after: target[f.dbKey], action: "kept" });
    }
  }

  // ===== 履历段合并 =====
  const targetWork = parseJsonArr(target.workExperiences) as DedupWorkExperience[];
  const incomingWork = incoming.workExperiences || [];
  const workMerge = mergeWorkExperiences(targetWork, incomingWork);
  if (workMerge.added.length > 0) {
    updateData.workExperiences = serializeJsonArr(workMerge.merged);
  }
  const workHistoryChanges = {
    added: workMerge.added,
    kept: workMerge.kept,
    skipped: workMerge.skipped,
  };

  // ===== 数组字段合并 (skills / languages / certifications) =====
  const arrayFields: Array<{ key: "skills" | "languages" | "certifications" }> = [
    { key: "skills" },
    { key: "languages" },
    { key: "certifications" },
  ];
  for (const f of arrayFields) {
    const targetArr = parseJsonArr(target[f.key]);
    const incomingArr = incoming[f.key] || [];
    if (incomingArr.length === 0) {
      changes.push({ field: f.key, before: targetArr, after: targetArr, action: "kept" });
      continue;
    }
    const merged = mergeStringArrays(targetArr, incomingArr);
    if (merged.length !== targetArr.length) {
      updateData[f.key] = serializeJsonArr(merged);
      changes.push({ field: f.key, before: targetArr, after: merged, action: "merged" });
    } else {
      changes.push({ field: f.key, before: targetArr, after: targetArr, action: "kept" });
    }
  }

  // ===== 原始字段: 追加而不覆盖 (历史保留) =====
  if (incoming.rawResumeText) {
    const before = target.rawResumeText || "";
    const after = before ? `${before}\n\n--- merge ${new Date().toISOString()} ---\n${incoming.rawResumeText}` : incoming.rawResumeText;
    updateData.rawResumeText = after;
    changes.push({ field: "rawResumeText", before: before.length, after: after.length, action: "merged" });
  }
  if (incoming.sourceUrl) {
    const before = target.sourceUrl;
    updateData.sourceUrl = incoming.sourceUrl; // source url 用最新的
    changes.push({ field: "sourceUrl", before, after: incoming.sourceUrl, action: "replaced" });
  }

  // ===== 事务: 更新 candidate + 写 AuditLog =====
  const updated = await prisma.$transaction(async (tx) => {
    // 更新 candidate (没有字段需要变就跳过)
    let result = target;
    if (Object.keys(updateData).length > 0) {
      result = await tx.candidate.update({
        where: { id: targetId },
        data: updateData,
      });
    }

    // 写 AuditLog
    await tx.auditLog.create({
      data: {
        workspaceId: target.workspaceId,
        userId: mergedById,
        action: "candidate_merge",
        resource: "candidate",
        resourceId: targetId,
        metadata: JSON.stringify({
          reason: reason || "dedup_auto_merge",
          incomingKeys: Object.keys(incoming).filter((k) => (incoming as any)[k] !== undefined),
          changedFields: changes.filter((c) => c.action !== "kept").map((c) => c.field),
          workHistoryAdded: workHistoryChanges.added.length,
          workHistorySkipped: workHistoryChanges.skipped.length,
          at: new Date().toISOString(),
        }),
      },
    });

    return result;
  });

  return {
    candidate: updated,
    changes,
    workHistoryChanges,
  };
}
