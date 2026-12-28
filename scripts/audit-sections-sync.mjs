#!/usr/bin/env node
// 简历段落一致性审计 (2026-11-30 第二十一轮)
//
// 目的: 找出"主表 JSON 有内容、子表却是空的"候选人。
// 这种人的画像会显示"没有工作经历 / 没有项目" —— 而实际上简历里都写着, 只是没同步过去。
//
// 成因: 自动导入链路对子表写入失败是**只告警不抛**（候选人已入库, 不该回滚）。
//       失败时只在服务端日志留一行 console.warn, 没人会去看, 于是就这么一直错下去。
//
// 用法: node scripts/audit-sections-sync.mjs [db路径]
//   默认 prisma/dev.db。只读, 不改数据。要修请用 scripts/_archive/backfill-resume-sections.mjs

import path from "node:path";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { classifyConsistency, needsAction } from "./lib/sections-consistency.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const dbPath = process.argv[2] || path.join(ROOT, "prisma/dev.db");
if (!fs.existsSync(dbPath)) {
  console.error(`找不到数据库: ${dbPath}`);
  process.exit(1);
}

const db = new DatabaseSync(dbPath, { readOnly: true });
const rows = db
  .prepare(
    `SELECT id, name, workExperiences, projectExperiences, education, length(rawResumeText) AS rl
     FROM Candidate WHERE status IS NULL OR status != 'deleted'`
  )
  .all();

const count = (table, id) => db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE candidateId = ?`).get(id).n;

console.log(`\n数据库: ${dbPath}`);
console.log(`候选人: ${rows.length} 人\n`);

const summary = {};
const bad = [];

for (const r of rows) {
  const tables = {
    works: count("WorkExperience", r.id),
    projects: count("ProjectExperience", r.id),
    educations: count("Education", r.id),
  };
  const c = classifyConsistency(
    { rawWork: r.workExperiences, rawProject: r.projectExperiences, rawEdu: r.education },
    tables
  );
  summary[c.state] = (summary[c.state] || 0) + 1;
  if (needsAction(c.state)) {
    bad.push({
      name: r.name,
      id: r.id,
      rl: r.rl,
      state: c.state,
      fixable: c.fixable,
      unreadable: c.unreadable,
      mismatch: c.mismatch,
      pairs: c.pairs.map((p) => `${p.label} 主表${p.rawN === -1 ? "有(不可计数)" : p.rawN} / 子表${p.tblN}`).join(", "),
    });
  }
}

console.log("========== 状态分布 ==========");
for (const [k, v] of Object.entries(summary).sort((a, b) => b[1] - a[1])) {
  console.log(`  ${k.padEnd(16)} ${v}`);
}

console.log("\n========== 需要处理 ==========");
if (bad.length === 0) {
  console.log("  无 —— 主表与子表一致");
} else {
  for (const b of bad) {
    // 自由文本的可修性分段看: 教育有兜底解析器 (educationFromFreeText),
    // 工作/项目没有, 只能重新调 LLM 抽。
    const freeWorkOrProject = b.unreadable.filter((k) => k !== "edu");
    const route =
      b.state === "raw-only"
        ? freeWorkOrProject.length > 0
          ? "⚠ 工作/项目是自由文本, 需重新解析 (教育侧可兜底)"
          : b.unreadable.length > 0
            ? "✓ 教育是自由文本, 可兜底解析重建 (无需调 LLM)"
            : "✓ 可从主表重建子表 (无需调 LLM)"
        : "⚠ 条数不一致, 需人工确认哪份更新";
    console.log(`  ${b.name}  [${b.state}]  ${route}`);
    console.log(`      ${b.pairs}`);
    if (b.fixable.length) console.log(`      可重建: ${b.fixable.join(", ")}`);
  }
  console.log(`\n修复: node scripts/_archive/backfill-resume-sections.mjs           # 先看 dry-run`);
  console.log(`      node scripts/_archive/backfill-resume-sections.mjs --apply   # 实际写入`);
  console.log(`      node scripts/_archive/backfill-resume-sections.mjs --apply --only=<id>  # 只修一人`);
}
