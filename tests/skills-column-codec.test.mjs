// 多值列解码口径统一 · 防"每个读取点各猜一种格式" (2026-11-29 第九轮)
//
// 背景: Candidate.skills 在库里同时存在五种写法 (JSON 数组串 / 逗号串 / 字面量 "[]" /
// 斜杠串 / 空串), 而每个读取点各按一种假设去解:
//   - 搜索接口 JSON.parse(c.skills) → 逗号串和空串直接抛 → 整个接口 500
//   - decodeArr() 只认 JSON 数组 → 逗号串/斜杠串 catch 成 [] → 候选人被当成"没有技能"
//   - 页面 skills.split(",") → JSON 串被拆成 `["Java"` 这种假标签
// 这三种都"对一部分数据、错另一部分", 所以必须收敛成一个函数, 并由测试钉住。
//
// 运行: node --test tests/skills-column-codec.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const jiti = getJiti();
const IF = jiti(path.join(PROJECT_ROOT, "src/lib/ingest-fields.ts"));
const { parseStringList, numValue } = IF;

describe("1. parseStringList 认得库里所有历史写法", () => {
  test("JSON 数组串 (早期 seed / 扩展采集, 库里 23 人)", () => {
    assert.deepEqual(parseStringList('["Java","Go","K8s"]'), ["Java", "Go", "K8s"]);
  });

  test("逗号串 (现在所有入库路径写的形态)", () => {
    assert.deepEqual(parseStringList("Java,Go,K8s"), ["Java", "Go", "K8s"]);
  });

  test("中文逗号 / 顿号 / 分号 / 竖线", () => {
    assert.deepEqual(parseStringList("Java，Go、K8s；Docker|Redis"), [
      "Java", "Go", "K8s", "Docker", "Redis",
    ]);
  });

  test("斜杠串 (早期手工录入, 库里 4 人: React/TypeScript)", () => {
    assert.deepEqual(parseStringList("Java/K8s/微服务"), ["Java", "K8s", "微服务"]);
  });

  test("字面量 [] (admin 手工新建写的) 与空串都解成空数组", () => {
    assert.deepEqual(parseStringList("[]"), []);
    assert.deepEqual(parseStringList(""), []);
    assert.deepEqual(parseStringList("   "), []);
    assert.deepEqual(parseStringList(null), []);
    assert.deepEqual(parseStringList(undefined), []);
  });

  test("已经是数组时原样规整 (不去重, 保持候选人原样顺序)", () => {
    assert.deepEqual(parseStringList(["Java ", "", "Go", null]), ["Java", "Go"]);
  });

  test("坏 JSON 不抛, 回落成按分隔符切", () => {
    // 以 [ 开头但不是合法 JSON —— 不能整条丢掉
    assert.deepEqual(parseStringList("[急招] Java,Go"), ["[急招] Java", "Go"]);
  });

  test("C/C++ 会被拆成 C 与 C++ (已知副作用, 不影响技能命中判断)", () => {
    assert.deepEqual(parseStringList("C/C++"), ["C", "C++"]);
  });

  test("单个技能不被拆坏", () => {
    assert.deepEqual(parseStringList("OpenCASCADE"), ["OpenCASCADE"]);
    assert.deepEqual(parseStringList('["OpenCASCADE"]'), ["OpenCASCADE"]);
  });

  test("JSON 对象串 → 取键名 (第十二轮: 库里 techStack 实际存过这种)", () => {
    // 早期扩展版本写的是"技能+熟练度"对象, 不是数组。
    // 不修的话按分隔符切会切出 `{"Go":{"level":"expert"` 这种碎片, 比不解析更糟。
    assert.deepEqual(parseStringList('{"Go":{"level":"expert","years":4},"Java":{"level":"proficient","years":8}}'), ["Go", "Java"]);
    assert.deepEqual(parseStringList('{"互联网":7.5,"电商":3.5}'), ["互联网", "电商"]);
  });

  test("已经是 JS 对象时同样取键名", () => {
    assert.deepEqual(parseStringList({ Go: { years: 4 }, Java: { years: 8 } }), ["Go", "Java"]);
  });

  test("换行分隔的自由文本列表 (每行一项)", () => {
    assert.deepEqual(parseStringList("Java\nGo\n\nK8s"), ["Java", "Go", "K8s"]);
  });

  test("对象/数组/文本三种形态解出来一致", () => {
    const asArray = '["Go","Java"]';
    const asObject = '{"Go":{"years":4},"Java":{"years":8}}';
    const asText = "Go,Java";
    assert.deepEqual(parseStringList(asArray), parseStringList(asText));
    assert.deepEqual(parseStringList(asObject), parseStringList(asText));
  });
});

