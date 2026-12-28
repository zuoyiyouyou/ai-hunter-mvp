// AI Hunter · 项目列表「状态分类」口径 (2026-12-28, 品聘借鉴)
//
// 品聘式项目分类: 全部 / 我关注的 / 进展中 / 已Offer待上岗 / 上岗保证期中 / 成功 / 暂停 / 失败
//
// 真实取值与派生口径 (以 prisma/schema.prisma 的 Project / ProjectCandidate / Offer 为准):
//   - 暂停       : Project.status === "paused"
//   - 成功       : Project.status === "completed" (已完成)
//   - 失败       : Project.status 属于 closed / archived / failed (关闭 / 归档 / 失败)
//   - 上岗保证期中: Project.status 为进行中, 且存在已入职 (ProjectCandidate.stage 为 hired / onJob)
//                 的人选, 其 probationEndDate (保证期截止) 尚未过期 (> now)
//   - 已Offer待上岗: Project.status 为进行中, 且存在 Offer.status 为 accepted / invoiced
//                 的人选: 该人选的 ProjectCandidate.stage 未到 hired / onJob / left,
//                 且 Offer.startDate 为空或尚未到期 (> now; 已过期算逾期未入职, 不归此列)
//   - 进展中      : Project.status 为进行中, 且不满足上面两条派生条件
//   - 优先级      : 暂停/成功/失败 > 上岗保证期中 > 已Offer待上岗 > 进展中
//   - 我关注的    : Project.favorite === true (独立快捷筛选, 与状态分类可并存)
//
// 本文件无任何依赖, 服务端页面 / 客户端组件 / 测试 (jiti) 共用同一份口径。

export const PROJECT_STATUS_CATEGORY_KEYS = [
  "all",
  "favorite",
  "active",
  "offer_pending",
  "guarantee",
  "success",
  "paused",
  "failed",
] as const;

export type ProjectStatusCategoryKey = (typeof PROJECT_STATUS_CATEGORY_KEYS)[number];

export const PROJECT_STATUS_CATEGORY_LABEL: Record<ProjectStatusCategoryKey, string> = {
  all: "全部",
  favorite: "我关注的",
  active: "进展中",
  offer_pending: "已Offer待上岗",
  guarantee: "上岗保证期中",
  success: "成功",
  paused: "暂停",
  failed: "失败",
};

/** 分类判定用的最小项目数据 (Project + 其 ProjectCandidate / Offer 投影) */
export interface ProjectCategoryInput {
  status?: string | null;
  favorite?: boolean | null;
  candidates?: Array<{
    candidateId?: string | null;
    stage?: string | null;
    probationEndDate?: Date | string | null;
  }>;
  offers?: Array<{
    candidateId?: string | null;
    status?: string | null;
    startDate?: Date | string | null;
  }>;
}

const FAILED_PROJECT_STATUS = ["closed", "archived", "failed"];
const HIRED_STAGES = ["hired", "onJob"];

function toTime(v: Date | string | null | undefined): number | null {
  if (v === null || v === undefined || v === "") return null;
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? t : null;
}

/** 判定项目的状态分类 (互斥, 必返回一个分类; "全部" / "我关注的" 由 matchesProjectCategory 处理) */
export function classifyProjectStatus(
  input: ProjectCategoryInput,
  now: Date = new Date(),
): Exclude<ProjectStatusCategoryKey, "all" | "favorite"> {
  const status = String(input.status || "active").trim() || "active";

  if (status === "paused") return "paused";
  if (status === "completed") return "success";
  if (FAILED_PROJECT_STATUS.includes(status)) return "failed";

  const nowMs = now.getTime();
  const candidates = input.candidates || [];

  // 上岗保证期中: 有已入职 (hired/onJob) 且保证期未过的人选
  const inGuarantee = candidates.some((pc) => {
    const st = String(pc.stage || "").trim();
    if (!HIRED_STAGES.includes(st)) return false;
    const end = toTime(pc.probationEndDate);
    return end !== null && end > nowMs;
  });
  if (inGuarantee) return "guarantee";

  // 已Offer待上岗: Offer 已接受/已开票, 对应人选未入职/未离职, 且预计入职日未到 (或为空)
  const stageByCandidate = new Map<string, string>();
  for (const pc of candidates) {
    if (pc.candidateId) stageByCandidate.set(String(pc.candidateId), String(pc.stage || "").trim());
  }
  const hasPendingOffer = (input.offers || []).some((o) => {
    const os = String(o.status || "").trim();
    if (os !== "accepted" && os !== "invoiced") return false;
    const start = toTime(o.startDate);
    if (start !== null && start <= nowMs) return false;
    const cid = o.candidateId ? String(o.candidateId) : "";
    const pcStage = cid ? stageByCandidate.get(cid) : undefined;
    if (pcStage && (HIRED_STAGES.includes(pcStage) || pcStage === "left")) return false;
    return true;
  });
  if (hasPendingOffer) return "offer_pending";

  return "active";
}

/** 项目是否命中某个分类 tab (all / favorite / 各状态分类) */
export function matchesProjectCategory(
  input: ProjectCategoryInput,
  category: ProjectStatusCategoryKey,
  now: Date = new Date(),
): boolean {
  if (category === "all") return true;
  if (category === "favorite") return !!input.favorite;
  return classifyProjectStatus(input, now) === category;
}
