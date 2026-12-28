// 简历解析结果后处理 · 回归测试 (2026-11-28)
//
// 锁两次真实事故:
//   1. 孙源: 模型返回 18 个字段有值, 只因姓名没抽出来, 整份结果被判无效 → 候选人空入库。
//   2. currentCompany 判错 6/46, 其中 5 份是 null, 而 work_experiences[0].company 全对。
//
// 运行: node --test tests/resume-postprocess.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const jiti = getJiti();
const P = jiti(path.join(PROJECT_ROOT, "src/lib/resume-postprocess.ts"));

describe("解析结果可用性判定", () => {
  test("身份信息齐全 → 可用", () => {
    const r = P.isUsableParseResult({ name: "王卓", current_company: "深信服" });
    assert.equal(r.usable, true);
    assert.equal(r.hasIdentity, true);
    assert.equal(r.reason, null);
  });

  test("只有姓名也算可用", () => {
    assert.equal(P.isUsableParseResult({ name: "王卓" }).usable, true);
  });

  test("事故回归: 姓名空但结构化证据 ≥3 项 → 必须可用 (孙源 case)", () => {
    // 这份是模型真实返回的形状: 身份三项全空, 但六个证据字段都有值, filled=18
    const r = P.isUsableParseResult({
      name: "",
      email: null,
      phone: null,
      current_company: "某科技公司",
      current_position: "图形引擎开发工程师",
      total_work_years: 5,
      work_experiences: [{ company: "某科技公司" }],
      education: [{ school: "某大学" }],
      skills: ["C++", "OpenGL"],
    });
    assert.equal(r.usable, true, "不能因为漏一个姓名就把整份结果丢掉");
    assert.equal(r.hasIdentity, false);
    assert.equal(r.evidence, 6);
  });

  test("身份空且结构也薄 → 不可用 (这才是真正的答非所问)", () => {
    const r = P.isUsableParseResult({ name: "", current_company: "", skills: [] });
    assert.equal(r.usable, false);
    assert.equal(r.reason, "no_identity_and_thin_structure");
  });

  test("空对象 / null → 不可用", () => {
    assert.equal(P.isUsableParseResult({}).usable, false);
    assert.equal(P.isUsableParseResult(null).usable, false);
    assert.equal(P.isUsableParseResult(undefined).usable, false);
    // 空对象是"结构太薄", 只有传进来的压根不是对象才叫 not_an_object
    assert.equal(P.isUsableParseResult({}).reason, "no_identity_and_thin_structure");
    assert.equal(P.isUsableParseResult(null).reason, "not_an_object");
  });

  test("空数组与空对象不算有值", () => {
    const r = P.isUsableParseResult({
      name: "",
      work_experiences: [],
      education: [],
      skills: [],
      industry_experience: {},
    });
    assert.equal(r.evidence, 0);
    assert.equal(r.usable, false);
  });
});

describe("现公司回填", () => {
  const works = [
    { company: "深信服科技股份有限公司", position: "全栈工程师", start_date: "2021-03", end_date: "2025-01" },
    { company: "动视云（北京）科技有限公司", position: "逆向工程师", start_date: "2018-05", end_date: "2021-02" },
  ];

  test("现公司为 null 时用最近一段回填 (5/6 的错例都是这种情况)", () => {
    const r = P.reconcileCurrentRole(null, null, works);
    assert.equal(r.currentCompany, "深信服科技股份有限公司");
    assert.equal(r.filledCompany, true);
  });

  test("已有值绝不覆盖 (无法区分简写与错填, 硬覆盖必然误伤)", () => {
    const r = P.reconcileCurrentRole("AI智能体助手", "架构师", works);
    assert.equal(r.currentCompany, "AI智能体助手");
    assert.equal(r.filledCompany, false);
  });

  test("最近一段缺公司名时必须跳过 (郑继钊 case: 末段 2024-11~2025-03 无公司)", () => {
    const r = P.reconcileCurrentRole(null, null, [
      { company: "深圳前海征信中心股份有限公司", start_date: "2019-04", end_date: "2024-11" },
      { company: null, start_date: "2024-11", end_date: "2025-03" },
    ]);
    assert.equal(r.currentCompany, "深圳前海征信中心股份有限公司");
  });

  test("在职段优先于已结束的更晚段", () => {
    const r = P.reconcileCurrentRole(null, null, [
      { company: "在职公司", start_date: "2022-01", end_date: "present" },
      { company: "短期外包", start_date: "2024-06", end_date: "2024-12" },
    ]);
    assert.equal(r.currentCompany, "在职公司");
  });

  test("全部没有公司名 → 保持 null, 不编造", () => {
    const r = P.reconcileCurrentRole(null, null, [{ company: "", start_date: "2020-01" }]);
    assert.equal(r.currentCompany, null);
    assert.equal(r.filledCompany, false);
  });

  test("空数组 / undefined 不炸", () => {
    assert.equal(P.reconcileCurrentRole(null, null, []).currentCompany, null);
    assert.equal(P.reconcileCurrentRole(null, null, undefined).currentCompany, null);
    assert.equal(P.reconcileCurrentRole(undefined, undefined, null).currentCompany, null);
  });

  test("现职位同样回填", () => {
    const r = P.reconcileCurrentRole("深信服", null, works);
    assert.equal(r.currentPosition, "全栈工程师");
    assert.equal(r.filledPosition, true);
  });
});

