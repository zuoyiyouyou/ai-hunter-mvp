// AI Hunter · 薪资 vs JD 文本冲突检测 (2026-12-22, 品聘借鉴)
//
// 用途: 项目结构化薪资 (万/月) 与 JD 原文里写的薪资区间 (如 "10-25K") 明显不一致时,
//   在项目详情页给顾问一个核对提示。纯函数, 无副作用。

/** 数字展示: 去掉多余小数位 (10.0 → 10, 3.50 → 3.5) */
function fmtNum(n: number): string {
  return String(Math.round(n * 100) / 100);
}

/**
 * 检测 JD 文本里的薪资区间与项目薪资区间是否完全无重叠。
 * @param jdText JD 原文
 * @param salaryMinWan 项目薪资下限 (万/月)
 * @param salaryMaxWan 项目薪资上限 (万/月)
 * @returns 冲突提示文本; 无 JD 区间 / 无项目薪资 / 有重叠时返回 null
 */
export function detectSalaryConflict(
  jdText: string | null | undefined,
  salaryMinWan: number | null | undefined,
  salaryMaxWan: number | null | undefined
): string | null {
  if (!jdText) return null;
  const m = String(jdText).match(
    /(\d+(?:\.\d+)?)\s*[-~—–至]\s*(\d+(?:\.\d+)?)\s*[kK]/
  );
  if (!m) return null;
  const jdA = Number(m[1]);
  const jdB = Number(m[2]);
  if (!Number.isFinite(jdA) || !Number.isFinite(jdB)) return null;
  const jdMin = Math.min(jdA, jdB);
  const jdMax = Math.max(jdA, jdB);

  if (salaryMinWan == null || salaryMaxWan == null) return null;
  const sA = Number(salaryMinWan);
  const sB = Number(salaryMaxWan);
  if (!Number.isFinite(sA) || !Number.isFinite(sB)) return null;

  // 1 万 = 10K; 输入 min/max 反了也先归一
  const pMinWan = Math.min(sA, sB);
  const pMaxWan = Math.max(sA, sB);
  const pMinK = pMinWan * 10;
  const pMaxK = pMaxWan * 10;

  // 区间有重叠 (含端点相接) → 不提示
  if (jdMin <= pMaxK && pMinK <= jdMax) return null;

  return `JD 文本写薪 ${fmtNum(jdA)}-${fmtNum(jdB)}K，而项目薪资为 ${fmtNum(pMinWan)}-${fmtNum(pMaxWan)} 万/月，两者不一致，请核对`;
}
