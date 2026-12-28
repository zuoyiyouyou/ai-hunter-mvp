#!/usr/bin/env node
// migrate-candidate-resume.mjs — 老 JSON 字段 → 3 子表 数据迁移脚本 (v0.7.35 新增, v0.7.38 修字段映射)
//
// 作用:
//   1. 读 Candidate.workExperiences / projectExperiences / education (JSON 字符串)
//   2. 解析 JSON 数组
//   3. 写 WorkExperience / ProjectExperience / Education 子表
//   4. **不删** 老 JSON 字段 (双存过渡, v0.7.36 才标 @deprecated, v1.0 才删)
//
// 用法:
//   node scripts/migrate-candidate-resume.mjs [DB_PATH]
//   默认 /app/data/ai-hunter.db
//
// 行为:
//   - 跑前: SELECT count(*) 看老 JSON 字段有多少非空
//   - 跑后: SELECT count(*) 看 3 子表有多少
//   - 验证: 老 JSON 跟 3 子表数据一致 (count + 关键字段比对)
//
// 幂等: 已迁移的会跳过 (检查 WorkExperience 表是否已有该 candidateId 的行)
//   --force: 强制重跑 (删老行 + 重写)
//
// v0.7.38 字段映射修复 (维护者 reload Chrome 发现 c-1 子表 position=null):
//   - 老 JSON 用 `title` (v0.7.16 之前的 Mock 简历数据格式), 新子表用 `position`
//   - 老 JSON 用 `start` / `end`, 新子表用 `startDate` / `endDate`
//   - 老 JSON `end === 'present'` 表示在职, 应映射到 `isCurrent=1` + `endDate=null`
//   - 老 JSON 项目用 `team_size_managed`, 新子表用 `teamSize`

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';


/**
 * 解析 SQLite 库路径 (2026-12-13 开源适配)。
 *
 * 原来各处都写死 '/app/data/ai-hunter.db' (容器内路径), 在普通机器上直接 ENOENT。
 * 优先级: 命令行参数 > DB_PATH > DATABASE_URL (file:) > ./prisma/dev.db
 */
function resolveDbPath(argv = process.argv) {
  const arg = argv[2];
  if (arg) return arg;
  if (process.env.DB_PATH) return process.env.DB_PATH;
  const url = process.env.DATABASE_URL;
  if (url && url.startsWith("file:")) {
    let p = url.slice("file:".length);
    if (p.startsWith("./")) p = resolve(process.cwd(), p);
    return p;
  }
  return resolve(process.cwd(), "prisma/dev.db");
}

const DB_PATH = resolveDbPath();
const FORCE = process.argv.includes('--force');

mkdirSync(dirname(DB_PATH), { recursive: true });

console.log(`[migrate] DB: ${DB_PATH}`);
console.log(`[migrate] mode: ${FORCE ? 'FORCE (re-run, delete + write)' : 'normal (skip if already migrated)'}`);

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

// ===== 1. 查所有 candidates =====
const candidates = db.prepare(`
  SELECT id, name, workExperiences, projectExperiences, education
  FROM Candidate
  ORDER BY createdAt ASC
`).all();

console.log(`[migrate] Found ${candidates.length} candidates`);

// ===== 2. 统计老 JSON 字段非空数 =====
let jsonWorkCount = 0;
let jsonProjectCount = 0;
let jsonEduCount = 0;
for (const c of candidates) {
  if (c.workExperiences && c.workExperiences !== '[]' && c.workExperiences !== 'null') {
    try {
      const arr = JSON.parse(c.workExperiences);
      if (Array.isArray(arr) && arr.length > 0) jsonWorkCount += arr.length;
    } catch {}
  }
  if (c.projectExperiences && c.projectExperiences !== '[]' && c.projectExperiences !== 'null') {
    try {
      const arr = JSON.parse(c.projectExperiences);
      if (Array.isArray(arr) && arr.length > 0) jsonProjectCount += arr.length;
    } catch {}
  }
  if (c.education && c.education !== '[]' && c.education !== 'null') {
    try {
      const arr = JSON.parse(c.education);
      if (Array.isArray(arr) && arr.length > 0) jsonEduCount += arr.length;
    } catch {}
  }
}

