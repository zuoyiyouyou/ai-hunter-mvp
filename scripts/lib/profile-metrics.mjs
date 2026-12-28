// 画像质量指标的公共计算 (2026-11-30 第二十四轮)
//
// 抽出来的原因: 同一套指标有两个用途 ——
//   ① scripts/audit-profile-quality.mjs  打印体检报告 (给人看)
//   ② scripts/profile-baseline.mjs       存基线 / 校验回归 (给 CI 看)
// 两处各写一份算法迟早会漂移, 那时"基线通过"就只是假象。
//
// 输入是一批缓存的画像入参 (eval-batch 的 out/profiles/*.json, 含 input.candidate + 三段结构),
// 不碰数据库、不调模型 —— 49 份跑一遍不到 1 秒, 所以可以放进任何回归流程。

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { indexTextDir, attachRawText } from "./eval-batch-raw.mjs";

export const DIMS = ["foundation", "expertise", "traits", "growth"];
export const DIM_LABEL = { foundation: "基础条件", expertise: "专业能力", traits: "职业特质", growth: "成长潜力" };

const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);

export function sd(a) {
  if (a.length < 2) return null;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
}

export function pearson(xs, ys) {
  const n = Math.min(xs.length, ys.length);
  if (n < 6) return null;
  const mx = xs.reduce((s, x) => s + x, 0) / n;
  const my = ys.reduce((s, x) => s + x, 0) / n;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i] - mx) * (ys[i] - my);
    dx += (xs[i] - mx) ** 2;
    dy += (ys[i] - my) ** 2;
  }
  return dx && dy ? num / Math.sqrt(dx * dy) : null;
}

/**
 * 读取一批画像入参并按当前代码重算画像, 返回统一指标。
 *
 * @param {string} profilesDir 含 *.json 的目录 (每份有 input.candidate / input.educations ...)
 * @param {object} opts { textDir?: string, now?: Date, jiti?: Function, root?: string }
 */
