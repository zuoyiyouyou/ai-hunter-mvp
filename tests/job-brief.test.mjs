// 猎头 SOP 职位分析 (jobBrief) 回归测试 (v0.8.50.5, 2026-12-17)
//
// 起因 (维护者): 「这个太简单了…评分和人匹配就不准确, 看看之前的猎头sop文档, 然后看看怎么完善」
// 实测: 生产项目「总裁办主任」jdText 234 字, jdParsed 为空, profile 只剩 years_min/level;
//   5 维评分 prompt 只吃 profile+jdParsed; 推荐报告生成只拿 id/title 做存在校验。
//
// 本文件钉住:
//   1) SOP 字段结构 / 清洗 / 合并 (只填空不覆盖)
//   2) 由职位分析确定性合成 profile / jdParsed / prompt 上下文 / FCG 岗位上下文
//   3) 岗位适配引擎读取 jobBrief: 必备项/年限/学历/地点/下属人数直接来自职位分析, 不再靠词表猜赛道
//   4) 静态断言: 编辑页 / 保存接口 / 评分 / 推荐报告 都接入了职位分析
//
// 运行: node --test tests/job-brief.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const jiti = getJiti();
const JB = jiti(path.join(PROJECT_ROOT, "src/lib/job-brief.ts"));
const F = jiti(path.join(PROJECT_ROOT, "src/lib/job-fit.ts"));
const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");

/** 生产「总裁办主任」JD + 按 SOP 补全的职位分析 (schema 样例) */
const JD = `岗位职责：
1、组织年度战略目标和经营计划的制订与监督执行
2、组织制度、流程体系的建立与完善，并监督执行
3、公司重要会议的组织与管理
4、商标的申请和公司重要文件、合同、档案等资料的归档管理
5、项目申报管理
6、政府、协会等对接和接待工作

任职要求：
1、本科以上学历
2、5年以上中大型企业总裁办管理工作经验，具政府外联和接待工作多年经验
3、具较强的组织协调沟通、人际交往、统筹计划和文字组织能力
4、具较强的制度、流程编写能力
5、性格外向，作风严谨，有魄力`;

const BRIEF_IN = {
  headcount: "1人",
  department: "总裁办",
  reportTo: "总裁",
  subordinates: "带 3-5 人",
  onboardTime: "1 个月内",
  workLocation: "广东佛山",
  vacancyReason: "新增",
  upwardPath: "总裁助理 / 副总裁",
  responsibilities: "组织年度战略目标和经营计划的制订与监督执行\n组织制度、流程体系的建立与完善\n公司重要会议的组织与管理\n政府、协会等对接和接待工作",
  educationMin: "本科以上",
  major: "管理类优先",
  ageLimit: "35岁以内",
  genderPref: "",
  languageReq: "",
  experienceYears: "5年以上",
  industryBg: "制造业 / 门窗建材",
  certifications: "",
  professionalSkills: "政府、协会外联接待经验\n制度流程体系搭建与落地\n年度经营计划编制与督导\n重要会议组织管理\n项目申报全流程管理",
  competencies: ["成就导向", "影响力", "团队合作"],
  personality: "性格外向，作风严谨，有魄力",
  hardRequirements: "本科以上学历\n5 年以上中大型企业总裁办管理经验\n有政府外联与接待资源",
  redLines: "频繁跳槽\n无政府外联经验",
  excludeCompanies: "房地产、保险",
  bonusPoints: "上市公司总裁办经验\n项目申报成功案例",
  softSkills: "组织协调沟通\n人际交往\n统筹计划能力",
  targetCompanies: "皇派门窗、欧派家居、索菲亚",
  searchKeywords: "总裁办主任、总经办、行政总监、政府事务",
  interviewQuestions: "过去主导过哪些制度流程落地？\n政府/协会资源能否带到新公司？",
  candidateFocus: "看重稳定性与文字功底",
  salaryDetail: "月固定 3.5-5 万 × 13 薪，五险一金",
  industryAnalysis: "门窗建材行业头部企业，重视政府项目申报",
};

