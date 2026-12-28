// 岗位适配引擎 · 回归测试 (2026-11-28)
//
// 这个引擎存在的理由, 就是"综合分高 ≠ 岗位对口"。测试要钉住这个背离:
//   余炜 综合 76(全批最高) 是安全 Java 架构, 适配只有 55, 不该被推荐。
//
// 同时钉住三条不能退让的规则:
//   1. 必备项覆盖率 <50% 必须封顶 (哪怕经历再漂亮)
//   2. 缺数据不能把总分压低 (按有效权重归一, 而不是按满分 100 摊)
//   3. 每个扣分项都要有可读理由 (招聘方据此打电话)
//
// 运行: node --test tests/job-fit.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import { readFileSync } from "node:fs";
import path from "node:path";

const jiti = getJiti();
const F = jiti(path.join(PROJECT_ROOT, "src/lib/job-fit.ts"));
const JOB = F.JOB_AI_ARCHITECT_SHENZHEN;

/** 真对口: 大模型应用 + Agent + 带团队 + 深圳 */
const AI_STRONG = {
  name: "柳云鹏",
  currentPosition: "技术研发副总监",
  currentCompany: "中国电信",
  totalWorkYears: 14,
  location: "深圳",
  expectedSalary: 4,
  skills: "大模型,LLM,RAG,Agent,模型微调,架构设计,LangChain,向量数据库",
  managementExp: JSON.stringify({ max_team_size: 7, total_years: 5 }),
  educations: [{ school: "香港理工大学", degree: "硕士", major: "Information System" }],
  workExperiences: [{ company: "中国电信", position: "技术研发副总监" }],
  projectExperiences: [
    { name: "情报分析工具", role: "算法负责人", techStack: "LangChain,NebulaGraph", teamSize: 7 },
  ],
};

/** 不对口的强人: 安全 Java 架构 (批次 3 的余炜就长这样) */
const SECURITY_JAVA = {
  name: "余炜",
  currentPosition: "架构师",
  currentCompany: "某金融科技",
  totalWorkYears: 15,
  location: "深圳",
  skills: "Java,Spring,微服务,安全架构,风控,MySQL,Redis",
  managementExp: JSON.stringify({ max_team_size: 12 }),
  educations: [{ school: "某大学", degree: "本科", major: "计算机" }],
  workExperiences: [{ company: "某金融科技", position: "架构师" }],
  projectExperiences: [{ name: "风控系统", role: "架构师", description: "审批与基础数据系统" }],
};

describe("岗位适配 · 主线校验", () => {
  test("真对口应判高度匹配", () => {
    const r = F.fitJob(AI_STRONG, JOB);
    assert.ok(r.fit >= 82, `实际 ${r.fit} (${r.summary})`);
    assert.equal(r.verdict, "高度匹配");
    assert.equal(r.capped, false);
  });

  test("核心背离: 安全 Java 架构不能因为人强就被判定对口", () => {
    const r = F.fitJob(SECURITY_JAVA, JOB);
    assert.ok(r.capped, "必备项覆盖率不足必须封顶");
    assert.ok(r.fit <= 55, `实际 ${r.fit}`);
    assert.equal(r.verdict, "不匹配");
    assert.ok(r.mustMiss.length >= 3, `缺的必备项应明显: ${r.mustMiss.join(",")}`);
  });

  test("两者的适配分差距必须足够大 (否则这个引擎没有意义)", () => {
    const a = F.fitJob(AI_STRONG, JOB);
    const b = F.fitJob(SECURITY_JAVA, JOB);
    assert.ok(a.fit - b.fit >= 30, `差距只有 ${a.fit - b.fit} 分, 区分度不足`);
  });
});

