#!/usr/bin/env node
// 画像质量基线 · 存盘与回归校验 (2026-11-30 第二十四轮)
//
// 为什么需要: 第二十二 / 二十三轮改的是"指标量的到底是什么", 这类改动没有报错、
// 没有崩溃, 只是**分布悄悄变了** —— 单靠单元测试锁不住,
// 因为断言写的是"强弱信号要能分开", 管不了"整体标准差有没有塌"。
//
// 做法: 把 49 份真实简历跑一遍的分布存成基线, 以后每次改动都跟基线比。
//
// 用法:
//   node scripts/profile-baseline.mjs --save     # 存/更新基线
//   node scripts/profile-baseline.mjs            # 打印当前 vs 基线
//   node scripts/profile-baseline.mjs --check    # 只校验, 失败退出码 1 (可进 CI / pre-deploy)
//
// 判定口径见 lib/profile-metrics.mjs 的 compareSnapshots (带容差, 抓塌方不抓小数点)

import fs from "node:fs";
import path from "node:path";
import { computeMetrics, toSnapshot, compareSnapshots, DIMS, DIM_LABEL } from "./lib/profile-metrics.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const DEFAULT_PROFILES = path.join(ROOT, "data", "profiles");
const DEFAULT_TEXT = path.join(ROOT, "data", "text");
const BASELINE = path.join(ROOT, "scripts/baselines/profile-quality-baseline.json");

const arg = (k, d) => {
  const hit = process.argv.find((a) => a.startsWith(`--${k}=`));
  return hit ? hit.split("=")[1] : d;
};
const PROFILES = arg("profiles", DEFAULT_PROFILES);
const TEXT = arg("text", DEFAULT_TEXT);
const SAVE = process.argv.includes("--save");
const CHECK = process.argv.includes("--check");

const report = computeMetrics(PROFILES, { textDir: TEXT, root: ROOT });
const snap = toSnapshot(report);
const fmt = (v) => (v === null || v === undefined ? "—" : Number(v).toFixed(2));
const row = (label, before, after, verdict) =>
  console.log(`  ${String(label).padEnd(30)} ${String(before).padStart(9)} → ${String(after).padStart(9)}   ${verdict}`);

if (SAVE) {
  fs.mkdirSync(path.dirname(BASELINE), { recursive: true });
  fs.writeFileSync(
    BASELINE,
    JSON.stringify(
      { savedAt: new Date().toISOString(), source: { profilesDir: PROFILES, textDir: TEXT, sampleSize: snap.n }, metrics: snap },
      null,
      2
    )
  );
  console.log(`基线已保存: ${path.relative(ROOT, BASELINE)} (样本 ${snap.n} 份)`);
  if (report.rawAttached < snap.n) {
    console.log(`  注意: 只有 ${report.rawAttached}/${snap.n} 份接回了原文 —— 抗压/创新/项目可溯源会偏低`);
  }
  process.exit(0);
}

if (!fs.existsSync(BASELINE)) {
  console.error(`没有基线文件 (${path.relative(ROOT, BASELINE)})。先跑一次 --save。`);
  process.exit(2);
}

const base = JSON.parse(fs.readFileSync(BASELINE, "utf8"));
const B = base.metrics;
console.log(`\n基线: ${base.savedAt.slice(0, 10)} · 样本 ${B.n}    当前: 样本 ${snap.n} (原文接回 ${report.rawAttached} 份)\n`);

const { failures, warns } = compareSnapshots(B, snap);

console.log("========== 明细 ==========");
row("能算出综合分的人数", B.overall.n, snap.overall.n, snap.overall.n < B.overall.n ? "✗" : "✓");
row("综合分均值", fmt(B.overall.mean), fmt(snap.overall.mean), "—");
row("综合分标准差", fmt(B.overall.sd), fmt(snap.overall.sd), "—");
for (const d of DIMS) {
  row(`${DIM_LABEL[d]} 标准差`, fmt(B.dims[d]?.sd), fmt(snap.dims[d]?.sd), "—");
}
row(`最大子指标相关 (${snap.maxSubCorr.pair || "—"})`, fmt(Math.abs(B.maxSubCorr.r ?? 0)), fmt(Math.abs(snap.maxSubCorr.r ?? 0)), "—");
row("等级分布", JSON.stringify(B.levels), JSON.stringify(snap.levels), "—");

// 只打印有变化的子指标
const changed = [];
for (const [k, v] of Object.entries(snap.subs)) {
  const before = B.subs?.[k];
  if (!before) {
    changed.push(`  ${k.padEnd(22)} 新增 → ${v.n} 人有分`);
  } else if (before.n !== v.n) {
    changed.push(`  ${k.padEnd(22)} 有分 ${before.n} → ${v.n}`);
  }
}
if (changed.length) {
  console.log("\n========== 子指标变化 ==========");
  console.log(changed.join("\n"));
}

console.log("");
if (warns.length) console.log(`注意 (不算失败):\n  - ${warns.join("\n  - ")}`);
if (failures.length) {
  console.log(`\n✗ 回归校验失败 ${failures.length} 项:`);
  for (const f of failures) console.log(`  - ${f}`);
  console.log(`\n如果这些变化是这一轮**有意**做的, 确认后执行: node scripts/profile-baseline.mjs --save`);
  process.exit(1);
}
console.log(CHECK ? "✓ 回归校验通过" : "✓ 与基线一致 (未发现塌方)");
