// 城市兜底抽取 · 回归测试 (2026-11-29)
//
// 背景: 公共池地区筛选修好后发现库里 74% 的人没有城市字段。核对 48 份真实简历后确认,
// 其中 6 份原文里「期望城市: 深圳」写得清清楚楚, 只是模型没填进 location。
//
// 这个兜底最容易犯的错是"扫全文找城市": 简历里「深圳市某某科技有限公司」「项目在武汉」
// 遍地都是, 扫出来的是公司地址和项目地址, 不是本人所在地。所以规则只认标签。
//
// 测试重点在**反例**: 宁可返回 null, 也不要返回一个错的城市。

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const jiti = getJiti();
const P = jiti(path.join(PROJECT_ROOT, "src/lib/resume-postprocess.ts"));

describe("normalizeCity 城市归一", () => {
  test("省+市 收敛成市名", () => {
    assert.equal(P.normalizeCity("广东省深圳市"), "深圳");
    assert.equal(P.normalizeCity("浙江省杭州市西湖区"), "杭州");
  });

  test("去掉「市」后缀", () => {
    assert.equal(P.normalizeCity("深圳市"), "深圳");
    assert.equal(P.normalizeCity("武汉市"), "武汉");
  });

  test("多选时取第一个 (期望地优先)", () => {
    assert.equal(P.normalizeCity("北京/深圳"), "北京");
    assert.equal(P.normalizeCity("上海、杭州"), "上海");
  });

  test("不在词表但带「市」的小城市也能认", () => {
    assert.equal(P.normalizeCity("信阳市"), "信阳");
  });

  test("空值 / 乱值返回 null", () => {
    assert.equal(P.normalizeCity(""), null);
    assert.equal(P.normalizeCity(null), null);
    assert.equal(P.normalizeCity("面议"), null);
    assert.equal(P.normalizeCity("12345"), null);
  });
});

describe("locationFromResumeText 只认标签", () => {
  test("期望城市", () => {
    const t = "8年工作经验 | 求职意向：架构师 | 期望薪资：35-50K | 期望城市：深圳\n工作经历...";
    assert.equal(P.locationFromResumeText(t), "深圳");
  });

  test("所在地 / 现居地", () => {
    assert.equal(P.locationFromResumeText("目前状态：在职\n所在地点：广州\n"), "广州");
    assert.equal(P.locationFromResumeText("现居地：杭州市西湖区"), "杭州");
  });

  test("户口居住地这种变体也能命中", () => {
    assert.equal(P.locationFromResumeText("户口居住地：广东省深圳市\n婚姻状态：已婚"), "深圳");
  });

  test("标签值为空时不能猜", () => {
    const t = "学历：本科（软件工程）|院校：西安工业大学|现居地：\n工作经历：深圳市某某科技有限公司";
    assert.equal(P.locationFromResumeText(t), null, "标签空值 + 正文有城市, 也不该猜");
  });

  test("关键反例: 只有公司名带城市时不能返回该城市", () => {
    const t = "工作经历\n2015.06-2018.06 深圳市窝友之家科技有限公司 技术总监\n负责团队管理";
    assert.equal(P.locationFromResumeText(t), null);
  });

  test("关键反例: 只有项目地点时不能返回该城市", () => {
    const t = "项目经历\n2020 年 武汉智慧城市项目 架构师\n负责整体架构设计与落地";
    assert.equal(P.locationFromResumeText(t), null);
  });

  test("文本过短直接放弃", () => {
    assert.equal(P.locationFromResumeText("期望城市：深圳"), null);
  });

  test("小城市也能抽 (词表外)", () => {
    const t = "15年工作经验 | 求职意向：架构师 | 期望城市：洛阳\n工作经历……";
    assert.equal(P.locationFromResumeText(t), "洛阳");
  });
});