describe("岗位适配 · 各项规则", () => {
  test("必备项覆盖率 <50% 一律封顶 55", () => {
    const weak = { ...AI_STRONG, skills: "Java,Spring", projectExperiences: [], workExperiences: [] };
    const r = F.fitJob(weak, JOB);
    assert.ok(r.fit <= 55, `实际 ${r.fit}`);
    assert.equal(r.capped, true);
    assert.match(r.summary, /封顶/);
  });

  test("年限不足要扣分但不到判死", () => {
    const junior = { ...AI_STRONG, totalWorkYears: 4 };
    const r = F.fitJob(junior, JOB);
    const years = r.checks.find((c) => c.key === "years");
    assert.ok(years.score < 100, `年限项应扣分: ${years.detail}`);
    assert.ok(r.fit < F.fitJob(AI_STRONG, JOB).fit);
  });

  test("管理规模不足要扣分并写进缺口", () => {
    const solo = { ...AI_STRONG, managementExp: "{}", projectExperiences: [] };
    const r = F.fitJob(solo, JOB);
    const mgmt = r.checks.find((c) => c.key === "management");
    assert.ok(mgmt.score < 100);
    assert.ok(r.gaps.some((g) => g.includes("管理规模")), `缺口应含管理规模: ${r.gaps.join("|")}`);
  });

  test("学历不够只扣该项, 不封顶", () => {
    const low = { ...AI_STRONG, educations: [{ school: "某学院", degree: "大专", major: "计算机" }] };
    const r = F.fitJob(low, { ...JOB, educationMin: "硕士" });
    const edu = r.checks.find((c) => c.key === "education");
    assert.ok(edu.score < 100);
    assert.equal(r.capped, false, "学历不是必备项, 不该触发一票否决");
  });

  test("城市不符只轻扣, 不封顶", () => {
    const r = F.fitJob({ ...AI_STRONG, location: "广州" }, JOB);
    const loc = r.checks.find((c) => c.key === "location");
    assert.equal(loc.score, 50);
    assert.equal(r.capped, false);
    assert.ok(r.gaps.some((g) => g.includes("城市")));
  });

  test("期望薪资超预算轻扣", () => {
    const r = F.fitJob({ ...AI_STRONG, expectedSalary: 6 }, JOB);
    const sal = r.checks.find((c) => c.key === "salary");
    assert.equal(sal.score, 55);
  });
});

describe("岗位适配 · 缺数据不能压低总分", () => {
  test("缺年限/学历/城市时按有效权重归一, 不按满分摊", () => {
    const noData = {
      ...AI_STRONG,
      totalWorkYears: null,
      educations: [],
      location: null,
      expectedSalary: null,
      managementExp: "{}",
    };
    const r = F.fitJob(noData, { ...JOB, minTeamSize: undefined });
    // 只剩必备项+赛道+年限(空)+学历(空)+城市(空)+薪资(空) → 有效项是必备项与赛道
    assert.ok(r.fit !== null);
    assert.ok(r.fit >= 80, `缺数据时不该被拉到 50 分以下, 实际 ${r.fit}`);
  });

  test("连必备项都没定义时返回 null, 而不是硬编一个 0 分", () => {
    const r = F.fitJob({ name: "空" }, { title: "某岗位", mustSkills: [] });
    assert.equal(r.fit, null);
    assert.equal(r.verdict, "数据不足");
  });

  test("定义了必备项但一条都不命中 → 0 分且封顶 (属于有效判定, 不是数据不足)", () => {
    const r = F.fitJob({ name: "空" }, { title: "某岗位", mustSkills: ["不存在的能力XYZ"] });
    assert.equal(r.fit, 0);
    assert.equal(r.capped, true);
    assert.equal(r.verdict, "不匹配");
  });
});

describe("岗位适配 · 可解释性", () => {
  test("每个有分的检查项都必须有说明文字", () => {
    const r = F.fitJob(AI_STRONG, JOB);
    for (const c of r.checks) {
      if (c.score !== null) assert.ok(c.detail.length > 0, `${c.label} 缺少说明`);
    }
  });

  test("缺口按严重度排序: 必备项缺失排在最前", () => {
    const r = F.fitJob(SECURITY_JAVA, JOB);
    assert.ok(r.gaps.length > 0);
    assert.match(r.gaps[0], /^缺必备项/, `第一条缺口应是必备项, 实际: ${r.gaps[0]}`);
  });

  test("summary 一眼能看懂", () => {
    const r = F.fitJob(AI_STRONG, JOB);
    assert.match(r.summary, /分/);
    assert.match(r.summary, /必备项 \d+\/\d+/);
  });

  test("跑两次结果完全一致 (纯函数, 不允许有随机性)", () => {
    const a = F.fitJob(AI_STRONG, JOB);
    const b = F.fitJob(AI_STRONG, JOB);
    assert.deepEqual(a, b);
  });
});

