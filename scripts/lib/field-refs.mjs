// 字段引用计数 (2026-11-30 第十七轮)
//
// 起因: careerTimeline 这一列解析器一直在产出, 但**全链路没有读取方**;
// 同类还有 mergedFromCandidateId / dedupedAt (只写不读)、experienceScoreV2 (连写都没有)。
// 这些列不会报错, 也不会有人发现 —— 它们只是在悄悄占 schema、占备份、占认知。
//
// 判断口径 (只看标量列, 关系字段不参与):
//   0 引用      → 死列: 没人读也没人写
//   1 引用      → 需人工看: 通常只有写入方 (parser / ingest) 在用
//   ≥2 引用     → 有读写两侧, 正常
//
// 注意这是**静态近似**: 只匹配 `.<列名>` 形式, 所以
//   - prisma 里 `where: { col: x }` 这种"裸键名"写法不会被计入
//   - `include: { rel: true }` 的关系字段本来就不该被算
// 因此结果必须人工复核, 不能当作"可以删"的结论 —— 它只是"值得看一眼"的线索。

/** schema 里的标量类型 */
export const SCALAR_TYPES = new Set(["String", "Int", "Float", "Boolean", "DateTime", "Json", "BigInt", "Decimal"]);

/** 解析某个 model 的标量列 (排除关系字段与 @relation) */
export function scalarColumns(schemaText, model) {
  const lines = String(schemaText).split(/\r?\n/);
  const start = lines.findIndex((l) => new RegExp(`^\\s*model\\s+${model}\\s*\\{`).test(l));
  if (start < 0) return [];
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*\}\s*$/.test(line)) break;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("@@")) continue;
    const m = trimmed.match(/^(\w+)\s+(\w+)(\[\])?(\?)?/);
    if (!m) continue;
    if (!SCALAR_TYPES.has(m[2])) continue; // 关系字段
    if (/@relation/.test(trimmed)) continue;
    out.push(m[1]);
  }
  return out;
}

/**
 * 分别数"读取"与"写入"。
 *
 * 关键认识: prisma 的写入口是**裸键名** `data: { col: v }` (没有点), 读取才是 `row.col`。
 * 所以:
 *   `.col`      → 读取侧 (getter)
 *   `col:`      → 写入侧 (对象字面量键)
 * 一开始只数 `.col`, 于是把"只写不读"的列误判成"读过一次", 也把
 * `offer.ownerConsultantId`(真读取) 与 `data: { ownerConsultantId }`(真写入) 混在一起。
 */
export function countRefs(corpus, col, writePathFiles = []) {
  const readRe = new RegExp(`\\.${col}\\b`, "g");
  const writeRe = new RegExp(`(?<![.\\w])${col}\\s*:`, "g");
  let reads = 0;
  let consumerReads = 0;
  let writes = 0;
  const files = new Set();
  for (const { file, text } of corpus) {
    const r = text.match(readRe);
    const w = text.match(writeRe);
    if (r) {
      reads += r.length;
      // "写入链路内部的读取"不算消费方: ingest-fields 从解析结果搬到库,
      // 那是搬运, 不是有人用这个值。careerTimeline 就是被这一步骗过的。
      if (!writePathFiles.includes(file)) consumerReads += r.length;
      files.add(file);
    }
    if (w) {
      writes += w.length;
      files.add(file);
    }
  }
  return { reads, consumerReads, writes, count: reads, files: [...files] };
}

/** 分类: dead(读0写0) / write-only(读0写>0) / ok(有读) */
export function classify(refs) {
  if (typeof refs === "number") refs = { reads: refs, consumerReads: refs, writes: 0 };
  const { reads, writes } = refs;
  const consumerReads = refs.consumerReads ?? reads;
  if (reads === 0 && writes === 0) return "dead";
  // 有读取但全在写入链路里 → 仍然"没有消费方"
  if (consumerReads === 0) return "write-only";
  return "ok";
}

/**
 * 全量审计一个 model。
 * @returns {{ col: string, count: number, files: string[], kind: "dead"|"write-only"|"ok" }[]}
 */
export function auditModel(schemaText, model, corpus, ignore = ["id", "createdAt", "updatedAt"], writePathFiles = []) {
  return scalarColumns(schemaText, model)
    .filter((c) => !ignore.includes(c))
    .map((col) => {
      const refs = countRefs(corpus, col, writePathFiles);
      return {
        model,
        col,
        reads: refs.reads,
        consumerReads: refs.consumerReads,
        writes: refs.writes,
        count: refs.count,
        files: refs.files,
        kind: classify(refs),
      };
    });
}

/**
 * 找出"值得看一眼"的列: dead / write-only, 且不在登记表里。
 * 登记表里的列表示"已经人工看过并决定保留", 不再告警。
 */
export function unregisteredSuspicious(rows, registry = {}) {
  return rows.filter((r) => r.kind !== "ok" && !registry[`${r.model}.${r.col}`] && !registry[r.col]);
}
