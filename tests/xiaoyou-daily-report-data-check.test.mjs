// 日报「有没有数据」判定 · 回归测试 (2026-11-29, 修交接说明 §11 P0-1)
//
// 这条判定原来写在两处且不一致:
//   core  : 6 项业务指标 + 团队总览
//   route : 只算 6 项业务指标, 漏了团队总览
// 后果: boss/admin 的日子, 团队明明有人有项目, core 会正常生成报告, route 却记 hasData=false,
//       汇总 summary.withData 少报 —— 对外数字偏低。
//
// 测试要钉住三件事:
//   1. 团队总览必须参与判定 (这是 P0-1 的根因, 单独一条)
//   2. 6 项业务指标各自都能单独触发"有数据"
//   3. 空/缺字段/NaN 不能误判成"有数据"

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const jiti = getJiti();
const M = jiti(path.join(PROJECT_ROOT, "src/lib/xiaoyou/daily-report-data-check.ts"));
const has = M.reportHasData;

const EMPTY = {
  myProjects: { totalProjects: 0 },
  candidateDynamics: { added: 0, updated: 0, communicated: 0 },
  todos: { stalledFollowups: 0, pendingReplies: 0 },
  teamOverview: null,
};

describe("日报数据判定 reportHasData", () => {
  test("全空 → false", () => {
    assert.equal(has(EMPTY), false);
  });

  test("团队总览有人 → true (P0-1 的根因: 漏了这一项就会少报)", () => {
    assert.equal(has({ ...EMPTY, teamOverview: { members: [{ id: "u-1" }] } }), true);
  });

  test("团队总览成员为空数组 → 仍然是 false", () => {
    assert.equal(has({ ...EMPTY, teamOverview: { members: [] } }), false);
  });

  test("6 项业务指标各自都能单独触发", () => {
    const cases = [
      { myProjects: { totalProjects: 1 } },
      { candidateDynamics: { added: 1 } },
      { candidateDynamics: { updated: 1 } },
      { candidateDynamics: { communicated: 1 } },
      { todos: { stalledFollowups: 1 } },
      { todos: { pendingReplies: 1 } },
    ];
    for (const patch of cases) {
      assert.equal(has({ ...EMPTY, ...patch }), true, `未触发: ${JSON.stringify(patch)}`);
    }
  });

  test("null / undefined / 缺字段 → false, 不抛错", () => {
    assert.equal(has(null), false);
    assert.equal(has(undefined), false);
    assert.equal(has({}), false);
    assert.equal(has({ myProjects: null, candidateDynamics: null, todos: null, teamOverview: null }), false);
  });

  test("NaN / 非数字不能被当成有数据", () => {
    assert.equal(has({ ...EMPTY, myProjects: { totalProjects: NaN } }), false);
    assert.equal(has({ ...EMPTY, candidateDynamics: { added: "abc" } }), false);
  });

  test("dailyReportHasData 与 reportHasData 口径一致 (同一份报告不能两个结论)", () => {
    const report = { ...EMPTY, teamOverview: { members: [{ id: "u-9" }] } };
    assert.equal(M.dailyReportHasData(report), true);
    assert.equal(M.reportHasData(report), true);
    assert.equal(M.dailyReportHasData(null), false);
  });
});