// ============== 从岗位记录自动派生要求 ==============
//
// 手工维护一份 JobRequirement 在真实业务里活不过一个季度 (岗位一改就过期, 没人会回来同步)。
// 所以加了 jobRequirementFromProject: 从 Project 的 title/jdText/city/薪资 直接派生。
//
// 这里钉住两件事:
//   1. 派生本身要正确 (赛道/年限/学历/城市/薪资各条都要能抽出来)
//   2. 派生出来的要求必须仍然有"反过来判不匹配"的能力 ——
//      拿一条 Go 后端 JD 派生出的要求去考核 AI 架构师, 必须判不匹配。
//      如果自动派生把标准放松到谁都能过, 这个能力就废了。
describe("jobRequirementFromProject 自动派生", () => {
  const DERIVE = F.jobRequirementFromProject;

  test("AI 岗位: 赛道/必备项/年限/学历/城市/薪资全部抽出", () => {
    const req = DERIVE({
      title: "研发架构师(AI)",
      jdText: "负责大模型应用与 Agent 平台架构, 深圳, 8 年以上经验, 硕士优先, 45K 以内",
      city: "深圳",
      salaryMin: 30000,
      salaryMax: 45000,
    });
    assert.deepEqual(req.tracks, ["ai"], `赛道应为 ai, 实际 ${JSON.stringify(req.tracks)}`);
    assert.ok(req.mustSkills.length >= 3, `必备项太少: ${JSON.stringify(req.mustSkills)}`);
    // 必备项必须来自 AI 赛道 (应用侧或训练侧), 不能混进别的赛道
    assert.ok(
      req.mustSkills.includes("Agent 编排") || req.mustSkills.includes("RAG") || req.mustSkills.includes("Python"),
      `必备项不像 AI 赛道: ${JSON.stringify(req.mustSkills)}`
    );
    assert.equal(req.minYears, 8);
    assert.equal(req.educationMin, "硕士");
    assert.deepEqual(req.locations, ["深圳"]);
    assert.equal(req.salaryMaxWan, 4.5, "45000 元应归一成 4.5 万");
  });

  test("薪资按系统约定单位(万)取值, 只有离谱数值才兜底换算成万", () => {
    const base = { title: "AI 架构师", jdText: "大模型 Agent 深圳" };
    // 系统里 salaryMax 的单位就是"万/月"(表单标签「薪资上限(万)」), 45 原样保留
    assert.equal(DERIVE({ ...base, salaryMax: 45 }).salaryMaxWan, 45);
    // 45000 只可能是有人按"元"写进来了, 兜底除 1 万
    assert.equal(DERIVE({ ...base, salaryMax: 45000 }).salaryMaxWan, 4.5);
  });

  test("薪资超预算要如实扣分 (口径: 万/月)", () => {
    const req = DERIVE({ title: "AI 架构师", jdText: "大模型 Agent 深圳", salaryMax: 6 });
    const over = F.fitJob({ ...AI_STRONG, expectedSalary: 8 }, req);
    const inRange = F.fitJob({ ...AI_STRONG, expectedSalary: 5 }, req);
    assert.ok(over.gaps.some((g) => g.includes("薪资")), `超预算应进缺口: ${over.gaps.join("|")}`);
    assert.ok(over.fit <= inRange.fit, `超预算(${over.fit}) 不该高于预算内(${inRange.fit})`);
  });

  test("年限只认合理区间: '20年規劃' 不该被当成硬门槛上限外的怪值", () => {
    const req = DERIVE({ title: "AI 架构师", jdText: "大模型 Agent, 3年以上经验" });
    assert.equal(req.minYears, 3);
  });

  test("空岗位记录不抛错, 也不凭空造要求", () => {
    const req = DERIVE({ title: "试加" });
    assert.equal(req.title, "试加");
    assert.deepEqual(req.mustSkills, []);
    assert.equal(req.minYears, undefined);
    assert.equal(req.educationMin, undefined);
    assert.equal(req.locations, undefined);
    assert.equal(req.salaryMaxWan, undefined);
    // 派生不出必备项时, 适配结果应该是"数据不足"而不是"高度匹配"
    const r = F.fitJob(AI_STRONG, req);
    assert.notEqual(r.verdict, "高度匹配", `空岗位不该判高度匹配, 实际 ${r.verdict} ${r.fit}`);
  });

  test("反例: Go 后端 JD 派生出的要求, 必须把 AI 架构师判为不匹配", () => {
    const req = DERIVE({
      title: "美团高级后端 P7",
      jdText: "美团高级后端 P7, Go + Kubernetes, 北京",
    });
    const r = F.fitJob(AI_STRONG, req);
    assert.notEqual(r.verdict, "高度匹配", `Go 后端岗位不该判高度匹配, 实际 ${r.verdict} ${r.fit}`);
    assert.ok((r.fit ?? 100) < 82, `适配分应明显偏低, 实际 ${r.fit}`);
    assert.ok(r.gaps.length > 0, "应给出缺口理由");
    if (req.tracks) assert.ok(!req.tracks.includes("ai"), "Go 后端 JD 不该派生为 AI 赛道");
  });

  test("反例: 同一套要求下, 后端架构师应比 AI 架构师更适配 Go 后端岗", () => {
    const req = DERIVE({
      title: "美团高级后端 P7",
      jdText: "美团外卖后端核心, 5-8 年 Java, 分布式/高并发经验, 本科",
    });
    const aiFit = F.fitJob(AI_STRONG, req).fit ?? 0;
    const beFit = F.fitJob(SECURITY_JAVA, req).fit ?? 0;
    assert.ok(beFit > aiFit, `后端候选人(${beFit}) 应高于 AI 候选人(${aiFit})`);
  });

  test("派生是确定性的 (同一岗位跑两次完全一致)", () => {
    const p = { title: "研发架构师(AI)", jdText: "大模型 RAG Agent 深圳 8 年 硕士", city: "深圳", salaryMax: 45000 };
    assert.deepEqual(DERIVE(p), DERIVE(p));
  });

  test("必备项不超过 6 项 (否则封顶线失去意义)", () => {
    const req = DERIVE({ title: "AI 架构师", jdText: "大模型 机器学习 深度学习 算法 多模态 RAG Agent 微调 推理" });
    assert.ok(req.mustSkills.length <= 6, `必备项 ${req.mustSkills.length} 项, 超过上限`);
  });
});

