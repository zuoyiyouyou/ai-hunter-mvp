// AI Hunter · 候选人布尔检索语法测试 (2026-12-28 品聘借鉴 第 1 项)
// 覆盖: 空格=AND / 逗号=OR / 括号分组 / 大小写不敏感 / 空查询 / 特殊字符容错
// 运行: node --test tests/candidate-search-syntax.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { loadTsModule } from "./_jiti-helper.mjs";

const MOD = "src/lib/candidate-search-syntax.ts";

describe("品聘借鉴 1: 候选人布尔检索语法", () => {
  test("模块可被 jiti 加载并导出解析/匹配函数", async () => {
    const m = await loadTsModule(MOD);
    assert.equal(typeof m.matchesCandidateQuery, "function");
    assert.equal(typeof m.parseCandidateQuery, "function");
    assert.equal(typeof m.buildCandidateSearchHaystack, "function");
  });

  test("空格 = AND", async () => {
    const { matchesCandidateQuery } = await loadTsModule(MOD);
    const fields = ["张三", "Java 架构师", "字节跳动", "北京"];
    assert.equal(matchesCandidateQuery("北京 java", fields), true);
    assert.equal(matchesCandidateQuery("上海 java", fields), false);
    assert.equal(matchesCandidateQuery("北京 字节 架构师", fields), true);
  });

  test("逗号 = OR (同类型字段)", async () => {
    const { matchesCandidateQuery } = await loadTsModule(MOD);
    const sh = ["李四", "前端工程师", "字节跳动", "上海"];
    assert.equal(matchesCandidateQuery("上海,北京", sh), true);
    assert.equal(matchesCandidateQuery("广州,深圳", sh), false);
  });

  test("括号分组 + 与外部字段 AND", async () => {
    const { matchesCandidateQuery } = await loadTsModule(MOD);
    const sh = ["王五", "后端开发", "阿里巴巴", "北京"];
    assert.equal(matchesCandidateQuery("(上海,北京) 后端", sh), true);
    assert.equal(matchesCandidateQuery("(上海,北京) 前端", sh), false);
    assert.equal(matchesCandidateQuery("(广州,深圳) 后端", sh), false);
  });

  test("大小写不敏感", async () => {
    const { matchesCandidateQuery } = await loadTsModule(MOD);
    const fields = ["赵六", "Senior Java Engineer", "Google", "深圳"];
    assert.equal(matchesCandidateQuery("JAVA", fields), true);
    assert.equal(matchesCandidateQuery("google", fields), true);
  });

  test("空查询 / 仅空白 一律匹配", async () => {
    const { matchesCandidateQuery } = await loadTsModule(MOD);
    assert.equal(matchesCandidateQuery("", ["张三"]), true);
    assert.equal(matchesCandidateQuery("   ", ["张三"]), true);
  });

  test("字段为空值时不崩溃", async () => {
    const { matchesCandidateQuery } = await loadTsModule(MOD);
    assert.equal(matchesCandidateQuery("java", [null, undefined, "", "Java"]), true);
    assert.equal(matchesCandidateQuery("java", [null, undefined, ""]), false);
  });
});
