// AI Hunter · 候选人列表纯逻辑工具 (品聘借鉴 第 1 项 · 2026-12-28)
//
// 纯函数 (无 IO / 无 prisma / 无 React), 供:
//   - 服务端 favorites-server.ts / page.tsx 派生字段
//   - 客户端 CandidatesFilter.tsx / Favorites*.tsx 过滤与权限判定
//   - tests/candidates-favorites.test.mjs 直接 import 断言
//
// ============== 口径说明 (与界面文案/测试一一对应) ==============
//
// 1) 收藏夹 (CandidateFavoriteFolder)
//    - 可见: 自己的全部; 别人的 shareScope = all 或 team (同 workspace 由查询层保证);
//      shareScope = private 只有 owner 自己能看到。
//    - 管理 (改名 / 共享范围 / 移动 / 删除): 仅 owner (canManageFolder)。
//    - 夹内条目 (加入 / 移出): owner, 或该夹已共享 (team / all) 的协作者 (canEditFolderItems)。
//      即「非 owner 不能改别人私有文件夹」。
//
// 2) 快捷分类 (QUICK_CATEGORIES)
//    - 我关注的      : Candidate.favorite = true (列表星标)
//    - 我的最近浏览  : CandidateView 按 viewedAt 倒序 (打开详情页自动 upsert)
//    - 我入库的      : Candidate.ownerId = 当前用户
//    - 我正在推荐    : 存在我发起 (Recommendation.sentById = 我) 且进行中
//                      (status ∈ sent/read/interview, 排除 rejected) 的推荐
//    - 我正在客面    : 存在我作为面试官 (Interview.interviewerIds 含我) 或 KPI 归属
//                      (Interview.kpiUserId = 我) 且 status ∈ scheduled/completed 的面试
//    - 最近两个月看机会: (Candidate.status = 'passive' 或 标签含看机会类关键词)
//                      且 候选人在近 60 天内更新过 (Candidate.updatedAt)
//    - 所有人才      : 当前可见的全部候选人
//
// 3) 状态三语义 (品聘口径)
//    - 当前 (current): Candidate.status === 所选状态
//    - 所有 (all)    : 当前状态 或 历史上出现过该状态
//    - 自己操作 (mine): 由当前用户操作过该状态
//    数据限制与降级: Candidate 没有 status 变更历史表 (只有当前 status + updatedAt)。
//    「历史」用已加载的关联记录推断:
//      ProjectCandidate.stage + stageEvents.toStage → active/interviewing/offered/placed
//      Interview (scheduled/completed)             → interviewing
//      Recommendation.status = 'interview'          → interviewing
//      Offer (任意状态)                             → offered
//      ProjectCandidate.onboardDate 非空 / stage=hired/onJob → placed
//    「自己操作」用关联记录的操作人字段推断:
//      stageEvents.byUserId = 我 / Offer.createdById 或 ownerConsultantId = 我 /
//      Interview.interviewerIds 或 kpiUserId = 我
//    active / passive / archived 没有任何「操作人」字段 (无 status 变更日志),
//      降级口径: ownerId === 当前用户 (「归我维护」) 时把候选人当前状态计入「自己操作」。
//    archived 也没有历史推断来源, 「所有」语义下退化为与「当前」一致。

export type ShareScope = "private" | "team" | "all";
export const SHARE_SCOPES: ShareScope[] = ["private", "team", "all"];

export const SHARE_SCOPE_LABEL: Record<ShareScope, string> = {
  private: "仅自己",
  team: "团队",
  all: "所有人",
};

/** 把任意输入归一成合法 shareScope (非法/空 → private) */
export function normalizeShareScope(v: unknown): ShareScope {
  const s = String(v ?? "").trim();
  if (s === "team" || s === "all" || s === "private") return s;
  return "private";
}

export function isShareScope(v: unknown): v is ShareScope {
  return SHARE_SCOPES.includes(String(v ?? "") as ShareScope);
}