const META = { title: "总裁办主任", city: "佛山", industry: "制造业", salaryMin: 3.5, salaryMax: 5 };

describe("job-brief 数据结构", () => {
  test("1) 空对象 / 字符串 / 缺字段 都能清洗成完整结构", () => {
    const e = JB.emptyJobBrief();
    assert.ok(JB.isJobBriefEmpty(e));
    assert.equal(JB.jobBriefFilledCount(e), 0);
    assert.ok(JB.isJobBriefEmpty(JB.sanitizeJobBrief("")));
    assert.ok(JB.isJobBriefEmpty(JB.sanitizeJobBrief("not json")));
    const s = JB.sanitizeJobBrief(JSON.stringify({ reportTo: "  总裁  ", competencies: ["影响力", "影响力", ""] }));
    assert.equal(s.reportTo, "总裁");
    assert.deepEqual(s.competencies, ["影响力"]);
    assert.equal(s.headcount, "");
    assert.equal(JB.JOB_BRIEF_TEXT_KEYS.length, 30);
  });

  test("2) splitLines 按行切不拆顿号短语; splitList 用于关键词/排除项", () => {
    assert.deepEqual(JB.splitLines("1、组织计划\n2. 制度流程\n- 会议管理\n• 政府接待\n组织计划"), [
      "组织计划",
      "制度流程",
      "会议管理",
      "政府接待",
    ]);
    // 顿号是短语的一部分, 不能被拆成两条
    assert.deepEqual(JB.splitLines("政府、协会外联接待经验\n制度、流程体系搭建"), [
      "政府、协会外联接待经验",
      "制度、流程体系搭建",
    ]);
    assert.deepEqual(JB.splitList("总裁办主任、总经办、行政总监"), ["总裁办主任", "总经办", "行政总监"]);
    assert.deepEqual(JB.splitList(""), []);
  });

  test("3) mergeJobBriefKeepFilled 只填空白, 不覆盖顾问已填内容", () => {
    const cur = { ...JB.emptyJobBrief(), reportTo: "顾问手填的汇报对象", competencies: ["影响力"] };
    const inc = JB.sanitizeJobBrief({ ...BRIEF_IN, reportTo: "AI 猜的", professionSkills: "x" });
    const { merged, filledKeys } = JB.mergeJobBriefKeepFilled(cur, inc);
    assert.equal(merged.reportTo, "顾问手填的汇报对象");
    assert.equal(merged.headcount, "1人");
    assert.deepEqual(merged.competencies, ["影响力"]);
    assert.ok(!filledKeys.includes("汇报对象"));
    assert.ok(filledKeys.includes("招聘人数"));
  });

  test("4) 学历归一 / 首个数字 / 年龄上限", () => {
    assert.equal(JB.normalizeEducation("统招本科及以上"), "本科");
    assert.equal(JB.normalizeEducation("硕士优先"), "硕士");
    assert.equal(JB.normalizeEducation("不限"), null);
    assert.equal(JB.firstNumber("5年以上"), 5);
    assert.equal(JB.firstNumber("无"), null);
  });
});

