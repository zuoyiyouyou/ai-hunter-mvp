// AI Hunter · 面试时间等日期时间输入整块可点选 (2026-12-24)
// 运行: node --test tests/datetime-picker-click.test.mjs
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");

describe("日期时间输入整块可点开选择器 (2026-12-24)", () => {
  test("1) 公共 helper: showPicker 封装 + 静默降级", () => {
    assert.ok(existsSync(path.join(PROJECT_ROOT, "src/lib/datetime-picker.ts")), "应有 datetime-picker.ts");
    const src = read("src/lib/datetime-picker.ts");
    assert.ok(src.includes("openNativePicker"), "应导出 openNativePicker");
    assert.ok(src.includes("showPicker"), "应调用 showPicker");
    assert.ok(/try\s*\{/.test(src) && /catch/.test(src), "应 try/catch 兜底不报错");
  });

  test("2) 安排面试页: 面试时间输入框 onClick 弹选择器 + 提示文字", () => {
    const src = read("src/app/interview/new/page.tsx");
    assert.ok(src.includes('from "@/lib/datetime-picker"'), "应引入 openNativePicker");
    assert.ok(/type="datetime-local"[\s\S]{0,200}onClick=\{\(e\) => openNativePicker\(e\.currentTarget\)\}/.test(src), "面试时间 input 应 onClick 弹选择器");
    assert.ok(src.includes("点输入框任意位置即可弹出日期时间选择器"), "应有明显提示文案");
  });

  test("3) 批量安排面试与任务截止时间同样整块可点选", () => {
    const batch = read("src/app/advisor/candidates/BatchInterviewButton.tsx");
    assert.ok(batch.includes("openNativePicker"), "批量面试应使用 openNativePicker");
    assert.equal((batch.match(/onClick=\{\(e\) => openNativePicker\(e\.currentTarget\)\}/g) || []).length, 2, "开始/结束两个时间输入都应可点开");
    const tasks = read("src/app/tasks/page.tsx");
    assert.ok(tasks.includes("openNativePicker"), "任务截止时间也整块可点开");
  });
});