export function shareScopeLabel(v: unknown): string {
  return SHARE_SCOPE_LABEL[normalizeShareScope(v)];
}

// ============== 收藏夹权限 / 树 ==============

export interface FavoriteFolderLike {
  id: string;
  name: string;
  ownerId: string;
  parentId: string | null;
  shareScope: string;
  itemCount?: number;
  candidateIds?: string[];
  ownerName?: string;
  isOwner?: boolean;
}

/** 可见性: 自己的全部可见; 别人的仅共享 (team/all) 可见 */
export function canViewFolder(folder: Pick<FavoriteFolderLike, "ownerId" | "shareScope">, viewerId: string): boolean {
  if (!viewerId) return false;
  if (folder.ownerId === viewerId) return true;
  const scope = normalizeShareScope(folder.shareScope);
  return scope === "all" || scope === "team";
}

/** 管理权 (改名/共享范围/移动/删除): 仅 owner */
export function canManageFolder(folder: Pick<FavoriteFolderLike, "ownerId">, viewerId: string): boolean {
  return Boolean(viewerId) && folder.ownerId === viewerId;
}

/** 夹内条目编辑权 (加入/移出): owner 或 已共享收藏夹的协作者 */
export function canEditFolderItems(
  folder: Pick<FavoriteFolderLike, "ownerId" | "shareScope">,
  viewerId: string,
): boolean {
  if (canManageFolder(folder, viewerId)) return true;
  return canViewFolder(folder, viewerId) && normalizeShareScope(folder.shareScope) !== "private";
}

export interface FolderTreeItem extends FavoriteFolderLike {
  depth: number;
}

/**
 * 把扁平收藏夹列表按 parentId 组装成「父在前、子紧随」的扁平渲染序列 (带 depth)。
 * 容错: parentId 指向不存在/不可见的夹 → 当一级夹; 成环的夹兜底放末尾, 不会死循环。
 */
export function buildFolderTree<T extends FavoriteFolderLike>(folders: T[]): Array<T & { depth: number }> {
  const list = Array.isArray(folders) ? folders : [];
  const byId = new Map<string, T>();
  for (const f of list) byId.set(f.id, f);

  const childrenByParent = new Map<string | null, T[]>();
  for (const f of list) {
    const parentId = f.parentId && f.parentId !== f.id && byId.has(f.parentId) ? f.parentId : null;
    const arr = childrenByParent.get(parentId) ?? [];
    arr.push(f);
    childrenByParent.set(parentId, arr);
  }

  const out: Array<T & { depth: number }> = [];
  const visited = new Set<string>();
  const walk = (parentId: string | null, depth: number) => {
    for (const f of childrenByParent.get(parentId) ?? []) {
      if (visited.has(f.id)) continue;
      visited.add(f.id);
      out.push(Object.assign({}, f, { depth }) as T & { depth: number });
      walk(f.id, depth + 1);
    }
  };
  walk(null, 0);

  // 兜底: 环里的节点不会从根走到, 补到末尾
  for (const f of list) {
    if (visited.has(f.id)) continue;
    visited.add(f.id);
    out.push(Object.assign({}, f, { depth: 0 }) as T & { depth: number });
  }
  return out;
}