// ============== 硬门槛不能被加分项翻盘 ==============
//
// 2026-11-29 实测发现的漏洞: 原来只有"必备项覆盖率<50%"会封顶, 年限不设上限。
// 结果是一位 4 年经验的候选人投 8 年门槛的架构岗 —— 年限项只掉 7.5 分,
// 加分技能 +8 一冲, 总分仍是 100「高度匹配」。门槛形同虚设。
describe("年限硬门槛", () => {
  test("经验只有要求 60% 的人, 哪怕技能全中也不能判高度匹配", () => {
    const junior = { ...AI_STRONG, totalWorkYears: 4 }; // 要求 8 年, 达成率 50%
    const r = F.fitJob(junior, JOB);
    assert.ok(r.fit <= 65, `应封顶 65, 实际 ${r.fit}`);
    assert.notEqual(r.verdict, "高度匹配", `实际 ${r.verdict}`);
    assert.equal(r.capped, true);
    assert.match(r.capReason, /8 年|达成|50%/, `封顶原因要说清: ${r.capReason}`);
    assert.match(r.summary, /封顶/);
  });

  test("经验达到要求的人不受这层封顶影响", () => {
    const r = F.fitJob({ ...AI_STRONG, totalWorkYears: 12 }, JOB);
    assert.equal(r.capped, false);
    assert.equal(r.capReason, null);
    assert.ok(r.verdict === "高度匹配" || r.verdict === "基本匹配", `实际 ${r.verdict}`);
  });

  test("达成率 60%~80% 之间不封顶, 但年限项如实扣分", () => {
    const mid = { ...AI_STRONG, totalWorkYears: 6 }; // 6/8 = 75%
    const r = F.fitJob(mid, JOB);
    const years = r.checks.find((c) => c.key === "years");
    assert.ok(years.score < 100, `年限应扣分: ${years.detail}`);
    assert.ok(r.gaps.some((g) => g.includes("年限")), `缺口应含年限: ${r.gaps.join("|")}`);
  });

  test("必备项封顶优先于年限封顶 (方向不对比能级不够更严重)", () => {
    const r = F.fitJob({ ...SECURITY_JAVA, totalWorkYears: 3 }, JOB);
    assert.ok(r.fit <= 55, `应被封到 55, 实际 ${r.fit}`);
    assert.equal(r.verdict, "不匹配");
    assert.match(r.capReason, /必备项/);
  });
});

