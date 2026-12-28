// AI Hunter · T2.3A Dashboard 工具函数
// 供 src/app/api/dashboard/route.ts 与 tests/dashboard.test.mjs 共用
// 不依赖 prisma (纯函数, 测试可离线跑)

/**
 * 首页「快捷入口」(2026-12-23 维护者):
 *   - 主体 = 侧栏主菜单里最常用的猎头流程项, 直接复用 nav-config 的侧栏落点 (单一真值源
 *     navForRoles + 按角色解析 hrefByRole, 如 推荐 → 顾问 /fcg-recommend, admin /recommendations)。
 *   - 「批量导入简历 / 录入简历」两卡 (来自原首页「简历录入」区, 与候选人页同一入口, 但带着
 *     ?import=batch|single 直达展开态) 插在 原「候选人」卡 的位置 (AI 寻源 之后、推荐 之前);
 *     「候选人」卡本身已删 (维护者: 「这两列在候选人前面；删掉候选人」)。
 *   - 两卡只在角色能看到「候选人」菜单时出现 (按 nav-config 的 候选人 href 拼 ?import=
 *     ⇒ 跟随 候选人 的角色归属, 且落点单一真值源)。
 */
export type HomeQuickEntry =
  | { label: string; from: "nav" }
  | { label: string; from: "resume"; importMode: "batch" | "single" };

export const HOME_QUICK_ENTRIES: readonly HomeQuickEntry[] = [
  { label: "我的客户", from: "nav" },
  { label: "我的项目", from: "nav" },
  { label: "公共人才库", from: "nav" },
  { label: "AI 寻源", from: "nav" },
  { label: "批量导入简历", from: "resume", importMode: "batch" },
  { label: "录入简历", from: "resume", importMode: "single" },
  { label: "推荐", from: "nav" },
  { label: "面试记录", from: "nav" },
  { label: "Offer 管理", from: "nav" },
  { label: "入职跟进", from: "nav" },
];

/** 首页快捷入口顺序 (展示用 label 列表) */
export const HOME_QUICK_LABELS: readonly string[] = HOME_QUICK_ENTRIES.map((e) => e.label);

/** 其中来自侧栏主菜单的 label (测试用来校验 单一真值源) */
export const HOME_QUICK_NAV_LABELS: readonly string[] = HOME_QUICK_ENTRIES.filter(
  (e) => e.from === "nav",
).map((e) => e.label);

/** 从 navForRoles() 结果里按 HOME_QUICK_ENTRIES 顺序生成快捷入口 (该角色没有的项自动跳过) */
export function pickQuickLinks(
  sections: ReadonlyArray<{ section: string; items: ReadonlyArray<{ label: string; href: string }> }>,
): Array<{ label: string; href: string }> {
  const byLabel = new Map(sections.flatMap((sec) => sec.items).map((it) => [it.label, it.href] as const));
  // 简历录入两卡以 候选人 菜单项为基址 (角色没有 候选人 就不出现, 也不写死路径)
  const candidatesBase = byLabel.get("候选人");
  const out: Array<{ label: string; href: string }> = [];
  const seen = new Set<string>();
  for (const entry of HOME_QUICK_ENTRIES) {
    const href =
      entry.from === "nav"
        ? byLabel.get(entry.label)
        : candidatesBase
          ? `${candidatesBase}?import=${entry.importMode}`
          : undefined;
    if (!href || seen.has(href)) continue;
    seen.add(href);
    out.push({ label: entry.label, href });
  }
  return out;
}

/** 稳定 hash 评分: 同一 name 永远同 score (避免 mock 抖动) */
export function stableScore(seed: string): number {
  let h = 0;
  for (let i = 0; i < seed.length; i++) {
    h = (h * 31 + seed.charCodeAt(i)) | 0;
  }
  return 50 + (Math.abs(h) % 41); // 50 - 90
}

/** 欢迎语: 按小时 */
export function getGreeting(h: number): string {
  if (h < 6) return "夜深了";
  if (h < 11) return "早上好";
  if (h < 14) return "中午好";
  if (h < 18) return "下午好";
  return "晚上好";
}

/** 高分阈值 */
export const HIGH_SCORE_THRESHOLD = 60;

export interface MockCandidate {
  id: string;
  name: string;
  position: string;
  company: string;
  /** 没有真实评分记录时为 null (界面显示"未评分") */
  score: number | null;
}

export interface MockActivity {
  time: string;
  text: string;
  tag?: string;
}

export interface MockDashboard {
  todayStats: { candidateCount: number; newToday: number; highScoreCount: number };
  recentCandidates: MockCandidate[];
  recentActivities: MockActivity[];
}

/** API fallback: prisma 失败时返的 mock 数据 */
export function mockDashboard(): MockDashboard {
  // 2026-12-11: 原来这里兜底返回 3 个**写死的假候选人** (示例姓名, 分数是姓名哈希),
  //   prisma 一失败, 工作台就会冒出这 3 个不存在的人 ⇒ 现在返回空, 让界面显示空态。
  const candidates: MockCandidate[] = [];
  return {
    todayStats: {
      candidateCount: candidates.length,
      newToday: candidates.length,
      highScoreCount: candidates.filter((c) => c.score != null && c.score >= HIGH_SCORE_THRESHOLD).length,
    },
    recentCandidates: candidates,
    recentActivities: [
      { time: "14:30", text: "D1 #4 recommend 跑出 5 个候选人", tag: "AI" },
      { time: "13:15", text: "D1 #2 简历解析成功", tag: "AI" },
      { time: "09:00", text: "D1 #6 Offer 决策完成", tag: "AI" },
    ],
  };
}

/** API 鉴权 admin id (与 route.ts 对齐) */
export const DASHBOARD_ADMIN_USER_ID = "u-9";

/** 行动标签中文映射 */
export const ACTION_LABELS: Record<string, string> = {
  login: "登录系统",
  candidate_create: "录入候选人",
  candidate_update: "更新候选人",
  candidate_delete: "删除候选人",
  project_create: "创建项目",
  project_update: "更新项目",
  ai_score: "AI 评分",
  ai_recommend: "AI 推荐",
  ai_jd_parse: "JD 解析",
  ai_resume_parse: "简历解析",
  ai_offer_decision: "Offer 决策",
  ai_dedup: "智能查重",
  ai_interview: "智能面试",
  feishu_push: "飞书推送",
};
