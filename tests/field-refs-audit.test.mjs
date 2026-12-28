// 低引用字段审计 + 合并来源可见化 · 回归测试 (2026-11-30 第十七轮)
//
// 起因: careerTimeline 这一列解析器一直在产出, 但**全链路没有消费方** —— 2019 年就写进去了,
// 六年没人用, 也没人发现。同类还有 mergedFromCandidateId / dedupedAt (只写不读,
// 于是"这条候选人是重复导入合并来的"在界面上完全看不出来)、Assessment.experienceScoreV2
// (写读都没有, 早期评分体系残留)。
//
// 这轮做了三件事:
//   1. 审计脚本: 按"消费方读取次数"找列, 而不是按"是否能搜索到列名"
//   2. 登记表: 每个低引用列必须有一个人工决定 (keep / visible / pending / drop-later)
//   3. 把 mergedFromCandidateId / dedupedAt 变成可见的 (详情页显示合并来源)
//
// 口径上踩过一个坑, 值得记住:
//   prisma 的写入是**裸键名** `data: { col: v }`, 读取才是 `row.col`。
//   只数 `.col` 会把"只写不读"误判成"读过一次"; 而把 `col:` 也算进来又会把写入当成读取。
//   另一个坑是"写入链路内部的读取": ingest-fields 从解析结果搬到库时也会 `p.col`,
//   那是搬运不是消费 —— careerTimeline 第一次就是这样被判成"有人读"的。
//
// 运行: node --test tests/field-refs-audit.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";
import { scalarColumns, countRefs, classify, auditModel } from "../scripts/lib/field-refs.mjs";
import { FIELD_DECISIONS } from "../scripts/lib/field-decisions.mjs";

const SCHEMA = fs.readFileSync(path.join(PROJECT_ROOT, "prisma/schema.prisma"), "utf8");
const WRITE_PATH = ["src/lib/ingest-fields.ts", "src/lib/candidate-importer.ts"];

/** 收集 src 语料 (与脚本同一口径) */
function collectCorpus() {
  const files = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(e.name)) files.push(p);
    }
  })(path.join(PROJECT_ROOT, "src"));
  return files.map((f) => ({ file: path.relative(PROJECT_ROOT, f), text: fs.readFileSync(f, "utf8") }));
}

describe("1. 列解析只取标量", () => {
  test("关系字段与 @relation 不算", () => {
    const synthetic = [
      "model Foo {",
      "  id String @id",
      "  name String?",
      "  n Int",
      "  owner User @relation(fields: [ownerId], references: [id])",
      "  ownerId String",
      "  @@index([n])",
      "}",
    ].join("\n");
    assert.deepEqual(scalarColumns(synthetic, "Foo"), ["id", "name", "n", "ownerId"]);
  });

  test("真实 schema: Candidate 标量列 40+ 且含 careerTimeline", () => {
    const cols = scalarColumns(SCHEMA, "Candidate");
    assert.ok(cols.length >= 40, `应 40+ 列, 实际 ${cols.length}`);
    assert.ok(cols.includes("careerTimeline"));
    assert.ok(!cols.includes("assessments"), "关系字段不该出现");
  });
});

