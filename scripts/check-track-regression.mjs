// 新赛道(工业软件与图形算法)误判检查 (2026-11-29)
//
// 思路: 批次 2 的画像产物里存了"当时的 primaryTrackLabel"。
// 用新词表重算一遍, 逐人对比。没有变化的说明新词表没打扰到他;
// 变化成"工业软件与图形算法"的必须人工看一眼是不是真干这行的 —— 这是误判排查的重点。
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const jiti = require(path.join(ROOT, "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti"))(ROOT, {
  interopDefault: true, esmResolve: true, cache: false, alias: { "@": path.join(ROOT, "src") },
});
const { buildTalentProfile } = jiti(path.join(ROOT, "src/lib/talent-profile.ts"));

const dir = process.argv[2];
if (!dir) {
  console.error("用法: node scripts/check-track-regression.mjs <profilesDir>");
  process.exit(1);
}
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort();

const changed = [];
const gained = [];
let n = 0;
for (const f of files) {
  let d;
  try { d = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")); } catch { continue; }
  if (!d?.input || !d?.profile) continue;
  n++;
  const oldLabel = d.profile.primaryTrackLabel || "(未判定)";
  const p = buildTalentProfile({
    candidate: d.input.candidate,
    educations: d.input.educations || [],
    workExperiences: d.input.workExperiences || [],
    projectExperiences: d.input.projectExperiences || [],
    assessment: null,
  });
  const newLabel = p.primaryTrackLabel || "(未判定)";
  if (oldLabel !== newLabel) {
    const row = {
      name: d.input.candidate?.name || f,
      pos: d.input.candidate?.currentPosition || "-",
      oldLabel, newLabel,
      skills: String(d.input.candidate?.skills || "").slice(0, 110),
    };
    changed.push(row);
    if (newLabel === "工业软件与图形算法" && oldLabel === "(未判定)") gained.push(row);
  }
}

const pct = (x) => `${Math.round((x / n) * 100)}%`;
console.log(`样本 ${n} 份, 赛道判定变化 ${changed.length} 人 (${pct(changed.length)})\n`);
console.log(`其中「原本未判定 → 现在判为工业软件与图形算法」${gained.length} 人 —— 这是新赛道捞回来的, 需逐个人工确认:`);
for (const g of gained) {
  console.log(`  ${String(g.name).padEnd(8)} ${String(g.pos).slice(0, 18).padEnd(20)} 技能: ${g.skills}`);
}
const others = changed.filter((c) => !gained.includes(c));
if (others.length) {
  console.log(`\n其它变化 ${others.length} 人 (顺带修的, 也要看有没有帮倒忙):`);
  for (const c of others) {
    console.log(`  ${String(c.name).padEnd(8)} ${c.oldLabel} → ${c.newLabel}   ${String(c.pos).slice(0, 16)}`);
  }
}