// ============== 依据强度与业务领域 ==============
//
// 2026-11-29 实测: 库里的「字节跳动抖音电商后端架构师」拿 48 份 AI 架构师简历去投,
// 19 人被判「高度匹配」。拆开看是两件事:
//   (1) 必备项 Java/Go/微服务/分布式 这些人**真的会** —— 技能词表在两边都是资深研发时没区分力
//   (2) 他们确实做过电商/支付类后端, 只是近五年转做 AI
// 能做的不是硬造一个假门槛, 而是两件事:
//   (1) 岗位只给了 1-2 条要求时, 不许给出「高度匹配」这种最高结论 (结论强度不超过依据强度)
//   (2) JD 明确写了业务域, 候选人完全没有时, 不给最高档, 并写进缺口
describe("依据强度与业务领域", () => {
  const DERIVE = F.jobRequirementFromProject;

  test("必备项不足 3 条时, 不给高度匹配 (结论强度≤依据强度)", () => {
    const thin = { ...JOB, mustSkills: ["大模型", "RAG"] };
    const r = F.fitJob(AI_STRONG, thin);
    assert.ok(r.fit >= 82, `分数本身应该高, 实际 ${r.fit}`);
    assert.equal(r.verdict, "基本匹配", `依据太薄不该判高度匹配, 实际 ${r.verdict}`);
    assert.equal(r.thinBasis, true);
    assert.match(r.summary, /信息量不足/);
  });

  test("必备项充足时不受这条限制", () => {
    const r = F.fitJob(AI_STRONG, JOB); // 6 条必备项
    assert.equal(r.thinBasis, false);
    assert.equal(r.verdict, "高度匹配");
  });

  test("JD 明确了业务域而候选人没有, 最多给基本匹配并写进缺口", () => {
    const req = { ...JOB, domains: ["medical"] };
    const r = F.fitJob(AI_STRONG, req); // AI 架构, 无医疗经验
    const dom = r.checks.find((c) => c.key === "domain");
    assert.ok(dom, "应有业务领域检查项");
    assert.equal(dom.score, 40);
    assert.ok(r.fit <= 80, `应被封到 80 以内, 实际 ${r.fit}`);
    assert.ok(r.gaps.some((g) => g.includes("业务领域")), `缺口应含业务领域: ${gaps(r)}`);
  });

  test("候选人覆盖业务域时该项满分", () => {
    const withMedical = { ...AI_STRONG, projectExperiences: [{ name: "医院影像辅助诊断平台", role: "架构师", description: "三甲医院临床影像" }] };
    const r = F.fitJob(withMedical, { ...JOB, domains: ["medical"] });
    assert.equal(r.checks.find((c) => c.key === "domain").score, 100);
  });

  test("没写业务域的岗位不做领域校验 (宁可不判, 不许瞎判)", () => {
    const r = F.fitJob(AI_STRONG, JOB);
    assert.equal(r.checks.find((c) => c.key === "domain"), undefined);
  });

  test("detectDomains 只认明确写出的业务域", () => {
    assert.ok(F.detectDomains("抖音电商核心交易链路").includes("ecommerce"));
    assert.ok(F.detectDomains("支付后端架构师, 亿级 TPS").includes("payment"));
    assert.deepEqual(F.detectDomains("高级后端工程师 P7, 负责服务架构"), []);
  });

  test("派生结果必须带 notes: 依据从哪来、可不可靠要说清", () => {
    const thin = DERIVE({ title: "后端工程师", jdText: "Go 开发", city: "深圳" });
    assert.ok(thin.notes && thin.notes.length > 0, "notes 不能为空");
    assert.ok(thin.notes.some((n) => /JD/.test(n)), `notes 应说明 JD 情况: ${JSON.stringify(thin.notes)}`);
    const empty = DERIVE({ title: "某个岗位" });
    assert.ok(empty.notes.some((n) => /未填 JD|无法判定/.test(n)), `空岗位要说明: ${JSON.stringify(empty.notes)}`);
  });
});

/** 把 gaps 拼成一行, 方便断言报错时看清 */
function gaps(r) {
  return r.gaps.join(" | ");
}