/** 返回 folderId 自身 + 全部子孙收藏夹的 id (抗成环) */
export function collectFolderDescendantIds(folders: FavoriteFolderLike[], folderId: string): string[] {
  const childrenByParent = new Map<string, string[]>();
  for (const f of folders || []) {
    if (!f.parentId) continue;
    const arr = childrenByParent.get(f.parentId) ?? [];
    arr.push(f.id);
    childrenByParent.set(f.parentId, arr);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  const stack = [folderId];
  while (stack.length > 0) {
    const id = stack.pop() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    for (const c of childrenByParent.get(id) ?? []) stack.push(c);
  }
  return out;
}

/**
 * 点击某个收藏夹时用来过滤的候选人 id 集合 = 该夹 + 子孙夹内全部候选人 (去重)。
 * 口径说明: 一级夹往往只是分组, 点父夹希望看到子夹里的人。
 */
export function collectFolderCandidateIds(folders: FavoriteFolderLike[], folderId: string): string[] {
  const ids = collectFolderDescendantIds(folders, folderId);
  const idSet = new Set(ids);
  const out = new Set<string>();
  for (const f of folders || []) {
    if (!idSet.has(f.id)) continue;
    for (const cid of f.candidateIds ?? []) out.add(String(cid));
  }
  return Array.from(out);
}

/** 移动校验: 不能移到自己或自己的子孙下 (会成环); null = 移到一级 */
export function canMoveFolderTo(folders: FavoriteFolderLike[], folderId: string, newParentId: string | null): boolean {
  if (newParentId === null || newParentId === undefined) return true;
  if (newParentId === folderId) return false;
  const descendants = collectFolderDescendantIds(folders, folderId);
  return !descendants.includes(newParentId);
}

// ============== 快捷分类 ==============

export type QuickCategoryKey =
  | "followed"
  | "recent"
  | "my"
  | "recommending"
  | "interviewing"
  | "open60d"
  | "all";

export interface QuickCategoryDef {
  key: QuickCategoryKey;
  label: string;
  hint: string;
}

/** 快捷分类入口 (品聘式左侧分类) —— 顺序与界面一致 (所有人才收尾) */
export const QUICK_CATEGORIES: QuickCategoryDef[] = [
  { key: "followed", label: "我关注的", hint: "已星标 (收藏) 的候选人" },
  { key: "recent", label: "我的最近浏览", hint: "按最近一次打开候选人详情页的时间倒序" },
  { key: "my", label: "我入库的", hint: "拥有者 (owner) 是当前用户的候选人" },
  { key: "recommending", label: "我正在推荐", hint: "我发起且进行中的推荐 (已拒绝的不算)" },
  { key: "interviewing", label: "我正在客面", hint: "我担任面试官或面试 KPI 归属的面试 (已安排/已完成)" },
  { key: "open60d", label: "最近两个月看机会", hint: "看机会 (被动求职) 且近 60 天内更新过" },
  { key: "all", label: "所有人才", hint: "当前可见的全部候选人" },
];

export interface QuickCategoryCandidate {
  favorite?: boolean;
  viewedAt?: string | null;
  ownerId?: string | null;
  recommendByMe?: boolean;
  interviewByMe?: boolean;
  open60d?: boolean;
  status?: string | null;
  tags?: string[] | null;
}

/** 单个候选人对某快捷分类的命中判定 (只依赖服务端派生好的布尔/时间字段) */
export function matchesQuickCategory(
  c: QuickCategoryCandidate,
  key: QuickCategoryKey | string,
  currentUserId?: string,
): boolean {
  switch (key) {
    case "all":
      return true;
    case "followed":
      return Boolean(c.favorite);
    case "recent":
      return Boolean(c.viewedAt);
    case "my":
      return Boolean(currentUserId) && c.ownerId === currentUserId;
    case "recommending":
      return Boolean(c.recommendByMe);
    case "interviewing":
      return Boolean(c.interviewByMe);
    case "open60d":
      return Boolean(c.open60d);
    default:
      return true;
  }
}

/** 看机会类标签关键词 (小写比较, 做包含匹配) */
export const OPEN_TO_WORK_TAGS = [
  "看机会",
  "看新机会",
  "考虑机会",
  "找工作",
  "求职",
  "open to work",
  "opentowork",
  "open-to-work",
];

export const OPEN_TO_WORK_WINDOW_DAYS = 60;

/** 是否有看机会信号: status = passive 或 标签含看机会类关键词 */
export function hasOpenToWorkSignal(status: string | null | undefined, tags: string[] | null | undefined): boolean {
  if (String(status || "") === "passive") return true;
  const list = Array.isArray(tags) ? tags : [];
  return list.some((raw) => {
    const t = String(raw || "").trim().toLowerCase();
    if (!t) return false;
    return OPEN_TO_WORK_TAGS.some((k) => t.includes(k));
  });
}

/** 「最近两个月看机会」: 看机会信号 且 候选人在 windowDays 天内更新过 */
export function isOpenToWorkWithinWindow(
  status: string | null | undefined,
  tags: string[] | null | undefined,
  updatedAt: string | Date | null | undefined,
  now: Date = new Date(),
  windowDays: number = OPEN_TO_WORK_WINDOW_DAYS,
): boolean {
  if (!hasOpenToWorkSignal(status, tags)) return false;
  if (!updatedAt) return false;
  const t = updatedAt instanceof Date ? updatedAt.getTime() : new Date(updatedAt).getTime();
  if (!Number.isFinite(t)) return false;
  return now.getTime() - t <= windowDays * 24 * 60 * 60 * 1000;
}

// ============== 状态三语义 ==============

export type StatusSemanticMode = "current" | "all" | "mine";

export const STATUS_SEMANTIC_MODES: Array<{ key: StatusSemanticMode; label: string; hint: string }> = [
  { key: "current", label: "当前", hint: "候选人当前状态 = 所选状态" },
  { key: "all", label: "所有", hint: "当前或历史上出现过该状态 (由项目流程/面试/Offer/推荐记录推断)" },
  { key: "mine", label: "自己操作", hint: "由当前用户操作过该状态 (无操作人字段的状态用归属人降级)" },
];

export const VALID_CANDIDATE_STATUSES = ["active", "passive", "interviewing", "offered", "placed", "archived"] as const;

/** ProjectCandidate.stage (含 stageEvents.toStage) → 候选人状态 的推断映射 */
export const STAGE_TO_CANDIDATE_STATUS: Record<string, string> = {
  sourced: "active",
  recommended: "active",
  screened: "active",
  contacted: "active",
  interview: "interviewing",
  interviewing: "interviewing",
  negotiating: "offered",
  offered: "offered",
  hired: "placed",
  onJob: "placed",
  placed: "placed",
  left: "placed",
};

/** 判定某个 stage 是否代表「已入职」 */
export function isOnboardStage(stage: string | null | undefined): boolean {
  const s = String(stage || "");
  return s === "hired" || s === "onJob" || s === "placed";
}

/** 服务端压平后的候选人状态信号 (全部来自已加载的关联记录) */
export interface CandidateStatusSignals {
  status: string;
  ownerId: string;
  viewerId: string;
  /** ProjectCandidate 当前 stage + stageEvents.toStage 的全部 stage (去重) */
  stages: string[];
  /** 我 (viewer) 在 stageEvents 里操作过的 toStage */
  myStages: string[];
  /** 任意已安排/已完成的面试 (Interview.status ∈ scheduled/completed) */
  anyInterview: boolean;
  /** 我是面试官 (interviewerIds 含我) 或 kpiUserId = 我的已安排/已完成面试 */
  myInterview: boolean;
  /** 任意 Offer 记录 */
  hasOffer: boolean;
  /** 我创建或负责 (createdById / ownerConsultantId = 我) 的 Offer */
  myOffer: boolean;
  /** 存在 status = 'interview' 的 Recommendation */
  hasInterviewRecommendation: boolean;
  /** 我发起且进行中的 Recommendation (sentById = 我, status ∈ sent/read/interview) */
  myOngoingRecommendation: boolean;
  /** 已入职 (onboardDate 非空 或 stage ∈ hired/onJob/placed) */
  onboarded: boolean;
}

export interface CandidateStatusMeta {
  statusHistory: string[];
  statusByMe: string[];
}

/**
 * 派生「所有」需要的历史状态集合 与「自己操作」的状态集合。
 * 口径与数据限制见文件头注释。
 */
export function deriveStatusMeta(sig: CandidateStatusSignals): CandidateStatusMeta {
  const history = new Set<string>();
  const byMe = new Set<string>();

  // 当前状态本身总在历史集合里
  if (sig.status) history.add(sig.status);

  // --- 关联流程阶段 / 面试 / 推荐 / Offer / 入职 → 历史状态 ---
  for (const stage of sig.stages || []) {
    const mapped = STAGE_TO_CANDIDATE_STATUS[stage];
    if (mapped) history.add(mapped);
    if (isOnboardStage(stage)) history.add("placed");
  }
  if (sig.anyInterview) history.add("interviewing");
  if (sig.hasInterviewRecommendation) history.add("interviewing");
  if (sig.hasOffer) history.add("offered");
  if (sig.onboarded) history.add("placed");

  // --- 我操作过的记录 → 自己操作状态 ---
  for (const stage of sig.myStages || []) {
    const mapped = STAGE_TO_CANDIDATE_STATUS[stage];
    if (mapped) byMe.add(mapped);
    if (isOnboardStage(stage)) byMe.add("placed");
  }
  if (sig.myInterview) byMe.add("interviewing");
  if (sig.myOffer) byMe.add("offered");

  // --- 降级: active/passive/archived 无操作人字段, 用「归我维护」+ 当前状态代替 ---
  if (sig.ownerId && sig.viewerId && sig.ownerId === sig.viewerId && sig.status) {
    byMe.add(sig.status);
  }

  return { statusHistory: Array.from(history), statusByMe: Array.from(byMe) };
}

/** 状态三语义匹配: 当前 / 所有 / 自己操作 (status 为空 = 不筛) */
export function matchesStatusSemantics(
  c: { status?: string | null; statusHistory?: string[] | null; statusByMe?: string[] | null },
  status: string,
  mode: StatusSemanticMode = "current",
): boolean {
  if (!status) return true;
  const cur = String(c.status || "");
  if (mode === "all") {
    return cur === status || (c.statusHistory || []).includes(status);
  }
  if (mode === "mine") {
    return (c.statusByMe || []).includes(status);
  }
  return cur === status;
}

// ============== 数据解析小工具 ==============

/** 解析 Candidate.tags (JSON 数组字符串 / 逗号串 / null) → string[] */
export function parseCandidateTags(raw: unknown): string[] {
  if (raw === null || raw === undefined) return [];
  if (Array.isArray(raw)) return raw.map((t) => String(t).trim()).filter(Boolean);
  const s = String(raw).trim();
  if (!s) return [];
  try {
    const parsed = JSON.parse(s);
    if (Array.isArray(parsed)) return parsed.map((t) => String(t).trim()).filter(Boolean);
    if (typeof parsed === "string") return [parsed.trim()].filter(Boolean);
  } catch {
    // 旧数据可能不是 JSON, 当逗号串
  }
  return s.split(/[,，、]/).map((s) => s.trim()).filter(Boolean);
}

/** 解析 Interview.interviewerIds (JSON 数组字符串 / 逗号串 / null) → string[] */
export function parseIdList(raw: unknown): string[] {
  if (raw === null || raw === undefined) return [];
  if (Array.isArray(raw)) return raw.map((t) => String(t).trim()).filter(Boolean);
  const s = String(raw).trim();
  if (!s) return [];
  try {
    const parsed = JSON.parse(s);
    if (Array.isArray(parsed)) return parsed.map((t) => String(t).trim()).filter(Boolean);
  } catch {
    // 不是 JSON 就当逗号串
  }
  return s.split(/[,，、]/).map((s) => s.trim()).filter(Boolean);
}

/** 推荐「进行中」状态: 已发送 / 客户已读 / 约面 (rejected 已拒绝不算) */
export const ONGOING_RECOMMENDATION_STATUSES = ["sent", "read", "interview"];

export function isOngoingRecommendationStatus(status: unknown): boolean {
  return ONGOING_RECOMMENDATION_STATUSES.includes(String(status || ""));
}

/** 计入「我在客面」的面试状态: 已安排 / 已完成 */
export const ACTIVE_INTERVIEW_STATUSES = ["scheduled", "completed"];

export function isActiveInterviewStatus(status: unknown): boolean {
  return ACTIVE_INTERVIEW_STATUSES.includes(String(status || ""));
}