describe("2. 读写口径", () => {
  const corpus = [
    { file: "src/app/x.tsx", text: `const v = row.alpha; const w = row.alpha;` },       // 2 读
    { file: "src/app/api/y.ts", text: `data: { beta: 1 }, select: { gamma: true }` },   // beta/gamma 写键
    { file: "src/lib/ingest-fields.ts", text: `const t = p.delta;` },                    // 写链路内部读
  ];

  test("`.col` 记为读取, `col:` 记为写入", () => {
    assert.deepEqual(countRefs(corpus, "alpha"), { reads: 2, consumerReads: 2, writes: 0, count: 2, files: ["src/app/x.tsx"] });
    const beta = countRefs(corpus, "beta");
    assert.equal(beta.reads, 0);
    assert.equal(beta.writes, 1);
  });

  test("写入链路内部的读取不算消费方", () => {
    const d = countRefs(corpus, "delta", WRITE_PATH);
    assert.equal(d.reads, 1, "全量读仍记 1");
    assert.equal(d.consumerReads, 0, "但在写入链路里, 不算消费方");
    assert.equal(classify(d), "write-only");
  });

  test("分类: 读0写0=死列 / 读0写>0=只写 / 有消费方读=ok", () => {
    assert.equal(classify({ reads: 0, consumerReads: 0, writes: 0 }), "dead");
    assert.equal(classify({ reads: 0, consumerReads: 0, writes: 3 }), "write-only");
    assert.equal(classify({ reads: 1, consumerReads: 0, writes: 1 }), "write-only");
    assert.equal(classify({ reads: 3, consumerReads: 2, writes: 1 }), "ok");
  });
});

describe("3. 真实仓库: 已知死列必须被识别出来", () => {
  const corpus = collectCorpus();

  test("careerTimeline 无消费方 (只在写入链路里被搬过)", () => {
    const r = countRefs(corpus, "careerTimeline", WRITE_PATH);
    assert.equal(r.consumerReads, 0, `应有 0 个消费方, 实际 ${r.consumerReads}`);
    assert.ok(r.writes > 0, "应确实有人在写");
  });

  test("mergedFromCandidateId / dedupedAt 已被接入展示 (本轮修的就是它们)", () => {
    const page = fs.readFileSync(
      path.join(PROJECT_ROOT, "src/app/advisor/candidates/[id]/page.tsx"),
      "utf8"
    );
    for (const col of ["mergedFromCandidateId", "dedupedAt"]) {
      const r = countRefs(corpus, col, WRITE_PATH);
      assert.ok(r.writes > 0, `${col} 应有写入`);
      assert.ok(r.consumerReads >= 1, `${col} 应已被消费方读到 (详情页)`);
      assert.match(page, new RegExp(`dbCandidate\\.${col}`), `详情页应直接读 dbCandidate.${col}`);
    }
  });

  test("Assessment.experienceScoreV2 是彻底死列 (读0写0)", () => {
    const r = countRefs(corpus, "experienceScoreV2", WRITE_PATH);
    assert.equal(r.reads, 0);
    assert.equal(r.writes, 0);
    assert.equal(classify(r), "dead");
  });
});

describe("4. 每个低引用列都必须有决定", () => {
  const corpus = collectCorpus();
  const rows = ["Candidate", "Project", "Client", "Assessment", "Offer"].flatMap((m) =>
    auditModel(SCHEMA, m, corpus, undefined, WRITE_PATH)
  );
  const suspicious = rows.filter((r) => r.kind !== "ok");

  test("审计结果里没有未登记的列 (新写死字段会被这条挡住)", () => {
    const unregistered = suspicious.filter((r) => !FIELD_DECISIONS[`${r.model}.${r.col}`]);
    assert.deepEqual(
      unregistered.map((r) => `${r.model}.${r.col}`),
      [],
      "出现了没登记决定的列, 请在 scripts/lib/field-decisions.mjs 里登记"
    );
  });

  test("登记表里的键都指向真实存在的列 (防止改名后僵尸条目)", () => {
    const alive = new Set(rows.map((r) => `${r.model}.${r.col}`));
    const stale = Object.keys(FIELD_DECISIONS).filter((k) => !alive.has(k));
    assert.deepEqual(stale, [], `登记表里有 schema 已不存在/非标量的列: ${stale.join(", ")}`);
  });

  test("每条登记都必须写理由", () => {
    for (const [k, v] of Object.entries(FIELD_DECISIONS)) {
      assert.ok(["keep", "visible", "pending", "drop-later"].includes(v.decision), `${k} 的 decision 取值不合法`);
      assert.ok(v.reason && v.reason.length >= 8, `${k} 缺理由`);
    }
  });
});
