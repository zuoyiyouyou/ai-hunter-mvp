// 简历文本可读性闸门 · 回归测试 (2026-11-28)
//
// 锁一份真实事故: 张晓波的 PDF 用了 Type3 子集字体, pdf-parse 抽出来的是字形索引,
// 整份 3013 字没有一个汉字, 却带 421 个控制字符和 `0123456789:;<=>?@ABCDEFGHIJKLMN`
// 这种码点连续递增的串。原来它直接送模型, 白烧 2 次调用(含深思兜底)后拿到空 schema。
//
// 最关键的一条测试是"纯英文简历不能误判" —— 误判的代价比漏判大得多。
//
// 运行: node --test tests/resume-text-quality.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const jiti = getJiti();
const Q = jiti(path.join(PROJECT_ROOT, "src/lib/resume-text-quality.ts"));

// 复制张晓波那份的真实特征: 无汉字 + 控制字符 + 码点连续递增串
const GLYPH_GARBAGE =
  '!"## !"$%&\'(")$!*$*$+$*,-./0123456789:;<=>?@ABCDEF2GHIJKLMN\n' +
  "\x00\x01\x02\x03\x04\x05\x06\x07\x08[\\]^_`abcdefghijklmnopq\n" +
  '!"## !"$%&\'(")$!*$*$+$*\x0b\x0c\x0e\x0f\x10\x11\x12\x13\x14\x15\n'.repeat(12);

const ZH_RESUME = `王卓  男 | 30岁 | 深圳
求职意向：全栈工程师 / AI 应用开发    期望薪资：40-55K
工作经历
2021.03-至今  深信服科技股份有限公司  全栈工程师
  担任安全GPT团队TL，负责 LLM 应用架构设计与落地，基于 RAG + Agent 构建安全问答系统。
教育经历
2013.09-2017.06  西京学院  本科  财务管理`;

const EN_RESUME = `John Smith
Senior Software Engineer | Shenzhen
Experience
2021 - Present  Acme Technologies  Staff Engineer
  Led the migration of the payments platform to a service-oriented architecture.
Education
2010 - 2014  University of Washington  B.S. Computer Science`;

describe("文本可读性闸门", () => {
  test("正常中文简历放行", () => {
    const r = Q.assessResumeText(ZH_RESUME);
    assert.equal(r.ok, true);
    assert.equal(r.issue, null);
  });

  test("纯英文简历必须放行 (误判代价最大: 会把一份好简历直接拒掉)", () => {
    const r = Q.assessResumeText(EN_RESUME.repeat(4));
    assert.equal(r.ok, true, `误判了: ${JSON.stringify(r.stats)}`);
    assert.ok(r.stats.signals.includes("no_cjk"), "应识别出没有中文, 但单独一项不足以判死");
  });

  test("Type3 字形索引乱码判为不可读", () => {
    const r = Q.assessResumeText(GLYPH_GARBAGE);
    assert.equal(r.ok, false);
    assert.equal(r.issue, "unreadable_text_encoding");
    assert.ok(r.stats.signals.includes("control_chars"));
    assert.ok(r.stats.signals.includes("sequential_codepoints"));
  });

  test("空内容判为空", () => {
    assert.equal(Q.assessResumeText("").issue, "empty_content");
    assert.equal(Q.assessResumeText("  \n ").issue, "empty_content");
    assert.equal(Q.assessResumeText(null).issue, "empty_content");
  });

  test("极短文本不做乱码判断 (统计量没意义)", () => {
    const r = Q.assessResumeText("张三 13900000001");
    assert.equal(r.ok, true);
  });

  test("只有一个信号时放行 (至少 2 个独立信号才判死)", () => {
    // 有控制字符, 但汉字正常 —— 比如从某些系统粘贴带进来的 \x01
    const t = ZH_RESUME + "\x01\x02";
    const r = Q.assessResumeText(t.repeat(3));
    assert.equal(r.stats.signals.includes("control_chars") === false || r.ok, true);
  });

  test("码点连续递增检测本身", () => {
    assert.equal(Q.longestSequentialRun("0123456789"), 10);
    assert.equal(Q.longestSequentialRun("abcXYZ"), 3);
    assert.equal(Q.longestSequentialRun("深信服科技有限公司"), 1);
    assert.ok(Q.longestSequentialRun("0123456789:;<=>?@ABCDEFGHIJ") >= 12);
  });

  test("统计串可读 (排障时要能一行贴进工单)", () => {
    const s = Q.formatQualityStats(Q.assessResumeText(ZH_RESUME));
    assert.match(s, /len=\d+/);
    assert.match(s, /cjk=\d+%/);
    assert.match(s, /signals=\[/);
  });
});
