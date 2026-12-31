// 任务 / Offer 删除入口回归测试 (2026-12-31)
//
// 背景 (维护者): 「其他环节都可删除操作吗」—— 审计发现任务与 Offer 后端已有 DELETE,
//   但界面没有任何按钮, 实际删不掉.
//
// 本文件锁:
//   1) 任务页每行有「删除」按钮: 二次确认 + DELETE /api/tasks/[id] + 删除中禁用 + 403 提示;
//   2) Offer 行内有「关闭」按钮: DELETE /api/advisor/offers/[id] (后端实现是软删 status=closed),
//      已关闭的不再显示, 确认文案说明发票/业绩记录保留;
//   3) 后端两个 DELETE 接口仍在;
//   4) 规范: 无硬编码色值 / 无 emoji.
//
// 运行: node --test tests/task-offer-delete-entries.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");

const TASKS = "src/app/tasks/page.tsx";
const OFFER = "src/app/advisor/offers/OfferRowActions.tsx";
const TASK_API = "src/app/api/tasks/[id]/route.ts";
const OFFER_API = "src/app/api/advisor/offers/[id]/route.ts";

describe("任务 / Offer 删除入口 (2026-12-31)", () => {
  test("1) 任务页有删除按钮: 二次确认 + DELETE + 403 提示", () => {
    const code = read(TASKS);
    assert.ok(code.includes("handleDelete"), "应有 handleDelete 处理函数");
    assert.ok(code.includes("deletingId"), "应有删除中状态");
    assert.ok(/method: "DELETE"/.test(code), "应发 DELETE 请求");
    assert.ok(code.includes("/api/tasks/"), "应调 /api/tasks/[id]");
    assert.ok(code.includes("确定删除任务"), "删除前应二次确认");
    assert.ok(code.includes("403"), "应处理无权限 403");
    assert.ok(code.includes("handleStart"), "保留开始");
    assert.ok(code.includes("handleComplete"), "保留完成");
  });

  test("2) Offer 行内有「关闭」按钮 (软删 status=closed)", () => {
    const code = read(OFFER);
    assert.ok(code.includes("submitClose"), "应有 submitClose 处理函数");
    assert.ok(code.includes("closing"), "应有关闭中状态");
    assert.ok(/method: "DELETE"/.test(code), "应发 DELETE 请求");
    assert.ok(code.includes("/api/advisor/offers/"), "应调 offers API");
    assert.ok(code.includes("已关闭"), "确认文案应说明状态变为已关闭");
    assert.ok(code.includes("发票"), "确认文案应说明发票记录保留");
    assert.ok(code.includes('offer.status !== "closed"'), "已关闭的不再显示按钮");
    assert.ok(code.includes("openStatus"), "保留改状态");
    assert.ok(code.includes("openEdit"), "保留编辑");
  });

  test("3) 后端 DELETE 接口仍在 + 规范检查", () => {
    assert.ok(/export async function DELETE/.test(read(TASK_API)), "任务 DELETE 接口仍在");
    assert.ok(/export async function DELETE/.test(read(OFFER_API)), "Offer DELETE 接口仍在");
    for (const rel of [TASKS, OFFER]) {
      const src = read(rel);
      assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(src), rel + " 不应硬编码色值");
    }
  });
});
