// 四维画像 · 分布体检 (2026-11-30 第二十二轮)
//
// 为什么重做: 前几次体检是第 7 / 13 / 14 轮做的, 之后代码改了很多
// (技术深度重做、主导/负责分档、时间基准注入、子表断链修复、字段别名容错) ——
// 有效性指标必须用**当前代码**重新量, 不能引用历史结论。
//
// 输入: 一批缓存的画像入参 (eval-batch 的 out/profiles/*.json, 含 input.candidate + 三段结构)。
// 好处: 不碰数据库、不调模型, 49 份跑一遍不到 1 秒, 可反复跑。
//
// 看四件事:
//   1. 分布: 均值 / 标准差 / 极值。标准差 < 6 基本等于没有区分力
//   2. 饱和度: >=90 与 <=40 的占比。都挤在一头说明口径太松或太紧
//   3. 维度间相关: >0.85 视为重复计分 (同一件事被算了两次权重)
//   4. 子指标零方差: 49 个人几乎一样的分, 这些指标目前只是装饰
//
// 用法: node scripts/audit-profile-quality.mjs <profilesDir> [--text=<textDir>] [--json]
//
// --text 很重要: eval-batch 缓存的那批 input **不含 rawResumeText** (0/49)。
// 而"抗压能力""创新潜力"这些子指标是靠原文做关键词命中的 —— 不把原文接回去,
// 量出来的是"评估缓存缺字段"的假象 (我第一次跑就得到"抗压 0/49"的错误结论)。
// 生产链路是 findFirst 全列查询, 原文是带上的, 所以体检必须补这一列才faithful。

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const jiti = require(path.join(ROOT, "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti"))(ROOT, {
  interopDefault: true,
  esmResolve: true,
  cache: false,
  alias: { "@": path.join(ROOT, "src") },
});
const { buildTalentProfile } = jiti(path.join(ROOT, "src/lib/talent-profile.ts"));

const DIR = process.argv[2] || path.join(ROOT, "data", "profiles");
const AS_JSON = process.argv.includes("--json");
const textArg = process.argv.find((a) => a.startsWith("--text="));
const TEXT_DIR = textArg ? textArg.split("=")[1] : null;
const NOW = new Date("2026-11-30T12:00:00+08:00");

// 原文按姓名接回 (文件名形如 01_王卓.txt)
const rawTextByName = new Map();
if (TEXT_DIR && fs.existsSync(TEXT_DIR)) {
  for (const f of fs.readdirSync(TEXT_DIR)) {
    if (!f.endsWith(".txt")) continue;
    const name = f.replace(/^\d+_/, "").replace(/\.txt$/, "").trim();
    rawTextByName.set(name, fs.readFileSync(path.join(TEXT_DIR, f), "utf8"));
  }
}

const files = fs.readdirSync(DIR).filter((f) => f.endsWith(".json"));
const profiles = [];
let rawAttached = 0;
for (const f of files) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8"));
    if (!j?.input?.candidate) continue;
    const name = j.input.candidate.name || "";
    if (!j.input.candidate.rawResumeText && rawTextByName.has(name)) {
      j.input.candidate.rawResumeText = rawTextByName.get(name);
      rawAttached++;
    }
    const p = buildTalentProfile({ ...j.input, now: NOW });
    profiles.push({ name: name || f, profile: p });
  } catch (e) {
    console.error(`[skip] ${f}: ${e.message}`);
  }
}
if (TEXT_DIR) console.log(`[原文接回] ${rawAttached}/${profiles.length} 份 (缓存原本 0 份带 rawResumeText)`);

const fmt = (n) => (n === null || n === undefined || Number.isNaN(n) ? "—" : n.toFixed(1));
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const sd = (a) => {
  if (a.length < 2) return null;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
};
function pearson(xs, ys) {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return null;
  const mx = xs.reduce((s, x) => s + x, 0) / n;
  const my = ys.reduce((s, y) => s + y, 0) / n;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i] - mx) * (ys[i] - my);
    dx += (xs[i] - mx) ** 2;
    dy += (ys[i] - my) ** 2;
  }
  return dx && dy ? num / Math.sqrt(dx * dy) : null;
}

const DIMS = ["foundation", "expertise", "traits", "growth"];
const LABEL = { foundation: "基础条件", expertise: "专业能力", traits: "职业特质", growth: "成长潜力" };

const report = { n: profiles.length, dims: {}, subs: {}, corr: {}, grades: {}, completeness: {}, overall: null };

