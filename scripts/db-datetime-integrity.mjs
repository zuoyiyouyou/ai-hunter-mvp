#!/usr/bin/env node
/**
 * db-datetime-integrity.mjs — SQLite DateTime 列格式完整性检查
 *
 * 背景(真实事故): 生产库 MappingCompany 有一行的时间戳被写成
 *   "2026-11-25T11:35:14.172970"  (ISO + 6 位微秒)
 * 而 Prisma SQLite 的 DateTime 存的是 **epoch 毫秒整数**(其它所有行都是)。
 * Prisma 解析这行失败 ⇒ findMany() 整表抛 P2023 ⇒
 * /projects/[id]/mapping 直接 500(不是这一行坏了, 是整张表读不出来)。
 *
 * 本脚本扫描所有 DATETIME/TIMESTAMP 列, 找出"不是 epoch 毫秒整数"的行。
 * 用法: node scripts/db-datetime-integrity.mjs [dbPath]
 *   默认 prisma/dev.db (本地) 或传生产库路径。
 */
import fs from 'fs';
import path from 'path';
import { createRequire } from 'node:module';

const ROOT = process.cwd();
const dbPath = process.argv[2] || path.join(ROOT, 'prisma/dev.db');

if (!fs.existsSync(dbPath)) {
  console.error(`数据库不存在: ${dbPath}`);
  process.exit(1);
}

let DatabaseSync;
try {
  ({ DatabaseSync } = createRequire(import.meta.url)('node:sqlite'));
} catch (e) {
  console.error('需要 node:sqlite (Node 22+, 建议加 --experimental-sqlite)');
  process.exit(1);
}

const db = new DatabaseSync(dbPath);
const tables = db.prepare("select name from sqlite_master where type='table' order by name").all().map((t) => t.name);

const problems = [];
let checkedCols = 0;
let checkedRows = 0;

for (const t of tables) {
  let cols;
  try {
    cols = db.prepare(`PRAGMA table_info("${t}")`).all().filter((c) => /DATETIME|TIMESTAMP/i.test(c.type || ''));
  } catch (e) { continue; }
  for (const c of cols) {
    checkedCols++;
    let rows;
    try {
      rows = db.prepare(`select rowid as rid, "${c.name}" as v from "${t}" where "${c.name}" is not null`).all();
    } catch (e) { continue; }
    for (const r of rows) {
      checkedRows++;
      const v = r.v;
      if (typeof v === 'number') continue;                 // epoch 毫秒 ✔
      if (typeof v !== 'string') { problems.push({ t, c: c.name, rid: r.rid, v, why: '类型异常' }); continue; }
      // 文本时间戳: Prisma 的 SQLite 反序列化器能解析"无小数"或"正好 3 位小数"的
      // 日期串; 小数位不是 3 位(例如 6 位微秒)它会抛
      // P2023 "Inconsistent column data: Conversion failed: input contains invalid characters"
      const m = v.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?$/);
      if (!m) { problems.push({ t, c: c.name, rid: r.rid, v, why: '无法识别的日期格式' }); continue; }
      if (m[7] && m[7].length !== 3) {
        problems.push({ t, c: c.name, rid: r.rid, v, why: `小数位 ${m[7].length} 位(Prisma 只接受 3 位毫秒)` });
      }
    }
  }
}

console.log('=== SQLite DateTime 完整性检查 ===');
console.log('数据库:', dbPath);
console.log('表数:', tables.length, ' DateTime 列数:', checkedCols, ' 检查行数:', checkedRows);
console.log('');
if (!problems.length) {
  console.log('✓ 全部合规(epoch 毫秒整数, 或 SQLite 原生文本格式)');
} else {
  console.log(`⚠ 不合规行: ${problems.length}`);
  for (const p of problems) {
    console.log(`  ${p.t}.${p.c}  rowid=${p.rid}  ${p.why}`);
    console.log(`      当前值: ${p.v}`);
    console.log(`      修法: UPDATE "${p.t}" SET "${p.c}" = <epoch 毫秒整数> WHERE rowid = ${p.rid};`);
  }
}
process.exit(problems.length ? 1 : 0);
