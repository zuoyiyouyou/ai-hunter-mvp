// AI Hunter · LLM Key 健康巡检的「标记与实测不符」判定测试 (2026-12-09)
//
// 背景: 第一版把判定写反了 ——
//   `r.actuallyUsable === !r.isDeadInDb` 判的是「一致」的状态, 反而漏掉真正的不符。
//   生产实测佐证: 报出来的 mismatched 全是「isDead 0→0」空操作,
//   而真正「标记为死但实测可用」的 kRPE 没被抓到 ⇒ 那个 bug 会让巡检形同虚设。
//
// 本测试覆盖全部四种 (标记 × 实测) 组合, 锁死判定方向。

import { test } from "node:test";
import assert from "node:assert/strict";

/** 与 route.ts 里同名的判定 (保持一致) */
function isMismatch(actuallyUsable, isDeadInDb) {
  return actuallyUsable !== !isDeadInDb;
}

test("标记为活( isDead=false) + 实测可用 ⇒ 一致, 不该报不符", () => {
  assert.equal(isMismatch(true, false), false);
});

test("标记为活( isDead=false) + 实测不可用 ⇒ 不符, 必须报出来", () => {
  // 这条最关键: 标记为活但实际挂了 ⇒ 它会留在池里被当成主力 ⇒ 调用直接失败
  assert.equal(isMismatch(false, false), true);
});

test("标记为死( isDead=true) + 实测可用 ⇒ 不符, 必须报出来并复活", () => {
  // 这条同样关键: 标记为死但实际能用 ⇒ 它被踢出池 ⇒ 白白少一把可用 key
  assert.equal(isMismatch(true, true), true);
});

test("标记为死( isDead=true) + 实测不可用 ⇒ 一致, 不该报不符", () => {
  assert.equal(isMismatch(false, true), false);
});

test("四种组合的总计: 恰好 2 种不符", () => {
  const combos = [
    { u: true, d: false },
    { u: false, d: false },
    { u: true, d: true },
    { u: false, d: true },
  ];
  const mismatches = combos.filter((c) => isMismatch(c.u, c.d));
  assert.equal(mismatches.length, 2);
});

test("回归: 旧写法(===)会判错 —— 确认测试能抓住这个方向的错", () => {
  const combos = [
    { u: true, d: false },
    { u: false, d: false },
    { u: true, d: true },
    { u: false, d: true },
  ];
  const old = combos.filter((c) => c.u === !c.d);
  const correct = combos.filter((c) => c.u !== !c.d);
  // 旧写法与正确写法必须给出不同答案 (否则测试没有区分力)
  assert.notDeepEqual(old, correct);
  // 而且旧写法判出的「不符」集合恰好是正确集合的补集
  assert.equal(old.length + correct.length, combos.length);
  for (const c of combos) {
    assert.notEqual(c.u === !c.d, c.u !== !c.d);
  }
});

test("生产实测数据: 只应报出 kRPE 两条 (标记为死但实测可用)", () => {
  // 这组是 2026-12-09 生产巡检的真实输出
  const prodResults = [
    { hint: "iiJA", model: "M3.1-Flash", usable: true, isDead: false },
    { hint: "kRPE", model: "M3.1-Flash", usable: true, isDead: true },
    { hint: "iiJA", model: "M3", usable: true, isDead: false },
    { hint: "kRPE", model: "M3", usable: true, isDead: true },
  ];
  const flagged = prodResults.filter((r) => isMismatch(r.usable, r.isDead));
  assert.equal(flagged.length, 2, "应恰好报出 2 条");
  assert.ok(flagged.every((r) => r.hint === "kRPE"), "报出来的应是 kRPE (标记为死但实测可用)");
});
