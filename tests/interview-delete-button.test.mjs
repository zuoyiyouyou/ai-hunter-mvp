// 面试卡片「删除」按钮回归测试 (2026-12-31)
//
// 背景 (维护者): 生产候选人有重复面试记录, 界面找不到删除入口 ——
//   后端 DELETE /api/admin/candidates/[id]/interviews/[ivId] 早已存在, 但前端没接.
//   本次在候选人详情页面试卡片 (InterviewSection) 上加「删除」按钮.
//
// 本文件锁:
//   1) InterviewSection 有「删除」按钮 + handleDelete + DELETE 调用 (同一接口, 路径一致);
//   2) 删除前有二次确认 (window.confirm), 删除中禁用按钮;
//   3) 删除成功后从列表移除 + fetchList + router.refresh; 失败显示错误;
//   4) 保留既有「录结果」「下一轮」; 不新增 CSS / 无硬编码色值 / 无 emoji。
//
// 运行: node --test tests/interview-delete-button.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const IV_SECTION = "src/app/advisor/candidates/[id]/InterviewSection.tsx";
const API_ROUTE = "src/app/api/admin/candidates/[id]/interviews/[ivId]/route.ts";

describe("面试卡片 · 删除按钮 (2026-12-31)", () => {
  test("1) 面试卡片有「删除」按钮, 调既有 DELETE 接口", () => {
    const code = stripComments(read(IV_SECTION));
    assert.ok(code.includes("handleDelete"), "应有 handleDelete 处理函数");
    assert.ok(code.includes("删除中...") && code.includes("删除"), "应有删除按钮文案");
    assert.ok(/method:\s*"DELETE"/.test(code), "应发 DELETE 请求");
    assert.ok(/\/api\/admin\/candidates\/\$\{candidateId\}\/interviews\/\$\{iv\.id\}/.test(code), "应调 /api/admin/candidates/[id]/interviews/[ivId] 同一路径");
    assert.ok(code.includes('credentials: "same-origin"'), "带登录态");
  });

  test("2) 删除前二次确认 + 删除中禁用 + 成功后刷新", () => {
    const code = stripComments(read(IV_SECTION));
    assert.ok(/window\.confirm\(/.test(code), "删除前应 window.confirm 二次确认");
    assert.ok(code.includes("确定删除面试"), "确认文案应说明要删的面试");
    assert.ok(code.includes("deletingId"), "应有删除中状态");
    assert.ok(/disabled=\{deletingId === iv\.id\}/.test(code), "删除中按钮禁用");
    assert.ok(code.includes("setList((prev) => prev.filter((x) => x.id !== iv.id))"), "成功后从列表移除");
    assert.ok(code.includes("router.refresh()"), "成功后刷新服务端数据");
    assert.ok(code.includes("删除失败"), "失败应有错误提示");
  });

  test("3) 保留既有功能 + 后端 DELETE 仍在; 规范无硬编码色值/无 emoji", () => {
    const code = stripComments(read(IV_SECTION));
    assert.ok(code.includes("录结果"), "保留「录结果」");
    assert.ok(code.includes("下一轮"), "保留「下一轮」");
    const route = read(API_ROUTE);
    assert.ok(/export async function DELETE/.test(route), "后端 DELETE 接口仍在");
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(read(IV_SECTION)), "不硬编码色值");
    assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(read(IV_SECTION)), "不含 emoji");
    assert.ok(!read(IV_SECTION).includes("style={{"), "不新增内联 style 字面量");
  });
});
