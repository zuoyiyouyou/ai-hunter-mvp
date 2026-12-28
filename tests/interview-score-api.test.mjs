// 面试分项评分 · 入参校验回归测试 (2026-11-30)
//
// 为什么测纯函数而不是起 HTTP server 测路由:
//   路由层几乎没逻辑 (鉴权 + 调校验 + 落库), 真正会出错的判定全在
//   src/lib/interview-score.ts 里。起 server 只能覆盖"某个路径返回了 400",
//   却测不到"85.5 会被拒"这种细节; 而且起 server 要连 dev.db, 有污染真实数据的风险。
//   所以这里直接加载 TS 纯函数 (走项目既有的 jiti helper) 做断言。
//
// 运行: node --test tests/interview-score-api.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const jiti = getJiti();
const { validateInterviewScoreInput } = jiti(
  path.join(PROJECT_ROOT, "src/lib/interview-score.ts")
);

/** 一份最小合法入参 (后面各用例只改关心的字段) */
function base(over = {}) {
  return { collaboration: 80, note: "跨部门推进, 冲突中能给出方案", ...over };
}

describe("validateInterviewScoreInput · 分数越界 / 非法", () => {
  test("100 与 0 是合法边界", () => {
    const r = validateInterviewScoreInput(base({ collaboration: 0, cultureFit: 100 }));
    assert.equal(r.ok, true);
    assert.equal(r.value.collaboration, 0);
    assert.equal(r.value.cultureFit, 100);
  });

  test("101 / -1 越界被拒, 且 error.field 指向具体那项", () => {
    const hi = validateInterviewScoreInput(base({ collaboration: 101 }));
    assert.equal(hi.ok, false);
    assert.equal(hi.field, "collaboration");

    const lo = validateInterviewScoreInput(base({ resilience: -1 }));
    assert.equal(lo.ok, false);
    assert.equal(lo.field, "resilience");
  });

  test("非整数 (85.5) 被拒: 半分会破坏与画像同量纲的前提", () => {
    const r = validateInterviewScoreInput(base({ innovation: 85.5 }));
    assert.equal(r.ok, false);
    assert.equal(r.field, "innovation");
  });

  test("非数字类型被拒 (对象 / 布尔)", () => {
    assert.equal(validateInterviewScoreInput(base({ collaboration: {} })).ok, false);
    assert.equal(validateInterviewScoreInput(base({ collaboration: true })).ok, false);
  });
});

describe("validateInterviewScoreInput · 空值处理", () => {
  test("四项全空 → 400 (没有任何证据价值)", () => {
    const r = validateInterviewScoreInput({
      collaboration: null,
      resilience: null,
      innovation: null,
      cultureFit: null,
      note: "只聊了经历, 没打分",
    });
    assert.equal(r.ok, false);
    assert.equal(r.field, "scores");
    assert.match(r.message, /至少/);
  });

  test("四项都不传 (undefined) 也按全空处理", () => {
    const r = validateInterviewScoreInput({ note: "空" });
    assert.equal(r.ok, false);
  });

  test("留空字符串等同于 null (HTML number input 清空后的实际形态)", () => {
    const r = validateInterviewScoreInput({
      collaboration: "85",
      resilience: "",
      innovation: null,
      cultureFit: undefined,
      note: "只评了协作",
    });
    assert.equal(r.ok, true);
    assert.equal(r.value.collaboration, 85);
    assert.equal(r.value.resilience, null);
    assert.equal(r.value.innovation, null);
    assert.equal(r.value.cultureFit, null);
  });

  test("部分为空是允许的 (一轮面试不一定评全四项)", () => {
    const r = validateInterviewScoreInput({ collaboration: 90, cultureFit: 70, note: "技术面只评协作" });
    assert.equal(r.ok, true);
    assert.equal(r.value.collaboration, 90);
    assert.equal(r.value.resilience, null);
    assert.equal(r.value.innovation, null);
    assert.equal(r.value.cultureFit, 70);
  });
});