describe("由职位分析确定性合成 profile / jdParsed / 上下文", () => {
  const brief = JB.sanitizeJobBrief(BRIEF_IN);

  test("5) profile 九个旧字段全部补全 (学历/年限/关键信号/红线/薪酬)", () => {
    const p = JB.buildProfileFromJobBrief(META, brief);
    assert.equal(p.source, "job_brief");
    assert.deepEqual(p.hard_constraints.education, ["本科"]);
    assert.equal(p.hard_constraints.years_min, 5);
    assert.equal(p.hard_constraints.age_max, 35);
    assert.ok(p.hard_constraints.hard_requirements.length === 3);
    assert.ok(p.key_signals.includes("政府、协会外联接待经验"));
    assert.ok(p.key_signals.includes("制度流程体系搭建与落地"));
    assert.ok(p.red_flags.includes("频繁跳槽"));
    assert.ok(p.red_flags.includes("排除: 房地产"));
    assert.equal(p.salary, "月固定 3.5-5 万 × 13 薪，五险一金");
    assert.deepEqual(p.soft_skills, ["组织协调沟通", "人际交往", "统筹计划能力"]);
    assert.ok(p.industry_trend[0].includes("门窗建材"));
  });

  test("6) jdParsed 合成: skills_required / key_responsibilities / education / location", () => {
    const jd = JB.buildJdParsedFromJobBrief(META, brief);
    assert.equal(jd.source, "job_brief");
    assert.equal(jd.skills_required.length, 5);
    assert.equal(jd.education, "本科");
    assert.equal(jd.experience_years_min, 5);
    assert.equal(jd.location, "广东佛山");
    assert.ok(jd.key_responsibilities.length >= 4);
    assert.equal(jd.hard_requirements.length, 3);
  });

  test("7) buildJobBriefContext 输出带标题的文本, 空职位分析返回空串", () => {
    const ctx = JB.buildJobBriefContext(brief, META);
    assert.ok(ctx.includes("【硬性要求（任一不满足即不通过）】"));
    assert.ok(ctx.includes("有政府外联与接待资源"));
    assert.ok(ctx.includes("【岗位概况】"));
    assert.ok(ctx.includes("【不录用红线】"));
    assert.equal(JB.buildJobBriefContext(JB.emptyJobBrief(), META), "");
  });

  test("8) buildFcgProjectContext 自动拼出岗位上下文 (含客户/职位分析/JD 原文)", () => {
    const ctx = JB.buildFcgProjectContext({
      title: "总裁办主任",
      clientName: "皇派门窗",
      jdText: JD,
      jobBrief: JSON.stringify(brief),
      profile: null,
      city: "佛山",
      industry: "制造业",
      salaryMin: 3.5,
      salaryMax: 5,
    });
    assert.ok(ctx.includes("客户：皇派门窗"));
    assert.ok(ctx.includes("【硬性要求（任一不满足即不通过）】"));
    assert.ok(ctx.includes("【JD 原文（节选）】"));
    assert.ok(ctx.includes("政府外联"));
    // 岗位概况只出现一次 (不因 brief 内再拼一次而重复)
    assert.equal((ctx.match(/【岗位概况】/g) || []).length, 1);
  });
});