describe("机构名归一", () => {
  test("简称与全称视为同一家", () => {
    assert.equal(P.isSameOrg("深信服", "深信服科技股份有限公司"), true);
    assert.equal(P.isSameOrg("华为", "华为技术有限公司"), true);
  });

  test("不同公司不能误判为同一家", () => {
    assert.equal(P.isSameOrg("腾讯", "阿里巴巴"), false);
    assert.equal(P.isSameOrg("", "阿里巴巴"), false);
    assert.equal(P.isSameOrg(null, undefined), false);
  });
});

describe("文件名兜底姓名", () => {
  test("常见猎头文件名都能取到姓名", () => {
    assert.equal(P.nameFromFileName("50_孙源.pdf"), "孙源");
    assert.equal(P.nameFromFileName("孙源-图形引擎开发-5年.pdf"), "孙源");
    assert.equal(P.nameFromFileName("张三的简历.docx"), "张三");
    assert.equal(P.nameFromFileName("【研发架构师】李四 8年.pdf"), "李四");
    assert.equal(P.nameFromFileName("王五 简历 最新版.pdf"), "王五");
    assert.equal(P.nameFromFileName("赵六(1).pdf"), "赵六");
  });

  test("取不到姓名时返回 null, 绝不硬猜", () => {
    // 只有岗位信息, 没有人名
    assert.equal(P.nameFromFileName("研发架构师(AI)_深圳 30-45K.pdf"), null);
    assert.equal(P.nameFromFileName("resume.pdf"), null);
    assert.equal(P.nameFromFileName(""), null);
    assert.equal(P.nameFromFileName(null), null);
    assert.equal(P.nameFromFileName(undefined), null);
  });

  test("称谓不能当姓名, 复姓也一样", () => {
    assert.equal(P.nameFromFileName("维护者.pdf"), null);
    assert.equal(P.nameFromFileName("欧阳先生-架构师.pdf"), null, "剥掉称谓只剩复姓, 拿不到全名");
  });

  test("文件名里的城市/岗位词不会被误当人名", () => {
    assert.equal(P.nameFromFileName("深圳-架构师.pdf"), null);
    assert.equal(P.nameFromFileName("候选人 简历.pdf"), null);
  });
});

describe("尊称不能当姓名", () => {
  test("事故回归: 「于先生」必须被判为占位名", () => {
    // 32_于江永那份, 模型把 name 抽成了「于先生」。这种值比 null 更糟:
    // null 还能走文件名兜底, 「于先生」会被当真名入库, 之后对不上人。
    assert.equal(P.isPlaceholderName("于先生"), true);
    assert.equal(P.isPlaceholderName("李女士"), true);
    assert.equal(P.isPlaceholderName("先生"), true);
    assert.equal(P.isPlaceholderName("候选人"), true);
  });

  test("真实姓名不能被误判", () => {
    assert.equal(P.isPlaceholderName("于江永"), false);
    assert.equal(P.isPlaceholderName("孙源"), false);
    assert.equal(P.isPlaceholderName("欧阳娜娜"), false);
    assert.equal(P.isPlaceholderName(""), false);
    assert.equal(P.isPlaceholderName(null), false);
  });
});
