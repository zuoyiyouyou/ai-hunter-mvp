// 简历解析输出预算 · P0 回归 (2026-11-28)
//
// 锁住一次真实事故: MiniMax-M3 会把输出 token 先花在 <think> 上,
// 原来固定 max_tokens=6000, 一份 7244 字的简历 reasoning_tokens 就近 4000,
// finish_reason=length, 正文一个字都没输出; think 被剥掉后返回空串,
// 上游当成"解析失败" → 空 schema 入库, 而且不报错。
//
// 所以这里锁三件事:
//   1. 输出预算不得低于 16000 (有人调小就会重现事故)
//   2. 空正文必须能被单独识别 (它跟"答非所问"是两种故障, 处置方式不同)
//   3. 空正文的失败原因必须有固定标记, 便于日志与统计区分
//
// 运行: node --test tests/resume-parse-budget.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const jiti = getJiti();
const B = jiti(path.join(PROJECT_ROOT, "src/lib/resume-parse-budget.ts"));

describe("简历解析输出预算", () => {
  test("快模式预算不得低于 8000 (关推理后正文约 2-4k token)", () => {
    assert.ok(
      B.RESUME_PARSE_MAX_TOKENS >= 8000,
      `当前 ${B.RESUME_PARSE_MAX_TOKENS}`
    );
  });

  test("深思兜底预算不得低于 24000 (16000 实测仍会被推理吃干并截断 JSON)", () => {
    assert.ok(
      B.RESUME_PARSE_THINK_MAX_TOKENS >= 24000,
      `当前 ${B.RESUME_PARSE_THINK_MAX_TOKENS}, 实测 16000 时 9261 字简历正文只吐出 788 字符就被截断`
    );
  });

  test("空正文与纯空白都判为推理吃满", () => {
    assert.equal(B.isReasoningExhausted(""), true);
    assert.equal(B.isReasoningExhausted("   \n\t "), true);
    assert.equal(B.isReasoningExhausted(null), true);
    assert.equal(B.isReasoningExhausted(undefined), true);
  });

  test("有正文时不判为推理吃满 (不能把正常返回误判成故障)", () => {
    assert.equal(B.isReasoningExhausted("{}"), false);
    assert.equal(B.isReasoningExhausted('{"name":"张三"}'), false);
    assert.equal(B.isReasoningExhausted("  {}  "), false);
  });

  test("失败原因标记是固定字符串 (日志与统计按它聚合)", () => {
    assert.equal(B.REASONING_EXHAUSTED_REASON, "empty_completion_reasoning_exhausted");
  });
});

describe("简历输入截断 (事故: 教育经历被切掉)", () => {
  test("短文本原样返回", () => {
    const t = "张三\n本科 清华大学\n工作经历: 某公司 2020-2023";
    assert.equal(B.clipResumeText(t), t);
  });

  test("超长文本必须同时保留开头与结尾 (教育常在尾部)", () => {
    const head = "开头标记-姓名与求职意向";
    const tail = "结尾标记-西京学院 本科 财务管理 2013-2017";
    const filler = "工作经历描述。".repeat(4000); // 约 2.8 万字
    const out = B.clipResumeText(head + filler + tail);
    assert.ok(out.includes(head), "开头必须保留");
    assert.ok(out.includes(tail), "结尾必须保留 —— 这正是原实现丢失教育经历的原因");
    assert.ok(out.includes("中间省略"), "应有省略标记, 让模型知道信息不全");
  });

  test("截断后长度不超过上限 (允许省略标记的少量开销)", () => {
    const out = B.clipResumeText("甲".repeat(50000));
    assert.ok(
      out.length <= B.RESUME_INPUT_MAX_CHARS + 60,
      `实际 ${out.length}, 上限 ${B.RESUME_INPUT_MAX_CHARS}`
    );
  });

  test("PDF 水印串被清掉, 正文不受影响", () => {
    const watermark = "86c164cfa7e0ac5f1XR73t60FlVWy4i9Uv6YWOKqnfbRNxBq3A~~";
    const t = `姓名 王卓\n${watermark}\n${watermark}\n工作经历: 深信服 2021-2025`;
    const out = B.clipResumeText(t);
    assert.ok(!out.includes("86c164cfa7e0ac"), "水印串必须删除");
    assert.ok(out.includes("王卓") && out.includes("深信服"), "正文必须保留");
  });

  test("连续重复行折叠, 不连续的不折叠", () => {
    const t = "A公司\nA公司\nA公司\nB公司\nA公司";
    assert.equal(B.clipResumeText(t), "A公司\nB公司\nA公司");
  });
});