// ============================================================================
// 2026-12-14 新增: 项目画像参与要求派生
//
// 起因 (维护者 拍板「改用项目自己的岗位画像」):
//   原来 jobRequirementFromProject 只用 title + jdText + jobFunction + industry,
//   **完全没读 Project.profile**。实测「总裁办主任」: JD 里「经营计划」的「计划」二字
//   撞上供应链关键词 ⇒ 判成供应链 (零技能命中, affinity 0.13), 必备项派生为
//   「供应商管理/采购执行/库存管理…」, 13 位候选人全判「不匹配」。
//   而这个项目画像的 key_signals 明明是准确的 (经营计划/制度体系/会议/项目申报/政府对接)。
//
// 这组测试钉住: 画像必须真的参与赛道判定与必备项抽取, 而不是躺在数据库里。
// ============================================================================
describe("项目画像参与要求派生 (2026-12-14)", () => {
  const { jobRequirementFromProject, parseProjectProfile } = F;

  test("画像解析: 抽出 key_signals / years_min / level", () => {
    const raw = JSON.stringify({
      key_signals: ["供应商开发与降本", "", "  采购订单执行  "],
      hard_constraints: { years_min: 6, level: "P7" },
    });
    const prof = parseProjectProfile(raw);
    assert.ok(prof, "应解析成功");
    assert.deepEqual(prof.keySignals, ["供应商开发与降本", "采购订单执行"], "空串要过滤, 首尾空格要 trim");
    assert.equal(prof.yearsMin, 6);
    assert.equal(prof.level, "P7");
  });

  test("画像坏数据不影响评分 (解析失败当没有)", () => {
    assert.equal(parseProjectProfile(null), null);
    assert.equal(parseProjectProfile(""), null);
    assert.equal(parseProjectProfile("not json"), null);
    assert.equal(parseProjectProfile("[1,2,3]"), null);
    // years_min 越界要丢弃
    const p = parseProjectProfile(JSON.stringify({ hard_constraints: { years_min: 999 } }));
    assert.equal(p?.yearsMin, null, "999 年这种越界值要丢弃");
  });

  test("含糊 JD 靠画像纠偏: 不读画像判不出赛道, 读了就能判对", () => {
    // JD 只说「负责项目推进与团队协作」—— 没有任何赛道关键词
    const base = { title: "运营主管", jdText: "负责项目推进与团队协作。" };
    const withProfile = {
      ...base,
      profile: JSON.stringify({
        key_signals: ["供应商开发与年度降本谈判", "采购订单执行与交期跟踪", "仓储盘点与库存周转改善"],
        hard_constraints: { years_min: 6 },
      }),
    };

    const before = jobRequirementFromProject({ ...base, profile: null });
    assert.equal(before.tracks, undefined, "不含画像时应该判不出赛道");

    const after = jobRequirementFromProject(withProfile);
    assert.deepEqual(after.tracks, ["supply-chain"], `含画像应判成供应链, 实际 ${JSON.stringify(after.tracks)}`);
    assert.ok(after.mustSkills.length >= 3, "应派生出可用必备项");
    assert.ok(after.mustSkills.includes("供应商管理"), `必备项应含供应商管理, 实际 ${after.mustSkills.join("/")}`);
    assert.equal(after.minYears, 6, "年限门槛应取自画像 hard_constraints");
    assert.ok(
      after.notes.some((n) => n.includes("关键信号")),
      "notes 要说明参考了画像, 让人知道依据来源",
    );
  });

  test("总裁办主任: 生产真实画像让必备项落在综合管理能力上", () => {
    // 生产 profile 原文 (2026-12-14 取自 /opt/ai-hunter)
    const profile = JSON.stringify({
      key_signals: [
        "企业年度战略目标与经营计划制订、执行督导",
        "规章制度及业务流程体系搭建与优化",
        "重要会议组织管理与重点事项跟进",
        "项目申报全流程管理",
        "政府、行业协会对接与外联接待",
        "具备中大型企业总裁办或总经理办公室管理经验",
        "拥有稳定的政府或行业协会资源并有外联接待实战经验",
      ],
      hard_constraints: { years_min: 5, level: "P7" },
      soft_skills: ["组织协调", "人际交往", "统筹规划", "严谨执行", "外部关系维护"],
    });
    const req = jobRequirementFromProject({
      title: "总裁办主任",
      jdText: "岗位职责：\n1、组织年度战略目标和经营计划的制订与监督执行\n2、组织制度、流程体系的建立与完善",
      profile,
    });
    assert.deepEqual(req.tracks, ["general-management"]);
    const must = req.mustSkills.join("、");
    assert.ok(!must.includes("供应商管理"), `不该再出现供应商管理, 实际 ${must}`);
    assert.ok(!must.includes("采购执行"), `不该再出现采购执行, 实际 ${must}`);
    assert.equal(req.minYears, 5, "应取到画像里的 5 年门槛");
  });

  test("没有画像时行为与改动前一致 (向后兼容)", () => {
    const plain = { title: "高级后端工程师", jdText: "熟悉 Java, Spring Boot, MySQL, Redis, 微服务架构。" };
    const a = jobRequirementFromProject(plain);
    const b = jobRequirementFromProject({ ...plain, profile: null });
    assert.deepEqual(a.tracks, b.tracks, "profile 为空时赛道判定不应改变");
    assert.deepEqual(a.mustSkills, b.mustSkills, "profile 为空时必备项不应改变");
    assert.ok(
      !a.notes.some((n) => n.includes("关键信号")),
      "没有画像时不该出现「参考了画像」的提示",
    );
  });
});