export function computeMetrics(profilesDir, opts = {}) {
  const ROOT = opts.root || path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
  const require = createRequire(path.join(ROOT, "package.json"));
  const jiti =
    opts.jiti ||
    require(path.join(ROOT, "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti"))(ROOT, {
      interopDefault: true,
      esmResolve: true,
      cache: false,
      alias: { "@": path.join(ROOT, "src") },
    });
  const { buildTalentProfile } = jiti(path.join(ROOT, "src/lib/talent-profile.ts"));
  const NOW = opts.now || new Date("2026-11-30T12:00:00+08:00");

  // 原文按姓名接回 (文件名形如 01_王卓.txt)。
  // 必需: eval-batch 缓存的 input 不含 rawResumeText (0/49), 而抗压/创新/项目可溯源都靠原文。
  // 不接回去会量出"抗压 0/49 有分"这种假象 (第二十二轮踩过)。
  // 第三十五轮: 改为「序号优先 + 姓名兜底」的共享解析 (见 lib/eval-batch-raw.mjs)。
  // 原先只按姓名匹配, 会静默漏掉文件名与解析姓名不一致的 3 份。
  const textIndex = indexTextDir(opts.textDir);

  const files = fs.readdirSync(profilesDir).filter((f) => f.endsWith(".json"));
  const profiles = [];
  let rawAttached = 0;
  for (const f of files) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(profilesDir, f), "utf8"));
      if (!j?.input?.candidate) continue;
      const name = j.input.candidate.name || "";
      const hit = attachRawText(j.input, f, textIndex);
      if (hit === "seq" || hit === "name") rawAttached++;
      profiles.push({ name: name || f, profile: buildTalentProfile({ ...j.input, now: NOW }) });
    } catch (e) {
      console.error(`[skip] ${f}: ${e.message}`);
    }
  }

  const report = {
    n: profiles.length,
    rawAttached,
    now: NOW.toISOString(),
    dims: {},
    subs: {},
    corr: {},
    levels: {},
    completeness: {},
    overall: null,
    maxSubCorr: null,
  };

  for (const d of DIMS) {
    const vals = profiles.map((p) => p.profile.dimensions.find((x) => x.key === d)?.score).filter((v) => typeof v === "number");
    report.dims[d] = {
      label: DIM_LABEL[d],
      n: vals.length,
      mean: mean(vals),
      sd: sd(vals),
      min: vals.length ? Math.min(...vals) : null,
      max: vals.length ? Math.max(...vals) : null,
      high: vals.filter((v) => v >= 90).length,
      low: vals.filter((v) => v <= 40).length,
    };
  }

  for (const p of profiles) {
    for (const d of p.profile.dimensions) {
      for (const s of d.subs || []) {
        if (!report.subs[s.key]) report.subs[s.key] = { dim: d.key, label: s.label, vals: [], missing: 0, optional: !!s.optional };
        if (typeof s.raw === "number") report.subs[s.key].vals.push(s.raw);
        else {
          report.subs[s.key].missing++;
          // 同一子指标在不同人身上可能是"必需缺失"也可能是"不适用"(optional),
          // 只要存在不适用情形就标出来, 供报告区分
          if (s.optional) report.subs[s.key].optional = true;
        }
      }
    }
  }

  const dimVals = {};
  for (const d of DIMS) {
    dimVals[d] = profiles.map((p) => {
      const v = p.profile.dimensions.find((x) => x.key === d)?.score;
      return typeof v === "number" ? v : null;
    });
  }
  for (let i = 0; i < DIMS.length; i++) {
    for (let j = i + 1; j < DIMS.length; j++) {
      const a = [], b = [];
      for (let k = 0; k < profiles.length; k++) {
        if (dimVals[DIMS[i]][k] !== null && dimVals[DIMS[j]][k] !== null) {
          a.push(dimVals[DIMS[i]][k]);
          b.push(dimVals[DIMS[j]][k]);
        }
      }
      report.corr[`${DIMS[i]}|${DIMS[j]}`] = { r: pearson(a, b), n: a.length };
    }
  }

  for (const p of profiles) {
    const g = p.profile.level ?? "NA";
    report.levels[g] = (report.levels[g] || 0) + 1;
    const c = Math.round((p.profile.completeness ?? 0) * 100);
    const bucket = c >= 90 ? "90-100" : c >= 70 ? "70-89" : c >= 50 ? "50-69" : "0-49";
    report.completeness[bucket] = (report.completeness[bucket] || 0) + 1;
  }

  const overalls = profiles.map((p) => p.profile.overall).filter((v) => typeof v === "number");
  report.overall = {
    n: overalls.length,
    mean: mean(overalls),
    sd: sd(overalls),
    min: overalls.length ? Math.min(...overalls) : null,
    max: overalls.length ? Math.max(...overalls) : null,
  };

  // 子指标两两相关 (取绝对值最大的一对): 用于发现新的重复计分
  //
  // 2026-12-01 第四十五轮: 加最小共同样本闸门。
  //   原先只要两个子指标在同一批人里同时有效就算相关 —— 第 4 批跨行业数据里
  //   skill_coverage 只有 19 人有效、mobility 只有 7 人有效, 重叠 5 人,
  //   这 5 个点算出来的 r=0.93 是纯噪声, 却把 C2 直接判成 0 分。
  //   n<10 的配对不参与判定, 但**会单独列出来**, 不隐藏 —— 样本够了就是真问题。
  const MIN_OVERLAP = 10;
  const names = Object.keys(report.subs);
  const recs = profiles.map((p) => {
    const r = {};
    for (const d of p.profile.dimensions) for (const s of d.subs || []) if (typeof s.raw === "number") r[s.key] = s.raw;
    return r;
  });
  let worst = { pair: null, r: 0 };
  const smallN = [];
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      const a = [], b = [];
      for (const rec of recs) {
        if (rec[names[i]] !== undefined && rec[names[j]] !== undefined) {
          a.push(rec[names[i]]);
          b.push(rec[names[j]]);
        }
      }
      const r = pearson(a, b);
      if (r === null) continue;
      const pair = `${names[i]}|${names[j]}`;
      if (a.length < MIN_OVERLAP) {
        smallN.push({ pair, r, n: a.length });
        continue;
      }
      if (Math.abs(r) > Math.abs(worst.r)) worst = { pair, r, n: a.length };
    }
  }
  report.maxSubCorr = worst;
  report.smallNCorr = smallN.sort((x, y) => Math.abs(y.r) - Math.abs(x.r)).slice(0, 3);

  return report;
}