describe("岗位适配引擎读取 jobBrief", () => {
  const brief = JB.sanitizeJobBrief(BRIEF_IN);
  const req = F.jobRequirementFromProject({
    title: "总裁办主任",
    jdText: JD,
    city: "佛山",
    salaryMax: 5,
    jobBrief: JSON.stringify(brief),
  });

  test("9) 必备项 / 年限 / 学历 / 地点 / 下属 / 硬性条件 直接来自职位分析", () => {
    assert.deepEqual(req.mustSkills.slice(0, 5), [
      "政府、协会外联接待经验",
      "制度流程体系搭建与落地",
      "年度经营计划编制与督导",
      "重要会议组织管理",
      "项目申报全流程管理",
    ]);
    assert.equal(req.minYears, 5);
    assert.equal(req.educationMin, "本科");
    assert.equal(req.minTeamSize, 3);
    assert.deepEqual(req.locations, ["广东佛山"]);
    assert.equal(req.hardRequirements.length, 3);
    assert.equal(req.tracks, undefined, "有 SOP 必备项时不再用技术赛道卡人");
    assert.ok(req.notes.some((n) => n.includes("猎头 SOP 职位分析")));
  });

  test("10) 适配打分: 对口的候选人明显高于无关候选人, 且硬门槛生效", () => {
    const strong = {
      name: "对口候选人",
      currentPosition: "总裁办主任",
      currentCompany: "某门窗企业",
      totalWorkYears: 9,
      location: "佛山",
      expectedSalary: 4.5,
      skills: "政府外联接待、制度流程体系搭建、年度经营计划、会议组织管理、项目申报、档案管理",
      managementExp: JSON.stringify({ max_team_size: 4, total_years: 3 }),
      educations: [{ school: "华南理工大学", degree: "本科", major: "工商管理" }],
      workExperiences: [{ company: "某门窗企业", position: "总裁办主任", description: "负责政府协会对接接待、制度流程落地、经营计划督导" }],
      projectExperiences: [],
    };
    const weak = {
      name: "无关候选人",
      currentPosition: "后端工程师",
      currentCompany: "某互联网公司",
      totalWorkYears: 3,
      location: "深圳",
      expectedSalary: 5,
      skills: "Java, Go, MySQL",
      educations: [{ school: "某职业学院", degree: "大专", major: "计算机" }],
      workExperiences: [{ company: "某互联网公司", position: "后端工程师", description: "订单系统开发" }],
      projectExperiences: [],
    };
    const rs = F.fitJob(strong, req);
    const rw = F.fitJob(weak, req);
    assert.ok(rs.fit !== null && rw.fit !== null);
    assert.ok(rs.fit >= 80, `对口候选人适配应 ≥80, 实际 ${rs.fit}`);
    assert.ok(rw.fit < 70, `无关候选人适配应 <70, 实际 ${rw.fit}`);
    assert.equal(rw.capped, true);
    assert.ok(["高度匹配", "基本匹配"].includes(rs.verdict));
    assert.ok(rs.summary.includes("必备项"));
  });

  test("10b) 通用职能必备项走证据关键词: 董事长助理/商务接待可命中, 纯技术背景 0 命中", () => {
    const gmReq = F.jobRequirementFromProject({
      title: "总裁办主任",
      jdText: JD,
      jobBrief: JSON.stringify(brief),
    });
    // 生产同款候选人特征: 岗位名在 company 字段、正文是「政府机关对接」「商务接待」「公文起草」
    const gmCand = {
      name: "通用职能候选人",
      currentPosition: "项目副总兼集团商务经理",
      currentCompany: "某医药科技公司",
      totalWorkYears: 9,
      location: "佛山",
      skills: "英语",
      educations: [{ school: "西北大学现代学院", degree: "本科" }],
      workExperiences: [
        {
          company: "董事长助理陕西某投资集团",
          position: "并推动纠偏",
          description: "年度经营目标与计划编制；制度与审批流程建设；高层会议组织与纪要；政府与协会对接；商务接待年均200余次；公文起草",
        },
      ],
      projectExperiences: [],
    };
    const r = F.fitJob(gmCand, gmReq);
    assert.ok(r.mustHit.includes("政府、协会外联接待经验"), "政府对接/商务接待应命中政府外联接待");
    assert.ok(r.mustHit.includes("制度流程体系搭建与落地"), "制度/流程应命中制度流程");
    assert.ok(r.mustHit.includes("年度经营计划编制与督导"), "经营目标/计划编制应命中经营计划");
    assert.ok(r.mustHit.includes("重要会议组织管理"), "会议组织应命中会议管理");
    assert.ok(r.fit >= 80, `对口职能候选人应 ≥80, 实际 ${r.fit}`);
    assert.ok(["高度匹配", "基本匹配"].includes(r.verdict));

    const techCand = {
      name: "纯技术候选人",
      currentPosition: "高级后端工程师",
      currentCompany: "某互联网公司",
      totalWorkYears: 7,
      location: "北京",
      skills: "Java, Go, MySQL, Redis, Kafka",
      educations: [{ school: "某大学", degree: "本科" }],
      workExperiences: [{ company: "某互联网公司", position: "后端工程师", description: "订单系统、支付网关开发" }],
      projectExperiences: [],
    };
    const tw = F.fitJob(techCand, gmReq);
    assert.equal(tw.mustHit.length, 0, `纯技术候选人不应命中职能必备项, 实际: ${tw.mustHit.join("、")}`);
    assert.ok(tw.fit < 55, `纯技术候选人适配应 <55, 实际 ${tw.fit}`);
    assert.equal(tw.verdict, "不匹配");
  });

  test("11) 没有职位分析时退回旧逻辑 (不报错, 不改变既有行为)", () => {
    const legacy = F.jobRequirementFromProject({ title: "后端工程师", jdText: "5年以上 Go 后端经验，熟悉 MySQL、Redis、Kafka", city: "深圳" });
    assert.ok(Array.isArray(legacy.mustSkills));
    assert.equal(legacy.minYears, 5);
  });
});