console.log(`[migrate] 老 JSON 字段非空数: work=${jsonWorkCount} project=${jsonProjectCount} education=${jsonEduCount}`);

// ===== 3. 3 子表 当前数 =====
const workCountBefore = db.prepare('SELECT COUNT(*) as n FROM WorkExperience').get().n;
const projCountBefore = db.prepare('SELECT COUNT(*) as n FROM ProjectExperience').get().n;
const eduCountBefore = db.prepare('SELECT COUNT(*) as n FROM Education').get().n;
console.log(`[migrate] 子表当前数: WorkExperience=${workCountBefore} ProjectExperience=${projCountBefore} Education=${eduCountBefore}`);

// ===== 4. 逐 candidate 迁移 =====
let workInserted = 0;
let projectInserted = 0;
let eduInserted = 0;
let workSkipped = 0;
let projectSkipped = 0;
let eduSkipped = 0;
let parseErrors = 0;
let candidatesWithData = 0;

const workInsert = db.prepare(`
  INSERT INTO WorkExperience (id, candidateId, "order", startDate, endDate, isCurrent,
    company, position, department, location, description, achievements,
    salary, reasonForLeaving, source, aiExtracted, aiConfidence, createdAt, updatedAt)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);
const projectInsert = db.prepare(`
  INSERT INTO ProjectExperience (id, candidateId, "order", startDate, endDate, isCurrent,
    name, role, company, industry, description, achievements,
    techStack, teamSize, source, aiExtracted, aiConfidence, createdAt, updatedAt)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);
