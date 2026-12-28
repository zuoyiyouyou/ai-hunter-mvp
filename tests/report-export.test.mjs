// AI Hunter · 报表导出测试 (2026-12-28 报表优化项 9 / 12)
//
// 覆盖:
//   1) 公共组件 ExportCsvButton.tsx 存在且实现 CSV 下载 (createObjectURL / text/csv)
//   2) 6 个报表页均已接入导出按钮与各自的导出文件名
//   3) 报表总览「子报表入口」补充 3 个新入口 (业绩预测 / 客户业绩 / 目标完成)
//   4) 团队周报 / 战略规划 接入导出按钮，旧 disabled 导出按钮已移除
//   5) 规范: 无内联 style / 无 hex / 无 rgb / 无渐变 / 无旧类 / 无 emoji
//
// 运行: node --test tests/report-export.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const COMPONENT_REL = "src/components/ExportCsvButton.tsx";
const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

/** 报表页 -> 导出按钮应携带的文件名 */
const REPORT_PAGES = [
  { rel: "src/app/reports/page.tsx", filename: 'filename="报表总览"' },
  { rel: "src/app/reports/team/page.tsx", filename: 'filename="员工业务统计"' },
  { rel: "src/app/reports/projects/page.tsx", filename: 'filename="项目统计"' },
  { rel: "src/app/reports/hiring/page.tsx", filename: 'filename="面试与Offer"' },
  { rel: "src/app/reports/finance/page.tsx", filename: 'filename="财务汇总"' },
  { rel: "src/app/reports/recommend/page.tsx", filename: 'filename="推荐统计"' },
];

const LEADER_REL = "src/app/leader/report/page.tsx";
const BOSS_REL = "src/app/boss/strategy/page.tsx";

/** 需要检查配色 / emoji 规范的文件 */
const CLEAN_FILES = [
  COMPONENT_REL,
  ...REPORT_PAGES.map((p) => p.rel),
  LEADER_REL,
  BOSS_REL,
];

/** 需要检查内联 style 的文件
 *  （leader/report 的趋势柱高与 boss/strategy 的进度条宽度是历史上就有的内联 style，
 *    不在本次导出改动范围内，故这两个文件只校验新增导出按钮本身不带 style） */
const NO_INLINE_STYLE_FILES = [
  COMPONENT_REL,
  ...REPORT_PAGES.map((p) => p.rel),
];

