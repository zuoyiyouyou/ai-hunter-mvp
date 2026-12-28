// 公司层级识别 · 回归测试 (2026-12-01 第六十一轮)
//
// 改的是「不知道」和「知道但一般」的区分。
//
// 原实现: `tier = t1 ? "T1" : t2 ? "T2" : "T3"` —— 不在白名单里的公司一律 58 分 (一般企业)。
// 第 4 批 60 份简历实测 42 份被判 T3, 其中包含万兴科技 (A 股上市)、民生证券 (持牌券商)。
// 白名单只有约 100 家, A 股上市公司 5000+, 所以「未收录」是必然, 不是异常。
//
// 现在: 白名单/持牌机构/外包三类才判分, 其余记缺失 (score = null)。
//
// 运行: node --test tests/company-tier.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const jiti = getJiti();
const { companyTierOf } = jiti(path.join(PROJECT_ROOT, "src/lib/company-tier.ts"));

describe("白名单命中照常判分", () => {
  test("一线平台 → T1, 且满分不超 94", () => {
    const r = companyTierOf(["腾讯"]);
    assert.equal(r.tier, "T1");
    assert.ok(r.score >= 88 && r.score <= 94, `T1 得分 ${r.score} 越界`);
  });

  test("知名中大型 → T2", () => {
    const r = companyTierOf(["中兴通讯股份有限公司"]);
    assert.equal(r.tier, "T2");
    assert.ok(r.score >= 76 && r.score <= 82);
  });

  test("一段大厂 + 一段小公司, 按最好的一段定档, 但小公司不计入强平台占比", () => {
    const r = companyTierOf(["字节跳动", "深圳某某某科技有限公司"]);
    assert.equal(r.tier, "T1");
    assert.equal(r.strongCount, 1);
    assert.equal(r.totalCount, 2);
  });
});

describe("未收录的雇主不再冒充「一般企业」", () => {
  test("完全认不出的公司 → score 为 null, 不是 58", () => {
    const r = companyTierOf(["深圳某某某科技有限公司"]);
    assert.equal(r.score, null, "未收录雇主不应给出分数");
    assert.equal(r.tier, "T4");
    assert.match(r.evidence, /未收录/);
  });

  test("上市公司但不在名单里 → 仍然记缺失 (宁可缺一项, 不给假判断)", () => {
    const r = companyTierOf(["万兴科技股份有限公司"]);
    assert.equal(r.score, null);
    assert.match(r.evidence, /未收录/);
  });

  test("证据里说明「不做判断」而不是「一般企业」", () => {
    const r = companyTierOf(["某某贸易有限公司"]);
    assert.doesNotMatch(r.evidence, /一般企业/);
    assert.match(r.evidence, /不做判断/);
  });

  test("没有公司名 → 返回 null", () => {
    assert.equal(companyTierOf([]), null);
    assert.equal(companyTierOf(["", " "]), null);
  });
});

describe("持牌金融机构按结构信号识别", () => {
  for (const [name, why] of [
    ["民生证券股份有限公司", "券商"],
    ["招商证券", "券商"],
    ["中国人寿保险股份有限公司", "保险"],
    ["中国工商银行深圳分行", "银行"],
    ["某某基金管理有限公司", "公募基金"],
  ]) {
    test(`${name} (${why}) → T2`, () => {
      const r = companyTierOf([name]);
      assert.equal(r.tier, "T2", `${name} 应识别为持牌金融机构`);
      assert.ok(r.score !== null && r.score >= 76);
    });
  }

  test("「资产管理」不当作持牌信号 —— 小私募也这么叫, 收了会误判", () => {
    const r = companyTierOf(["某某资产管理有限公司"]);
    assert.equal(r.score, null);
  });
});

describe("外包/人力服务商", () => {
  test("全是外包 → T3, 且是有分数的一般企业档 (已知分类, 不是无知)", () => {
    const r = companyTierOf(["中软国际", "博彦科技"]);
    assert.equal(r.tier, "T3");
    assert.equal(typeof r.score, "number");
    assert.ok(r.score <= 58);
  });

  test("外包公司驻场大厂, 不按客户的大厂层级算", () => {
    const r = companyTierOf(["中软国际"]);
    assert.notEqual(r.tier, "T1");
    assert.notEqual(r.tier, "T2");
  });
});
