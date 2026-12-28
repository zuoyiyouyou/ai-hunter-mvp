// 字段格式普查 (2026-11-29 第十二轮)
//
// 起因: 第十一轮发现 `careerGaps` 一列同时存在 JSON 数组和自由文本两种写法, 而读取方
// 按"一定是 JSON"去解析, 于是要么报假警、要么静默变空。
//
// 这不是单个字段的问题, 是**一批字段**的问题: 凡是 Candidate 上"本该存 JSON"的列,
// 都可能因为写入方不同 (LLM 解析 / 手工录入 / 浏览器扩展 / 早期 seed) 而形态不一。
//
// 这个脚本把每个字段的形态统计出来, 并标注读取方当前的假设, 输出:
//   - 每种形态各有多少行 (JSON 数组 / JSON 对象 / 自由文本 / 空)
//   - 该字段被哪些读取方按什么假设解 (人工维护在 FIELDS 表里)
//   - 哪些"形态超出假设"的行 → 会被读错
//
// 用法: node scripts/audit-field-formats.mjs [db路径]
//   默认 prisma/dev.db

import path from "node:path";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { AUDIT_FIELDS } from "./lib/audit-fields.mjs";
import {
  parseModelStringColumns,
  unregisteredJsonColumns,
  unregisteredDeclaredColumns,
  columnsMissingInDb,
} from "./lib/candidate-columns.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const dbPath = process.argv[2] || path.join(ROOT, "prisma/dev.db");
if (!fs.existsSync(dbPath)) {
  console.error(`找不到数据库: ${dbPath}`);
  process.exit(1);
}

/**
 * 期望形态与读取方假设 (人工维护)。
 *   expect: "array" = JSON 数组; "object" = JSON 对象; "list" = 逗号串或数组都行
 *   readers: 读取位置 + 它假设的形态
 */


const db = new DatabaseSync(dbPath, { readOnly: true });

/** 判形态 */
function classify(raw) {
  if (raw === null || raw === undefined) return "null";
  const s = String(raw).trim();
  if (!s || s === "[]" || s === "{}") return "empty";
  if (s.startsWith("[")) {
    try {
      return Array.isArray(JSON.parse(s)) ? "json_array" : "other";
    } catch {
      return "text_starting_bracket";
    }
  }
  if (s.startsWith("{")) {
    try {
      const v = JSON.parse(s);
      return v && typeof v === "object" && !Array.isArray(v) ? "json_object" : "other";
    } catch {
      return "other";
    }
  }
  return "text";
}

const rows = db.prepare("SELECT * FROM Candidate WHERE status IS NULL OR status != 'deleted'").all();
console.log(`\n数据库: ${dbPath}`);
console.log(`候选人: ${rows.length} 行\n`);

const problems = [];

for (const f of AUDIT_FIELDS) {
  const buckets = {};
  const samples = {};
  for (const r of rows) {
    const k = classify(r[f.col]);
    buckets[k] = (buckets[k] || 0) + 1;
    if (!samples[k]) samples[k] = String(r[f.col] ?? "").slice(0, 70);
  }
  // 该字段"能被当前读取方正确解析"的形态
  // null / 空串是"这个字段没数据", 不算形态问题 —— 否则报告全是噪声
  const okForms =
    f.expect === "array" ? ["json_array", "empty", "null"] :
    f.expect === "object" ? ["json_object", "empty", "null"] :
    ["json_array", "json_object", "text", "empty", "null"];
  const bad = Object.entries(buckets).filter(([k, n]) => n > 0 && !okForms.includes(k));

  const summary = Object.entries(buckets)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${k}:${n}`)
    .join("  ");

  const flag = bad.length > 0 ? "✗" : "✓";
  console.log(`${flag} ${f.col.padEnd(20, " ")} 期望 ${f.expect.padEnd(6)} | ${summary}`);
  if (bad.length > 0) {
    for (const [k, n] of bad) {
      console.log(`      ↳ ${n} 行是 ${k}: ${JSON.stringify(samples[k])}`);
      problems.push({ col: f.col, form: k, n, sample: samples[k], readers: f.readers });
    }
  }
}

// ---------- schema 对账 (2026-11-30 第十五轮) ----------
// 普查表是手工维护的, schema 加了列不会自动跟着加。这里用 schema 反过来对一次账。
const schemaPath = path.join(ROOT, "prisma/schema.prisma");
if (fs.existsSync(schemaPath)) {
  const schemaText = fs.readFileSync(schemaPath, "utf8");
  const schemaCols = parseModelStringColumns(schemaText, "Candidate");
  const stale = AUDIT_FIELDS.map((f) => f.col).filter((c) => !schemaCols.some((s) => s.name === c));
  const missing = columnsMissingInDb(schemaCols, rows);
  const unregistered = unregisteredJsonColumns(schemaCols, AUDIT_FIELDS.map((f) => f.col), rows, classify);
  const declared = unregisteredDeclaredColumns(schemaCols, AUDIT_FIELDS.map((f) => f.col), rows, classify);

  console.log(`\n========== schema 对账 ==========`);
  console.log(`  schema 里 Candidate 的 String 列: ${schemaCols.length} 个, 普查表登记 ${AUDIT_FIELDS.length} 个`);
  console.log(
    stale.length ? `  ✗ 普查表里有 schema 中已不存在的列: ${stale.join(", ")}` : `  ✓ 普查表登记的列在 schema 中都存在`
  );
  if (missing.length) console.log(`  ⚠ schema 有但库表没有 (未迁移): ${missing.join(", ")}`);
  if (declared.length === 0) {
    console.log(`  ✓ 没有"注释声明为 JSON 却存了文本"的未登记列`);
  } else {
    for (const d of declared) {
      console.log(`  ✗ ${d.col}: 注释写着「${d.comment}」但 ${d.textRows} 行是自由文本 —— 按 JSON 解析的读者会读成空`);
    }
  }
  if (unregistered.length === 0) {
    console.log(`  ✓ 没有"未登记但存了 JSON"的列`);
  } else {
    for (const u of unregistered) {
      console.log(`  ✗ ${u.col}: ${u.jsonRows} 行存了 JSON 但普查表未登记 —— 需确认读取方口径`);
      console.log(`     形态: ${Object.entries(u.forms).map(([k, n]) => `${k}×${n}`).join(", ")}`);
      console.log(`     样本: ${JSON.stringify(u.sample)}`);
    }
  }
}

console.log("\n========== 形态超出读取假设的字段 ==========");
if (problems.length === 0) {
  console.log("  无");
} else {
  const merged = new Map();
  for (const p of problems) {
    const key = p.col;
    const rec = merged.get(key) || { col: p.col, total: 0, forms: [], sample: p.sample, readers: p.readers };
    rec.total += p.n;
    rec.forms.push(`${p.form}×${p.n}`);
    merged.set(key, rec);
  }
  for (const r of merged.values()) {
    console.log(`  ${r.col}: ${r.total} 行 (${r.forms.join(", ")})`);
    console.log(`     读取方: ${r.readers}`);
    console.log(`     样本: ${JSON.stringify(r.sample)}`);
  }
}