describe("2. 不再有第二个解码假设 (源码级回归)", () => {
  const SRC = path.join(PROJECT_ROOT, "src");

  function walk(dir) {
    const out = [];
    for (const name of readdirSync(dir)) {
      const p = path.join(dir, name);
      if (statSync(p).isDirectory()) out.push(...walk(p));
      else if (/\.(ts|tsx)$/.test(name)) out.push(p);
    }
    return out;
  }

  const files = walk(SRC);
  const read = (p) => readFileSync(p, "utf8");

  /**
   * 注释里也会出现 `JSON.parse(c.skills)` 这样的字样 (为了说明"这里原来是怎么错的"),
   * 所以先剥注释再匹配, 否则测试会被自己的注释判红。
   */
  function stripComments(src) {
    return src
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  }

  test("没有裸 JSON.parse(某.skills) —— 这正是搜索接口 500 的原因", () => {
    const bad = files.filter((p) => /JSON\.parse\([a-zA-Z0-9_.]*\.skills\)/.test(stripComments(read(p))));
    assert.deepEqual(
      bad.map((p) => path.relative(PROJECT_ROOT, p)),
      [],
      "skills 列必须走 parseStringList, 直接 JSON.parse 会在逗号串上抛异常"
    );
  });

  test("候选人的技能列不再被 .split(',') 直接切", () => {
    // ImportResumeCard 里的 parsed.skills 是解析器产出的逗号串, 属于已知安全的一种,
    // 其余位置 (详情页等) 读的是库里的原值, 必须走 parseStringList
    const bad = files.filter((p) => {
      const src = stripComments(read(p));
      return /c\.skills\.split\(",\"\)/.test(src) || /candidate\.skills\.split\(",\"\)/.test(src);
    });
    assert.deepEqual(bad.map((p) => path.relative(PROJECT_ROOT, p)), []);
  });

  test("全仓不再有第二份 decodeArr 实现 (第十二轮: 五处副本全部删掉)", () => {
    // 第九轮只统一了 skills, 但 match/score/mcp 各自还留着一个 decodeArr,
    // 继续只认 JSON 数组 —— industryExp 存成对象的行被解成 []、行业经验整体丢失。
    // 第十二轮把这些副本全部删掉, 统一走 parseStringList;
    // 留下的唯一例外是 post-hire-prompts.decodeArr, 它只是转发到 parseStringList。
    const bad = files.filter((p) => {
      const src = stripComments(read(p));
      const defines = /function decodeArr|const decodeArr\s*=/.test(src);
      const forwards = /return parseStringList\(s\)/.test(src);
      return defines && !forwards;
    });
    assert.deepEqual(bad.map((p) => path.relative(PROJECT_ROOT, p)), []);
  });

  test("match/score 的行业经验等列也走统一解码器", () => {
    for (const rel of ["app/api/match/route.ts", "app/api/score/profile/route.ts"]) {
      const src = read(path.join(SRC, rel));
      assert.match(src, /parseStringList\(c\.industryExp\)/, `${rel} 的 industryExp 未统一`);
    }
    const mcp = read(path.join(SRC, "lib/mcp-server.ts"));
    assert.match(mcp, /parseStringList\(candidate\.industryExp\)/);
  });

  test("画像里的多值列不再自己切 (toList 已收敛)", () => {
    const src = stripComments(read(path.join(SRC, "lib/talent-profile.ts")));
    const m = src.match(/function toList[\s\S]*?\n\}/);
    assert.ok(m, "toList 应保留 (被多处调用)");
    assert.match(m[0], /return parseStringList\(v\)/, "toList 应转发到统一解码器");
  });

  test("四个岗位适配/评分接口都走统一解码器", () => {
    for (const rel of [
      "app/api/match/route.ts",
      "app/api/score/profile/route.ts",
      "app/api/offer/advisor/route.ts",
      "app/api/offer-decision/route.ts",
      "app/api/candidates/search/route.ts",
    ]) {
      const src = read(path.join(SRC, rel));
      assert.match(src, /parseStringList\(c\.skills\)/, `${rel} 的 skills 未走统一解码器`);
    }
  });
});

describe("3. numValue: 数值字段归一", () => {
  test("数字原样返回", () => {
    assert.equal(numValue(8), 8);
    assert.equal(numValue(7.5), 7.5);
  });

  test('薪资字符串取上限 ("30-50K" → 50)', () => {
    assert.equal(numValue("30-50K"), 50);
    assert.equal(numValue("30-50K·15薪"), 50);
    assert.equal(numValue("15000-20000"), 20000);
  });

  test("解析不出来给 undefined, 不给 0", () => {
    // 0 会被下游当成"期望薪资 0 万", undefined 才是"没这项信息"
    assert.equal(numValue("面议"), undefined);
    assert.equal(numValue(""), undefined);
    assert.equal(numValue(null), undefined);
    assert.equal(numValue(undefined), undefined);
    assert.equal(numValue("abc"), undefined);
  });

  test("0 本身是合法值, 不能被当成空", () => {
    assert.equal(numValue(0), 0);
  });
});
