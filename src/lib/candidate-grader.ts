// AI Hunter · M4 阶段三 子项 2: 候选人分级 (2026-08-18)
//
// 设计:
//   1. **纯函数** — 不拉 prisma / 不调 LLM, O(1) 复杂度
//   2. **失败降级** — profileMatch 为 null/undefined/NaN → D 档, 不抛
//   3. **越界截断** — 输入 < 0 或 > 100 截到 [0, 100]
//   4. **4 档分级** — A ≥ 80 / B 60-79 / C 40-59 / D < 40 或 null
//   5. **M4 阶段三子项 2 范围** — 寻源阶段只用 profileMatch 1 维
//
// 后续扩展 (M4-2/3/4 子项):
//   - 打招呼 Agent 加 offerProbability 维度
//   - 跟进 Agent 加 interviewStage 维度
//   - IM 触发 Agent 加 intent 维度
//   - 跨 Agent 综合评分 = profileMatch*0.5 + offerProb*0.3 + interviewStage*0.2
//
// 关联:
//   - sourcing-agent.ts: 4.6 步拉 candidateGrade
//   - sourcing-types.ts: CandidateGrade interface

import type { CandidateGrade } from "./sourcing-types";

/** 候选人分级阈值
 *  - A: profileMatch >= 80 (立即投入, P1 红卡)
 *  - B: profileMatch 60-79 (常规投入)
 *  - C: profileMatch 40-59 (观察池)
 *  - D: profileMatch < 40 或 null (暂存)
 */
export const CANDIDATE_GRADE_THRESHOLDS = {
  A: 80,
  B: 60,
  C: 40,
  D: 0,
} as const;

/** 候选人分级纯函数 (基于 profileMatch 1 维,寻源阶段)
 *
 *  输入边界:
 *  - null / undefined / NaN → D 档 (失败降级)
 *  - < 0 → 截到 0
 *  - > 100 → 截到 100
 *  - 小数 → 四舍五入取整
 *
 *  实战铁律 (D-101 失败降级):
 *  - 不抛, 永远返 CandidateGrade
 *  - O(1) 复杂度
 *  - 无副作用 (不读 db / 不调 LLM)
 *
 *  @param profileMatch 5 维画像匹配度 (来自 Assessment 5 维评分均值, 0-100)
 *  @returns CandidateGrade { grade, score, reason }
 */
export function calculateCandidateGrade(
  profileMatch: number | null | undefined
): CandidateGrade {
  // 失败降级: 无 5 维评分 / 非数字 → D 档
  if (
    profileMatch === null ||
    profileMatch === undefined ||
    typeof profileMatch !== "number" ||
    Number.isNaN(profileMatch)
  ) {
    return {
      grade: "D",
      score: 0,
      reason: "无 5 维画像评分, 暂存观察 (等 Assessment 数据回填后重新分级)",
    };
  }
  // 截断越界
  const score = Math.max(0, Math.min(100, Math.round(profileMatch)));
  if (score >= CANDIDATE_GRADE_THRESHOLDS.A) {
    return {
      grade: "A",
      score,
      reason: `5 维画像匹配度 ${score} >= 80, 建议立即投入打招呼 + P1 红卡优先`,
    };
  }
  if (score >= CANDIDATE_GRADE_THRESHOLDS.B) {
    return {
      grade: "B",
      score,
      reason: `5 维画像匹配度 ${score} 60-79, 常规投入打招呼`,
    };
  }
  if (score >= CANDIDATE_GRADE_THRESHOLDS.C) {
    return {
      grade: "C",
      score,
      reason: `5 维画像匹配度 ${score} 40-59, 进观察池, 后续再评估`,
    };
  }
  return {
    grade: "D",
    score,
    reason: `5 维画像匹配度 ${score} < 40, 暂存不主动联系`,
  };
}