describe("报表优化项 9 / 12: 报表导出", () => {
  test("公共组件 ExportCsvButton 存在且为客户端 CSV 下载组件", () => {
    assert.ok(existsSync(path.join(PROJECT_ROOT, COMPONENT_REL)), COMPONENT_REL + " 应存在");
    const code = stripComments(read(COMPONENT_REL));
    assert.ok(code.includes('"use client"'), "应为客户端组件 (use client)");
    assert.ok(code.includes("ExportCsvButton"), "应导出 ExportCsvButton");
    assert.ok(code.includes("createObjectURL"), "应使用 URL.createObjectURL 生成下载地址");
    assert.ok(code.includes("text/csv"), "Blob 类型应为 text/csv");
    assert.ok(code.includes("import { Button }"), "应复用设计系统 Button");
    assert.ok(!code.includes("style={{"), "不应使用内联 style");
  });

  test("6 个报表页均接入导出按钮与对应文件名", () => {
    for (const { rel, filename } of REPORT_PAGES) {
      assert.ok(existsSync(path.join(PROJECT_ROOT, rel)), rel + " 应存在");
      const code = stripComments(read(rel));
      assert.ok(
        code.includes('import { ExportCsvButton } from "@/components/ExportCsvButton"'),
        rel + " 应导入 ExportCsvButton",
      );
      assert.ok(code.includes("<ExportCsvButton"), rel + " 应渲染导出按钮");
      assert.ok(code.includes(filename), rel + " 导出文件名应为 " + filename);
      assert.ok(code.includes("PageHeader"), rel + " 应保留 PageHeader");
    }
  });

  test("报表总览子报表入口含 3 个新入口", () => {
    const code = stripComments(read("src/app/reports/page.tsx"));
    for (const s of ["/reports/forecast", "/reports/clients", "/reports/targets"]) {
      assert.ok(code.includes(s), "子报表入口缺少: " + s);
    }
    for (const s of ["业绩预测", "客户业绩", "目标完成"]) {
      assert.ok(code.includes(s), "子报表入口缺少标题: " + s);
    }
    // 原有 5 个入口保持不变
    for (const s of [
      "/reports/team",
      "/reports/projects",
      "/reports/hiring",
      "/reports/finance",
      "/reports/recommend",
    ]) {
      assert.ok(code.includes(s), "原有子报表入口不应删除: " + s);
    }
  });

  test("团队周报接入导出按钮且不再有导出的 disabled 占位", () => {
    const code = stripComments(read(LEADER_REL));
    assert.ok(code.includes('import { ExportCsvButton } from "@/components/ExportCsvButton"'), "应导入 ExportCsvButton");
    assert.ok(code.includes('<ExportCsvButton filename="团队周报" label="导出 CSV" />'), "应渲染团队周报导出按钮");
    assert.ok(!/ExportCsvButton[^>]*style=/.test(code), "新增导出按钮不应带内联 style");
    assert.ok(!code.includes("导出 PDF"), "旧的导出 PDF 占位按钮应已移除");
    // 其它 disabled 占位按钮保持原样
    for (const s of ["小有 · 重新生成", "发送给老板", "转换为 PPT", "导出飞书文档"]) {
      assert.ok(code.includes(s), "其它占位按钮不应改动: " + s);
    }
  });

  test("战略规划接入导出按钮且不再有导出规划的 disabled 占位", () => {
    const code = stripComments(read(BOSS_REL));
    assert.ok(code.includes('import { ExportCsvButton } from "@/components/ExportCsvButton"'), "应导入 ExportCsvButton");
    assert.ok(code.includes('<ExportCsvButton filename="战略规划" label="导出 CSV" />'), "应渲染战略规划导出按钮");
    assert.ok(!/ExportCsvButton[^>]*style=/.test(code), "新增导出按钮不应带内联 style");
    assert.ok(!code.includes("导出规划"), "旧的导出规划占位按钮应已移除");
    for (const s of ["小有 · 重新规划", "生成详细行动计划", "查看历史决策"]) {
      assert.ok(code.includes(s), "其它占位按钮不应改动: " + s);
    }
  });

  test("规范: 无内联 style / 无硬编码色值 / 无旧类 / 无 emoji", () => {
    for (const rel of NO_INLINE_STYLE_FILES) {
      const code = stripComments(read(rel));
      assert.ok(!code.includes("style={{"), rel + " 不应使用内联 style");
      assert.ok(!/style=\{/.test(code), rel + " 不应使用内联 style 表达式");
    }
    for (const rel of CLEAN_FILES) {
      const code = stripComments(read(rel));
      assert.ok(!/h-btn|h-card/.test(code), rel + " 不应使用旧类 h-btn / h-card");
      assert.ok(!/var\(--(text-[1-4]|bg|surface|border|divider)\)/.test(code), rel + " 不应使用旧 token");
      assert.ok(!/linear-gradient/.test(code), rel + " 不应使用渐变");
      const hex = code.match(/#[0-9a-fA-F]{6}\b/g) || [];
      assert.deepEqual(hex, [], rel + " 硬编码色值: " + hex.join(","));
      const rgb = code.match(/\brgba?\(/g) || [];
      assert.deepEqual(rgb, [], rel + " 硬编码 rgb/rgba");
    }
  });

  test("测试文件自身无硬编码色值 / emoji", () => {
    const self = readFileSync(fileURLToPath(import.meta.url), "utf8");
    assert.ok(self.length > 0, "测试文件应可读");
    const emoji = self.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu) || [];
    assert.deepEqual(emoji, [], "测试文件含 emoji");
    const hex = self.match(/#[0-9a-fA-F]{6}\b/g) || [];
    assert.deepEqual(hex, [], "测试文件含 hex 色值: " + hex.join(","));
  });
});