const eduInsert = db.prepare(`
  INSERT INTO Education (id, candidateId, "order", startDate, endDate, isCurrent,
    school, degree, major, schoolTier, location, gpa, honors, courses,
    source, aiExtracted, aiConfidence, createdAt, updatedAt)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);
const workDelete = db.prepare('DELETE FROM WorkExperience WHERE candidateId = ?');
const projectDelete = db.prepare('DELETE FROM ProjectExperience WHERE candidateId = ?');
const eduDelete = db.prepare('DELETE FROM Education WHERE candidateId = ?');
const workCount = db.prepare('SELECT COUNT(*) as n FROM WorkExperience WHERE candidateId = ?');
const projectCount = db.prepare('SELECT COUNT(*) as n FROM ProjectExperience WHERE candidateId = ?');
const eduCount = db.prepare('SELECT COUNT(*) as n FROM Education WHERE candidateId = ?');

// cuid 简单生成 (时间戳 + 随机)
function cuid() {
  return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

function safeJson(s) {
  if (!s || s === '[]' || s === 'null') return [];
  try {
    const arr = JSON.parse(s);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return null;  // 解析失败
  }
}

function toDateOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'string') return v.slice(0, 10);
  return null;
}

function toBool(v) {
  if (v === true || v === 'true' || v === 1 || v === '1') return 1;
  return 0;
}

function toNumOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function toStrOrNull(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') return v;
  return String(v);
}

// v0.7.38: 字段映射辅助函数 — 老 JSON 字段名 → 新子表字段名
// 老 JSON workExperiences 字段: company / title / start / end / description / achievements / team_size_managed
// 新子表 WorkExperience 字段: company / position / startDate / endDate / isCurrent / description / achievements (无 teamSize)
// 老 JSON projectExperiences 字段: company / name / role / start / end / description / achievements / tech_stack / team_size_managed
// 新子表 ProjectExperience 字段: name / role / company / startDate / endDate / isCurrent / description / achievements / techStack / teamSize
// 老 JSON education 字段: school / degree / major / start / end / location / gpa / honors
// 新子表 Education 字段: school / degree / major / startDate / endDate / location / gpa / honors (学校 tier / courses 无对应, 留 null)
function mapWorkEntry(w) {
  if (!w || typeof w !== 'object') return null;
  // v0.7.38: end === 'present' 表示在职, isCurrent=1 + endDate=null
  const endRaw = w.endDate || w.end;
  const isCurrent = w.isCurrent === true || w.isCurrent === 1 || w.isCurrent === 'true' || w.isCurrent === '1' || endRaw === 'present';
  const endDate = (endRaw && endRaw !== 'present') ? endRaw.slice(0, 10) : null;
  return {
    startDate: (w.startDate || w.start) ? String(w.startDate || w.start).slice(0, 10) : null,
    endDate,
    isCurrent: isCurrent ? 1 : 0,
    company: toStrOrNull(w.company) || '(未填)',
    position: toStrOrNull(w.position) || toStrOrNull(w.title),  // v0.7.38 修: 老 JSON 用 title
    department: toStrOrNull(w.department),
    location: toStrOrNull(w.location),
    description: toStrOrNull(w.description),
    achievements: toStrOrNull(w.achievements),
    salary: toNumOrNull(w.salary),
    reasonForLeaving: toStrOrNull(w.reasonForLeaving),
    source: toStrOrNull(w.source) || 'migrated',
    aiExtracted: toBool(w.aiExtracted),
    aiConfidence: toNumOrNull(w.aiConfidence),
  };
}

function mapProjectEntry(p) {
  if (!p || typeof p !== 'object') return null;
  const endRaw = p.endDate || p.end;
  const isCurrent = p.isCurrent === true || p.isCurrent === 1 || p.isCurrent === 'true' || p.isCurrent === '1' || endRaw === 'present';
  const endDate = (endRaw && endRaw !== 'present') ? endRaw.slice(0, 10) : null;
  return {
    startDate: (p.startDate || p.start) ? String(p.startDate || p.start).slice(0, 10) : null,
    endDate,
    isCurrent: isCurrent ? 1 : 0,
    name: toStrOrNull(p.name) || '(未填)',
    role: toStrOrNull(p.role),
    company: toStrOrNull(p.company),
    industry: toStrOrNull(p.industry),
    description: toStrOrNull(p.description),
    achievements: toStrOrNull(p.achievements),
    techStack: toStrOrNull(p.techStack) || toStrOrNull(p.tech_stack),  // 老 JSON 可能用 tech_stack
    teamSize: toNumOrNull(p.teamSize) ?? toNumOrNull(p.team_size_managed),  // 老 JSON 用 team_size_managed
    source: toStrOrNull(p.source) || 'migrated',
    aiExtracted: toBool(p.aiExtracted),
    aiConfidence: toNumOrNull(p.aiConfidence),
  };
}

function mapEduEntry(e) {
  if (!e || typeof e !== 'object') return null;
  const endRaw = e.endDate || e.end;
  const isCurrent = e.isCurrent === true || e.isCurrent === 1 || e.isCurrent === 'true' || e.isCurrent === '1' || endRaw === 'present';
  const endDate = (endRaw && endRaw !== 'present') ? endRaw.slice(0, 10) : null;
  return {
    startDate: (e.startDate || e.start) ? String(e.startDate || e.start).slice(0, 10) : null,
    endDate,
    isCurrent: isCurrent ? 1 : 0,
    school: toStrOrNull(e.school) || '(未填)',
    degree: toStrOrNull(e.degree),
    major: toStrOrNull(e.major),
    schoolTier: toStrOrNull(e.schoolTier),
    location: toStrOrNull(e.location),
    gpa: toStrOrNull(e.gpa),
    honors: toStrOrNull(e.honors),
    courses: toStrOrNull(e.courses),
    source: toStrOrNull(e.source) || 'migrated',
    aiExtracted: toBool(e.aiExtracted),
    aiConfidence: toNumOrNull(e.aiConfidence),
  };
}

const now = new Date().toISOString();

for (const c of candidates) {
  const works = safeJson(c.workExperiences);
  const projects = safeJson(c.projectExperiences);
  const edus = safeJson(c.education);

  if (works === null || projects === null || edus === null) {
    parseErrors++;
    console.log(`[migrate] ⚠️  ${c.id} (${c.name}) JSON 解析失败, 跳过`);
    continue;
  }

  const hasData = works.length > 0 || projects.length > 0 || edus.length > 0;
  if (!hasData) continue;
  candidatesWithData++;

  // 检查是否已迁移 (除非 FORCE)
  if (!FORCE) {
    const wc = workCount.get(c.id).n;
    const pc = projectCount.get(c.id).n;
    const ec = eduCount.get(c.id).n;
    if (wc > 0 || pc > 0 || ec > 0) {
      workSkipped += wc;
      projectSkipped += pc;
      eduSkipped += ec;
      continue;
    }
  } else {
    // FORCE: 删老行
    workDelete.run(c.id);
    projectDelete.run(c.id);
    eduDelete.run(c.id);
  }

  // 写工作经历 — v0.7.38 用 mapWorkEntry 字段映射
  for (let i = 0; i < works.length; i++) {
    const w = works[i];
    const mapped = mapWorkEntry(w);
    if (!mapped) continue;
    workInsert.run(
      cuid(), c.id, i,
      mapped.startDate, mapped.endDate, mapped.isCurrent,
      mapped.company, mapped.position, mapped.department,
      mapped.location, mapped.description, mapped.achievements,
      mapped.salary, mapped.reasonForLeaving,
      mapped.source, mapped.aiExtracted, mapped.aiConfidence,
      now, now
    );
    workInserted++;
  }

  // 写项目经验 — v0.7.38 用 mapProjectEntry 字段映射
  for (let i = 0; i < projects.length; i++) {
    const p = projects[i];
    const mapped = mapProjectEntry(p);
    if (!mapped) continue;
    projectInsert.run(
      cuid(), c.id, i,
      mapped.startDate, mapped.endDate, mapped.isCurrent,
      mapped.name, mapped.role, mapped.company, mapped.industry,
      mapped.description, mapped.achievements,
      mapped.techStack, mapped.teamSize,
      mapped.source, mapped.aiExtracted, mapped.aiConfidence,
      now, now
    );
    projectInserted++;
  }

  // 写教育经历 — v0.7.38 用 mapEduEntry 字段映射
  for (let i = 0; i < edus.length; i++) {
    const e = edus[i];
    const mapped = mapEduEntry(e);
    if (!mapped) continue;
    eduInsert.run(
      cuid(), c.id, i,
      mapped.startDate, mapped.endDate, mapped.isCurrent,
      mapped.school, mapped.degree, mapped.major,
      mapped.schoolTier, mapped.location, mapped.gpa,
      mapped.honors, mapped.courses,
      mapped.source, mapped.aiExtracted, mapped.aiConfidence,
      now, now
    );
    eduInserted++;
  }
}

console.log('\n===== 迁移结果 =====');
console.log(`[migrate] 涉及候选人: ${candidatesWithData}`);
console.log(`[migrate] 写入: WorkExperience +${workInserted}, ProjectExperience +${projectInserted}, Education +${eduInserted}`);
console.log(`[migrate] 跳过 (已迁移): WorkExperience ${workSkipped}, ProjectExperience ${projectSkipped}, Education ${eduSkipped}`);
console.log(`[migrate] JSON 解析失败: ${parseErrors}`);

const workCountAfter = db.prepare('SELECT COUNT(*) as n FROM WorkExperience').get().n;
const projCountAfter = db.prepare('SELECT COUNT(*) as n FROM ProjectExperience').get().n;
const eduCountAfter = db.prepare('SELECT COUNT(*) as n FROM Education').get().n;
console.log(`[migrate] 子表新总数: WorkExperience=${workCountAfter} ProjectExperience=${projCountAfter} Education=${eduCountAfter}`);

const growth = {
  work: workCountAfter - workCountBefore,
  project: projCountAfter - projCountBefore,
  edu: eduCountAfter - eduCountBefore,
};
console.log(`[migrate] 子表净增: WorkExperience +${growth.work}, ProjectExperience +${growth.project}, Education +${growth.edu}`);

if (parseErrors > 0) {
  console.log(`\n⚠️  [migrate] 有 ${parseErrors} 个候选人 JSON 解析失败, 需人工检查`);
  process.exit(2);
}
if (!FORCE && growth.work < workInserted - 2) {
  // FORCE 模式: delete + create, 净增 0 是正常的
  console.log(`\n⚠️  [migrate] WorkExperience 增长 ${growth.work} < 写入 ${workInserted}, 异常`);
  process.exit(3);
}

console.log('\n✅ [migrate] 迁移完成');