describe("validateInterviewScoreInput · 正常入参", () => {
  test("四项齐全 + 全字段 → 干净值完整, 缺省 round 归 1", () => {
    const r = validateInterviewScoreInput({
      collaboration: 88,
      resilience: 76,
      innovation: 91,
      cultureFit: 80,
      interviewer: "  张三  ",
      note: "  四轮面试汇总  ",
      projectId: "proj-1",
      interviewedAt: "2026-11-30T02:00:00.000Z",
    });
    assert.equal(r.ok, true);
    assert.equal(r.value.collaboration, 88);
    assert.equal(r.value.resilience, 76);
    assert.equal(r.value.innovation, 91);
    assert.equal(r.value.cultureFit, 80);
    assert.equal(r.value.round, 1);
    // 前后空白被裁掉, 避免同一个面试官在库里有两种写法
    assert.equal(r.value.interviewer, "张三");
    assert.equal(r.value.note, "四轮面试汇总");
    assert.equal(r.value.projectId, "proj-1");
    assert.ok(r.value.interviewedAt instanceof Date);
  });

  test("数字字符串 (如 \"85\") 被接受, 兼容 form / 外部调用方", () => {
    const r = validateInterviewScoreInput(base({ collaboration: "85" }));
    assert.equal(r.ok, true);
    assert.equal(r.value.collaboration, 85);
  });

  test("轮次非法 (0 / -2 / 1.5) 被拒", () => {
    for (const bad of [0, -2, 1.5]) {
      const r = validateInterviewScoreInput(base({ round: bad }));
      assert.equal(r.ok, false, `round=${bad} 应被拒`);
      assert.equal(r.field, "round");
    }
  });

  test("面试时间不合法被拒 (排序会静默错乱)", () => {
    const r = validateInterviewScoreInput(base({ interviewedAt: "不是时间" }));
    assert.equal(r.ok, false);
    assert.equal(r.field, "interviewedAt");
  });

  test("note 必填: 空 / 纯空格 / 不传都拒 (measured 0.95 必须有理由支撑)", () => {
    for (const note of [undefined, "", "   "]) {
      const r = validateInterviewScoreInput({ collaboration: 80, note });
      assert.equal(r.ok, false, `note=${JSON.stringify(note)} 应被拒`);
      assert.equal(r.field, "note");
    }
  });
});

describe("decideOnDuplicateRound · 一人一轮只留一条 (第三十七轮)", () => {
  const { decideOnDuplicateRound } = jiti(path.join(PROJECT_ROOT, "src/lib/interview-score.ts"));

  test("没有同轮记录 → 新建", () => {
    assert.deepEqual(decideOnDuplicateRound(null, 1, false), { action: "create" });
    // 即使传了 overwrite 也是新建 —— 没东西可覆盖
    assert.deepEqual(decideOnDuplicateRound(null, 3, true), { action: "create" });
  });

  test("已有同轮记录且未要求覆盖 → 冲突 (默认不丢数据)", () => {
    const d = decideOnDuplicateRound({ id: "sc1", interviewer: "李婷" }, 2, false);
    assert.equal(d.action, "conflict");
    assert.match(d.message, /第 2 轮/);
    assert.match(d.message, /李婷/);
    assert.match(d.message, /确认覆盖/);
  });

  test("已有同轮记录且明确要求覆盖 → 更新原记录", () => {
    const d = decideOnDuplicateRound({ id: "sc1", interviewer: null }, 2, true);
    assert.deepEqual(d, { action: "overwrite", id: "sc1" });
  });

  test("同一轮判定与轮次号无关 (第 1 轮和第 5 轮同一套规则)", () => {
    for (const r of [1, 2, 5]) {
      assert.equal(decideOnDuplicateRound({ id: `sc${r}` }, r, false).action, "conflict");
      assert.equal(decideOnDuplicateRound({ id: `sc${r}` }, r, true).id, `sc${r}`);
    }
  });
});