// ---- 1. 维度分布 ----
for (const d of DIMS) {
  const vals = profiles.map((p) => p.profile.dimensions.find((x) => x.key === d)?.score).filter((v) => typeof v === "number");
  report.dims[d] = {
    label: LABEL[d],
    n: vals.length,
    mean: mean(vals),
    sd: sd(vals),
    min: vals.length ? Math.min(...vals) : null,
    max: vals.length ? Math.max(...vals) : null,
    high: vals.filter((v) => v >= 90).length,
    low: vals.filter((v) => v <= 40).length,
  };
}

// ---- 2. 子指标 ----
for (const d of DIMS) {
  for (const p of profiles) {
    const dim = p.profile.dimensions.find((x) => x.key === d);
    for (const s of dim?.subs || []) {
      if (!report.subs[s.key]) report.subs[s.key] = { dim: d, label: s.label, vals: [], missing: 0, statuses: {} };
      if (typeof s.raw === "number") report.subs[s.key].vals.push(s.raw);
      else report.subs[s.key].missing++;
      report.subs[s.key].statuses[s.status] = (report.subs[s.key].statuses[s.status] || 0) + 1;
    }
  }
}

// ---- 3. 维度相关 ----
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

// ---- 4. 等级与完整度 ----
for (const p of profiles) {
  const g = p.profile.level ?? "NA";
  report.grades[g] = (report.grades[g] || 0) + 1;
  const c = Math.round((p.profile.completeness ?? 0) * 100);
  const bucket = c >= 90 ? "90-100" : c >= 70 ? "70-89" : c >= 50 ? "50-69" : "0-49";
  report.completeness[bucket] = (report.completeness[bucket] || 0) + 1;
}
const overalls = profiles.map((p) => p.profile.overall).filter((v) => typeof v === "number");
report.overall = { n: overalls.length, mean: mean(overalls), sd: sd(overalls), min: overalls.length ? Math.min(...overalls) : null, max: overalls.length ? Math.max(...overalls) : null };

if (AS_JSON) {
  console.log(JSON.stringify({ ...report, subs: Object.fromEntries(Object.entries(report.subs).map(([k, v]) => [k, { ...v, vals: v.vals.length }])) }, null, 1));
  process.exit(0);
}

console.log(`\n样本 ${report.n} 份 · 基准时间 ${NOW.toISOString().slice(0, 10)}\n`);

console.log("========== 一、维度分布 ==========");
console.log("维度        有分  均值   标准差  最低  最高  ≥90  ≤40");
for (const d of DIMS) {
  const x = report.dims[d];
  console.log(
    `${x.label.padEnd(10)} ${String(x.n).padStart(3)}  ${fmt(x.mean).padStart(5)}  ${fmt(x.sd).padStart(6)}  ${fmt(x.min).padStart(4)}  ${fmt(x.max).padStart(4)}  ${String(x.high).padStart(3)}  ${String(x.low).padStart(3)}`
  );
}
console.log(`综合分       ${String(report.overall.n).padStart(3)}  ${fmt(report.overall.mean).padStart(5)}  ${fmt(report.overall.sd).padStart(6)}  ${fmt(report.overall.min).padStart(4)}  ${fmt(report.overall.max).padStart(4)}`);

console.log("\n========== 二、维度间相关性 (>0.85 视为重复计分) ==========");
for (const [k, v] of Object.entries(report.corr).sort((a, b) => (b[1].r ?? 0) - (a[1].r ?? 0))) {
  const [a, b] = k.split("|");
  const flag = v.r !== null && v.r > 0.85 ? "  ← 重复" : "";
  console.log(`  ${LABEL[a]} × ${LABEL[b]}  r=${fmt(v.r)}  (n=${v.n})${flag}`);
}

console.log("\n========== 三、子指标判别力 (按标准差升序) ==========");
console.log("子指标          维度      有分 缺失   均值  标准差  分布");
const subs = Object.entries(report.subs)
  .map(([k, v]) => ({ key: k, ...v, sd: sd(v.vals), mean: mean(v.vals), n: v.vals.length }))
  .sort((a, b) => (a.sd ?? 999) - (b.sd ?? 999));
for (const s of subs) {
  const flag = s.n > 0 && (s.sd === null || s.sd < 2) ? "  ← 几乎不变" : "";
  console.log(`${String(s.label).padEnd(14)} ${LABEL[s.dim].padEnd(8)} ${String(s.n).padStart(3)} ${String(s.missing).padStart(4)}  ${fmt(s.mean).padStart(5)}  ${fmt(s.sd).padStart(6)}${flag}`);
}

console.log("\n========== 四、等级与完整度 ==========");
console.log("等级:", JSON.stringify(report.grades));
console.log("完整度分布:", JSON.stringify(report.completeness));