// ============== 2026-12-18: 候选人详情页「项目卡 vs 岗位适配」合并 + 依据口径一致性 ==============

describe("候选人详情页 · 项目与岗位适配合并 (2026-12-18)", () => {
  const jobRequirementFromProject = F.jobRequirementFromProject;
  test("职位分析必备项 + JD 补充: notes 报的总数必须等于实际 mustSkills 数", () => {
    const brief = {
      educationMin: "本科",
      professionalSkills:
        "中大型企业总裁办管理经验\n政府外联与接待经验\n组织协调沟通能力\n人际交往能力\n统筹计划能力\n文字组织能力\n制度流程编写能力",
    };
    const jd =
      "岗位职责：组织年度战略目标和经营计划的制订与监督执行；组织制度、流程体系的建立与完善；公司重要会议的组织与管理。" +
      "任职要求：本科以上学历；中大型企业总裁办管理工作经验；政府外联和接待工作多年经验；较强的组织协调沟通、人际交往、统筹计划和文字组织能力";
    const req = jobRequirementFromProject({
      title: "总裁办主任",
      jdText: jd,
      jobBrief: JSON.stringify(brief),
      city: "佛山",
    });
    assert.equal(req.mustSkills.length, 8, "7 项职位分析 + 1 项 JD 补充");
    const note = req.notes.find((n) => n.includes("猎头 SOP 职位分析"));
    assert.ok(note, "应有必备项来源说明");
    assert.ok(
      note.includes("共 8 项") && note.includes("JD 补充 1 项"),
      `备注里的项数必须与实际 mustSkills 一致, 实际: ${note}`,
    );
    assert.ok(
      !/（7 项）(?!.*JD 补充)/.test(note),
      `不能只写 7 项而实际命中 /8, 实际: ${note}`,
    );
  });

  test("候选人详情页不再有伪「未评分」项目卡, JobFitCard 接收项目阶段与切换参数", () => {
    const page = readFileSync(
      path.join(PROJECT_ROOT, "src/app/advisor/candidates/[id]/page.tsx"),
      "utf8",
    );
    const card = readFileSync(
      path.join(PROJECT_ROOT, "src/app/advisor/candidates/[id]/JobFitCard.tsx"),
      "utf8",
    );
    assert.ok(
      !page.includes('currentMatchScore ?? "未评分"'),
      "page.tsx 不应再渲染永远为未评分的项目卡 (currentMatchScore 全仓无人写入)",
    );
    assert.ok(!page.includes("v740-project-switcher"), "旧的项目卡容器应已移除");
    assert.ok(page.includes("projects={initialProjectProgress.map"), "应把项目列表传给 JobFitCard");
    assert.ok(card.includes("projectId?: string") && card.includes("JobFitProjectTab"), "JobFitCard 应支持多项目切换与阶段展示");
    assert.ok(card.includes("?projectId="), "多项目切换走 ?projectId=, 服务端按所选项目重算适配");
  });
});
