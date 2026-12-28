// 普查表对账 + tags 形态 · 回归测试 (2026-11-30 第十五轮)
//
// 两个问题, 一条线:
//
// 1. **普查表是手工维护的 16 列, schema 加列不会自动跟着加。**
//    第十二轮靠它抓出 7 条真问题, 但没人保证"下一次 schema 加列时这张表还全"。
//    (同类事故第九轮已经发生过一次: 入库字段清单存在两份, 互相漂移, 漏了 5 个字段。)
//    这轮把列清单改成从 schema 解析, 并用两条规则抓"未登记但已经是结构化字段"的列:
//      a) 库里存了 JSON 数组/对象 → 有人拿它当结构化字段用, 普查表却不知道
//      b) schema 注释写着 JSON/数组/对象, 但库里是自由文本 → 按 JSON 解析的读者会读成空
//
// 2. **规则 b 当场抓到一个真问题: `tags`。**
//    注释写着 `JSON 数组 ["985","BAT"]`, 库里 4 行是 `"P7/架构师"` 这种斜杠串。
//    `batch-tags` 的 add 模式用 JSON.parse 读现有标签 → 失败返 [] → 写回时把原有标签整体丢掉。
//    `batch-export` 同样返空 → 导出时这些人的标签列整列空白。
//
// 运行: node --test tests/candidate-columns-discovery.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import {
  parseModelStringColumns,
  unregisteredJsonColumns,
  unregisteredDeclaredColumns,
  columnsMissingInDb,
} from "../scripts/lib/candidate-columns.mjs";
import { AUDIT_FIELDS } from "../scripts/lib/audit-fields.mjs";

const SCHEMA = fs.readFileSync(path.join(PROJECT_ROOT, "prisma/schema.prisma"), "utf8");
const jiti = getJiti();
const { parseStringList } = jiti(path.join(PROJECT_ROOT, "src/lib/ingest-fields.ts"));

/** 与普查脚本同一套形态判定 */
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

describe("1. 从 schema 解析列 (而不是手工维护)", () => {
  const cols = parseModelStringColumns(SCHEMA, "Candidate");

  test("真实 schema: Candidate 的 String 列解析出来", () => {
    assert.ok(cols.length >= 30, `应解析出 30+ 列, 实际 ${cols.length}`);
    const names = cols.map((c) => c.name);
    for (const must of ["skills", "techStack", "careerGaps", "tags", "rawResumeText"]) {
      assert.ok(names.includes(must), `应包含 ${must}`);
    }
  });

  test("行内注释被保留 (用于判断列的意图)", () => {
    const tags = cols.find((c) => c.name === "tags");
    assert.match(tags.comment, /JSON|数组/);
  });

  test("可选/数组类型识别正确", () => {
    assert.equal(cols.find((c) => c.name === "email").optional, true);
    assert.equal(cols.find((c) => c.name === "skills").optional, false);
  });

  test("换个 model 也能解析, 找不到时返空数组", () => {
    const synthetic = ["model Foo {", "  id String @id", "  data String?", "  n Int", "}"].join("\n");
    const f = parseModelStringColumns(synthetic, "Foo");
    assert.deepEqual(f.map((x) => x.name), ["id", "data"]);
    assert.deepEqual(parseModelStringColumns(synthetic, "Bar"), []);
  });

  test("不会把非 String 列或 @@ 行算进来", () => {
    const synthetic = ["model Foo {", "  n Int", "  at DateTime", "  @@index([n])", "  s String", "}"].join("\n");
    assert.deepEqual(parseModelStringColumns(synthetic, "Foo").map((x) => x.name), ["s"]);
  });
});

describe("2. 普查登记表与 schema 对账", () => {
  const cols = parseModelStringColumns(SCHEMA, "Candidate");

  test("登记的每一列在 schema 里都还存在 (改名/删列会红)", () => {
    const names = new Set(cols.map((c) => c.name));
    const stale = AUDIT_FIELDS.map((f) => f.col).filter((c) => !names.has(c));
    assert.deepEqual(stale, [], `普查表里有 schema 已不存在的列: ${stale.join(", ")}`);
  });

  test("tags 已登记为 list 口径", () => {
    const f = AUDIT_FIELDS.find((x) => x.col === "tags");
    assert.ok(f, "tags 必须登记 —— 不登记就不会被普查");
    assert.equal(f.expect, "list");
  });
});

describe("3. 未登记列的两种识别规则", () => {
  const cols = [
    { name: "plainText", optional: true, comment: "" },
    { name: "hiddenJson", optional: true, comment: "" },
    { name: "declaredJson", optional: true, comment: 'JSON 数组 ["a","b"]' },
  ];

  test("库里存了 JSON 但未登记 → 报出来", () => {
    const rows = [{ plainText: "abc", hiddenJson: '["x","y"]', declaredJson: '["a"]' }];
    const found = unregisteredJsonColumns(cols, [], rows, classify);
    // 两列都存了 JSON 且都未登记 → 都该报
    assert.deepEqual(found.map((f) => f.col), ["hiddenJson", "declaredJson"]);
  });

  test("注释声明 JSON 但存的是自由文本, 且全无 JSON 行 → 报出来 (tags 的情形)", () => {
    const rows = [{ declaredJson: "P7/架构师" }, { declaredJson: "985/海归" }];
    const found = unregisteredDeclaredColumns(cols, [], rows, classify);
    assert.deepEqual(found.map((f) => f.col), ["declaredJson"]);
    assert.equal(found[0].textRows, 2);
  });

  test("已登记的列不再报 (避免重复告警)", () => {
    const rows = [{ hiddenJson: '["x"]', declaredJson: "P7/架构师" }];
    assert.deepEqual(unregisteredJsonColumns(cols, ["hiddenJson"], rows, classify), []);
    assert.deepEqual(unregisteredDeclaredColumns(cols, ["declaredJson"], rows, classify), []);
  });

  test("纯文本列不报 (name/email 存文本是正常的)", () => {
    const rows = [{ plainText: "张三", hiddenJson: null, declaredJson: null }];
    assert.deepEqual(unregisteredJsonColumns(cols, [], rows, classify), []);
    assert.deepEqual(unregisteredDeclaredColumns(cols, [], rows, classify), []);
  });

  test("schema 有但库表没这列 → 单独报「未迁移」, 不当形态问题", () => {
    const rows = [{ plainText: "x" }];
    assert.deepEqual(columnsMissingInDb(cols, rows), ["hiddenJson", "declaredJson"]);
  });
});

describe("4. tags 的真实形态必须能被读出来", () => {
  test("斜杠串、逗号串、JSON 数组、空值", () => {
    assert.deepEqual(parseStringList("P7/架构师"), ["P7", "架构师"]);
    assert.deepEqual(parseStringList("985,BAT"), ["985", "BAT"]);
    assert.deepEqual(parseStringList('["985","BAT"]'), ["985", "BAT"]);
    assert.deepEqual(parseStringList(""), []);
    assert.deepEqual(parseStringList(null), []);
  });

  test("批量打标签不再用裸 JSON.parse 读现有标签 (否则斜杠串会被丢掉)", () => {
    const strip = (s) => s.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const rel of ["src/app/api/candidate/batch-tags/route.ts", "src/app/api/candidate/batch-export/route.ts"]) {
      const src = strip(fs.readFileSync(path.join(PROJECT_ROOT, rel), "utf8"));
      assert.doesNotMatch(src, /JSON\.parse\(\s*(json|c\.tags|raw)/, `${rel} 仍在裸解 tags`);
      assert.match(src, /parseStringList/, `${rel} 应走 parseStringList`);
    }
  });
});