/** 拍平成"可存盘、可 diff"的精简结构 (不带逐人明细) */
export function toSnapshot(report) {
  return {
    n: report.n,
    dims: Object.fromEntries(
      Object.entries(report.dims).map(([k, v]) => [k, { n: v.n, mean: round(v.mean), sd: round(v.sd), min: v.min, max: v.max }])
    ),
    overall: { n: report.overall.n, mean: round(report.overall.mean), sd: round(report.overall.sd) },
    levels: report.levels,
    subs: Object.fromEntries(
      Object.entries(report.subs).map(([k, v]) => [k, { n: v.vals.length, mean: round(mean(v.vals)), sd: round(sd(v.vals)) }])
    ),
    maxSubCorr: { pair: report.maxSubCorr.pair, r: round(report.maxSubCorr.r) },
  };
}

const round = (v) => (v === null || v === undefined ? null : Math.round(v * 100) / 100);

/**
 * 对比两份快照, 返回 { failures, warns } (2026-11-30 第二十四轮)。
 *
 * 抽成纯函数是为了能单测: 一个"防回归"的护栏如果自己没测试,
 * 它可能永远返回"通过", 而没人发现。
 */
export function compareSnapshots(base, cur, tolerance = {}) {
  const T = {
    dimSdDrop: 0.5,
    overallMeanShift: 1.5,
    subCorrRise: 0.05,
    subCoverageDrop: 2,
    levelShift: 3,
    ...tolerance,
  };
  const failures = [];
  const warns = [];
  const r2 = (v) => (v === null || v === undefined ? "—" : Number(v).toFixed(2));

  if (!base || !cur) return { failures: ["基线或当前快照缺失"], warns };

  // 1. 能算分的人不能变少
  if ((cur.overall?.n ?? 0) < (base.overall?.n ?? 0)) {
    failures.push(`能算出综合分的人数从 ${base.overall.n} 降到 ${cur.overall.n}`);
  }

  // 2. 综合分均值漂移
  if (base.overall?.mean != null && cur.overall?.mean != null) {
    const shift = cur.overall.mean - base.overall.mean;
    if (Math.abs(shift) > T.overallMeanShift) {
      failures.push(`综合分均值漂移 ${r2(shift)} (容差 ±${T.overallMeanShift})`);
    }
  }

  // 3. 维度标准差不得塌
  for (const d of DIMS) {
    const b = base.dims?.[d]?.sd;
    const c = cur.dims?.[d]?.sd;
    if (b == null || c == null) continue;
    const drop = b - c;
    if (drop > T.dimSdDrop) failures.push(`${DIM_LABEL[d]} 标准差从 ${r2(b)} 降到 ${r2(c)} (塌 ${r2(drop)})`);
    else if (drop > 0.3) warns.push(`${DIM_LABEL[d]} 标准差略降 ${r2(drop)}`);
  }

  // 4. 重复计分不得上升
  const cb = Math.abs(base.maxSubCorr?.r ?? 0);
  const cc = Math.abs(cur.maxSubCorr?.r ?? 0);
  if (cc > cb + T.subCorrRise) {
    failures.push(`子指标最大相关从 ${r2(cb)} 升到 ${r2(cc)} (${cur.maxSubCorr?.pair})`);
  }

  // 5. 子指标召回不得倒退
  for (const [k, v] of Object.entries(cur.subs || {})) {
    const before = base.subs?.[k]?.n;
    if (before === undefined) continue; // 新增子指标不算回归
    if (before - v.n > T.subCoverageDrop) {
      failures.push(`子指标 ${k} 有分人数从 ${before} 降到 ${v.n}`);
    }
  }

  // 6. 等级分布不得剧变
  const levels = new Set([...Object.keys(base.levels || {}), ...Object.keys(cur.levels || {})]);
  for (const lv of levels) {
    const diff = (cur.levels?.[lv] ?? 0) - (base.levels?.[lv] ?? 0);
    if (Math.abs(diff) > T.levelShift) failures.push(`等级 ${lv} 人数变化 ${diff > 0 ? "+" : ""}${diff}`);
  }

  return { failures, warns };
}
