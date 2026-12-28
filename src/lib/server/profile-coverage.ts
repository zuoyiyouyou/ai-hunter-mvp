// 画像输入健康度 (2026-11-30 第十八轮)
//
// 起因: 第十六轮量出一个刺眼的事实 —— 生产库 38 个候选人**全部**判 NA 级。
// 但"全部 NA"这个结论本身没法指导动作: 是解析不了? 还是根本没录?
//
// 这轮在 admin 首页加一块「画像输入健康度」: 只看**输入齐不齐**(有原文/有工作经历/有项目/有学历),
// 不跑画像、不算分。原因是成本: 全库跑 buildTalentProfile 要读 4 张表 + 画像计算,
// 首页每次打开都跑一遍不现实; 而这 4 个覆盖率用 4 条 count 就能拿到, 且直接指向"该补什么"。
//
// 这里刻意区分"有没有数据"与"分数高不高":
//   覆盖率 0% → 补了就有画像; 覆盖率 90% 但都 NA → 那是解析/口径问题, 不是录入问题。
// 两种情况的处理动作完全不同, 混在一起看就会一直修错地方。

export interface CoverageInput {
  /** 在职候选人数 (分母) */
  total: number;
  /** 有简历原文 */
  withRawText: number;
  /** 有工作经历子表 */
  withWork: number;
  /** 有项目经历子表 */
  withProject: number;
  /** 有学历子表 */
  withEdu: number;
}

export interface CoverageRow {
  key: "rawText" | "work" | "project" | "edu";
  label: string;
  covered: number;
  ratio: number;
}

export interface CoverageResult {
  total: number;
  rows: CoverageRow[];
  /** 一句人话结论 */
  verdict: string;
  /** 最该补的那一栏; 全部达标时为 null */
  weakSpot: string | null;
}

/** 低于这个比例视为"该栏基本没录" */
export const COVERAGE_LOW = 0.5;
/** 高于这个比例视为"输入齐全" */
export const COVERAGE_GOOD = 0.8;

const LABELS: Record<CoverageRow["key"], string> = {
  rawText: "简历原文",
  work: "工作经历",
  project: "项目经历",
  edu: "学历信息",
};

/** 纯函数: 便于测试, 不碰数据库 */
export function summarizeCoverage(input: CoverageInput): CoverageResult {
  const total = Math.max(0, input.total);
  const mk = (key: CoverageRow["key"], n: number): CoverageRow => ({
    key,
    label: LABELS[key],
    covered: Math.max(0, Math.min(n, total)),
    ratio: total === 0 ? 0 : Math.max(0, Math.min(1, n / total)),
  });
  const rows = [
    mk("rawText", input.withRawText),
    mk("work", input.withWork),
    mk("project", input.withProject),
    mk("edu", input.withEdu),
  ];

  if (total === 0) {
    return { total: 0, rows, verdict: "暂无候选人, 无需评估", weakSpot: null };
  }

  // 最该补的: 比例最低的那一栏 (并列时按 rows 顺序, 原文优先 —— 有原文才能重新解析)
  const weakest = [...rows].sort((a, b) => a.ratio - b.ratio)[0];
  const lowOnes = rows.filter((r) => r.ratio < COVERAGE_LOW);
  const allGood = rows.every((r) => r.ratio >= COVERAGE_GOOD);

  let verdict: string;
  if (allGood) {
    verdict = `${total} 人输入基本齐全, 画像判 NA 的话应从解析与口径查, 不是补录问题`;
  } else if (lowOnes.length >= 3) {
    verdict = `${total} 人里有 ${lowOnes.length} 栏覆盖率不足一半 —— 画像缺的是输入, 调公式没用`;
  } else if (lowOnes.length > 0) {
    verdict = `${total} 人的「${weakest.label}」覆盖仅 ${Math.round(weakest.ratio * 100)}%, 是当前最短板`;
  } else {
    verdict = `${total} 人输入基本可用, 个别人缺「${weakest.label}」, 影响有限`;
  }

  return {
    total,
    rows,
    verdict,
    weakSpot: allGood ? null : weakest.label,
  };
}

/** 从库里取覆盖率 (4 条 count, 不跑画像) */
export async function getProfileCoverage(workspaceIds: string[]): Promise<CoverageResult> {
  const { prisma } = await import("@/lib/prisma");
  const base = {
    workspaceId: { in: workspaceIds },
    NOT: { status: "deleted" },
  };
  try {
    const [total, withRawText, withWork, withProject, withEdu] = await Promise.all([
      prisma.candidate.count({ where: base }),
      prisma.candidate.count({
        where: { ...base, AND: [{ rawResumeText: { not: null } }, { rawResumeText: { not: "" } }] },
      }),
      prisma.candidate.count({ where: { ...base, workExperiencesV2: { some: {} } } }),
      prisma.candidate.count({ where: { ...base, projectExperiencesV2: { some: {} } } }),
      prisma.candidate.count({ where: { ...base, educations: { some: {} } } }),
    ]);
    return summarizeCoverage({ total, withRawText, withWork, withProject, withEdu });
  } catch {
    // 首页统计不该因为一条 count 失败就整页报错
    return summarizeCoverage({ total: 0, withRawText: 0, withWork: 0, withProject: 0, withEdu: 0 });
  }
}