describe("静态接线: 表单 / 保存 / 评分 / 推荐报告", () => {
  test("12) 编辑页接入 SOP 表单 + 一键提取填充, 新建页同样接入", () => {
    const edit = read("app/advisor/projects/[id]/edit/page.tsx");
    for (const s of ["JobBriefForm", "/api/projects/extract-brief", "jobBrief", "从 JD 一键提取填充", "mergeJobBriefKeepFilled"]) {
      assert.ok(edit.includes(s), `编辑页应包含 ${s}`);
    }
    const neu = read("app/projects/new/page.tsx");
    for (const s of ["JobBriefForm", "/api/projects/extract-brief", "jobBrief", "职位分析（猎头 SOP）"]) {
      assert.ok(neu.includes(s), `新建页应包含 ${s}`);
    }
    const form = read("components/JobBriefForm.tsx");
    for (const s of ["职位说明", "任职资历", "硬性条件与不录用红线", "能力素质模型", "目标公司与寻访方向", "薪酬福利与行业分析"]) {
      assert.ok(form.includes(s), `SOP 表单应含分组 ${s}`);
    }
    assert.ok(existsSync(path.join(R, "app/api/projects/extract-brief/route.ts")));
    const route = read("app/api/projects/extract-brief/route.ts");
    assert.ok(route.includes("requireUser"), "提取接口应鉴权");
  });

  test("13) 保存接口支持 jobBrief 并确定性重算 profile / jdParsed", () => {
    const patch = read("app/api/advisor/projects/[id]/route.ts");
    for (const s of ["jobBrief", "buildProfileFromJobBrief", "buildJdParsedFromJobBrief", "profileRecalculated", "profile = JSON.stringify"]) {
      assert.ok(patch.includes(s), `PATCH 应包含 ${s}`);
    }
    const post = read("app/api/advisor/projects/route.ts");
    for (const s of ["jobBrief", "buildProfileFromJobBrief", "buildJdParsedFromJobBrief"]) {
      assert.ok(post.includes(s), `POST 应包含 ${s}`);
    }
  });

  test("14) 5 维评分 / 匹配 注入职位分析 + JD 原文 + 硬性条件逐条判定", () => {
    const ps = read("lib/profile-scorer.ts");
    for (const s of ["岗位职位分析（猎头 SOP", "hard_checks", "normalizeHardChecks", "硬性条件逐条判定", "buildJobBriefContext", "hardFailTriggered"]) {
      assert.ok(ps.includes(s), `profile-scorer 应包含 ${s}`);
    }
    const scoreRoute = read("app/api/score/profile/route.ts");
    assert.ok(scoreRoute.includes("jobBrief"), "score/profile 应把 jobBrief 传进评分");
    assert.ok(scoreRoute.includes("hardChecks"), "score/profile 应返回 hardChecks");
    const mt = read("lib/match.ts");
    for (const s of ["岗位职位分析（猎头 SOP", "normalizeHardChecks", "buildJobBriefContext"]) {
      assert.ok(mt.includes(s), `match.ts 应包含 ${s}`);
    }
    assert.ok(read("app/api/match/route.ts").includes("jobBrief"));
  });

  test("15) 岗位适配 3 处调用都传 jobBrief; 候选人详情 helper 补齐 profile select", () => {
    const fit = read("app/advisor/projects/[id]/fit/page.tsx");
    assert.ok(fit.includes("jobBrief: project.jobBrief"));
    assert.ok(fit.includes("硬性条件"));
    const helper = read("lib/server/job-fit-for-candidate.ts");
    assert.ok(helper.includes("jobBrief: true"));
    assert.ok(helper.includes("profile: true"));
    assert.ok(helper.includes("jobBrief: (project as any).jobBrief"));
  });

  test("16) FCG 推荐报告: 自动带入项目职位分析 + 评分口径更新 + 缓存版本升级", () => {
    const fcg = read("lib/fcg-recommend.ts");
    for (const s of [
      "buildFcgProjectContext",
      "combinedContext",
      "jobBrief: true",
      "GLLOE_REPORT_CACHE_VERSION = \"v3\"",
      "按「本岗位匹配度」评估",
      "不满足的硬性条件必须写进 concerns",
    ]) {
      assert.ok(fcg.includes(s), `fcg-recommend 应包含 ${s}`);
    }
    const page = read("app/fcg-recommend/new/page.tsx");
    assert.ok(page.includes("关联项目会自动带入该项目的职位分析与 JD"));
    assert.ok(page.includes("jobTitle: f.jobTitle || p?.title || \"\""));
  });

  test("17) MCP 接入: score_profile / recommend / create_project / parse_jd 都吃职位分析", () => {
    const mcp = read("lib/mcp-server.ts");
    // score_profile: 与 /api/score/profile 对齐, 把 jobBrief + 项目基础字段送进评分
    const scoreBlock = mcp.slice(mcp.indexOf('"score_profile"'), mcp.indexOf('"offer_advisor"'));
    for (const s of ["jobBrief", "industry", "jobFunction", "city", "salaryMin", "salaryMax", "highlight"]) {
      assert.ok(scoreBlock.includes(s), `score_profile 应传 ${s}`);
    }
    // create_project: 接受 jobBrief 并确定性重算 profile / jdParsed / profileRaw
    const createBlock = mcp.slice(mcp.indexOf('"create_project"'), mcp.indexOf('"ingest_candidate"'));
    for (const s of [
      "jobBrief",
      "buildProfileFromJobBrief",
      "buildJdParsedFromJobBrief",
      "buildProfileRawFromJobBrief",
      "profileRecalculated",
    ]) {
      assert.ok(createBlock.includes(s), `create_project 应包含 ${s}`);
    }
    assert.ok(/jobBrief:\s*z\s*\n?\s*\.union/.test(createBlock) || createBlock.includes("z.union"), "jobBrief 入参应接受对象或 JSON 字符串");
    // parse_jd: 并行提取 SOP 职位分析草稿, 失败不拖垮主解析
    const parseBlock = mcp.slice(mcp.indexOf('"parse_jd"'), mcp.indexOf('"parse_resume"'));
    for (const s of ["extractJobBriefFromJd", "jobBrief", "Promise.allSettled", "includeJobBrief"]) {
      assert.ok(parseBlock.includes(s), `parse_jd 应包含 ${s}`);
    }
    // recommend (网页 /api/recommend + MCP 共用): prompt 注入职位分析上下文
    const rec = read("lib/recommend.ts");
    for (const s of ["buildJobBriefContext", "jobBriefContext", "岗位职位分析 (猎头 SOP"]) {
      assert.ok(rec.includes(s), `recommend 应包含 ${s}`);
    }
  });

  test("18) recommend 防「推理吃光 max_tokens 返回空 JSON」: 预算 8000/12000 + 空推荐项触发重试", () => {
    const rec = read("lib/recommend.ts");
    for (const s of [
      "maxTokens: attempt === 1 ? 8000 : 12000",
      "recommendations 为空",
      "解析成功但 recommendations 为空",
      "looseMap",
      "模型返回维度名与入参不一致",
    ]) {
      assert.ok(rec.includes(s), `recommend 应包含 ${s}`);
    }
    // 空 object 视为可用必须被拦住: 找不到无条件 return raw 的旧写法
    assert.equal(/safeJsonParse\(raw\);\s*\n\s*return raw;/.test(rec), false, "不应只要 JSON.parse 成功就返回");
  });
});
