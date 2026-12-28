// AI Hunter · Pipeline 对照品聘优化 (2026-12-27) 回归测试
//
// 覆盖:
//   P0: 看板入口 / left 列 / 拖拽弹窗(淘汰必选结局+原因, 入职填日期) / 卡片动作菜单 / 推荐自动补推荐记录 /
//       项目详情候选人表(结局列+阶段色+计数筛选+行内推进)
//   P1: /pipeline 中心 (我的 Pipeline 列表 + 流程看板 + 团队漏斗) / 项目卡补 推荐、面试 指标
//   规范: 新文件无硬编码色值 / 无 emoji / 不新增内联 style={{ / 不 import CSS
//
// 运行: node --test tests/pipeline-pinpin-alignment.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const LIB = "src/lib/pipeline-stages.ts";
const PAGE = "src/app/advisor/projects/[id]/pipeline/page.tsx";
const BOARD = "src/app/advisor/projects/[id]/pipeline/PipelineBoard.tsx";
const MENU = "src/components/CandidateActionMenu.tsx";
const STAGE_ROUTE = "src/app/api/admin/project-candidate/[id]/stage/route.ts";
const PROJ_DETAIL = "src/app/advisor/projects/[id]/page.tsx";
const PROJ_TABLE = "src/app/advisor/projects/[id]/ProjectCandidateTable.tsx";
const PROJ_API = "src/app/api/projects/[id]/candidates/route.ts";
const HUB_PAGE = "src/app/pipeline/page.tsx";
const HUB_CLIENT = "src/app/pipeline/PipelineClient.tsx";
const LOADER = "src/lib/server/pipeline-overview.ts";
const SUMMARY = "src/components/MyProjectsSummary.tsx";
const PROJECTS_API = "src/app/api/advisor/projects/route.ts";
const NAV_CONFIG = "src/components/nav-config.ts";
const NAV_TABS = "src/components/NavTabs.tsx";

describe("Pipeline 对照品聘 · 共享口径 (pipeline-stages)", () => {
  test("1) 阶段标签: 补谈薪 negotiating; 12 个 stage 含 left", () => {
    const code = strip(read(LIB));
    assert.ok(code.includes('negotiating: "谈薪"'), "阶段标签应有 谈薪");
    assert.ok(code.includes('left: "离职"'), "阶段标签应有 离职");
    assert.ok(code.includes("PIPELINE_STAGE_KEYS"));
    assert.ok(code.includes('"negotiating"'));
  });

  test("2) 漏斗 10 列 / 分类 11 类 / 逾期判定 函数行为", () => {
    const jiti = getJiti();
    const lib = jiti(path.join(PROJECT_ROOT, LIB));
    assert.deepEqual(
      lib.FUNNEL_COLUMNS.map((c) => c.label),
      ["推荐", "一面", "二面", "多面", "终试", "谈薪", "Offer", "逾期未入职", "入职[保证期中]", "过保"],
    );
    assert.equal(lib.FUNNEL_COLUMNS.length, 10);
    assert.equal(lib.PIPELINE_CATEGORY_KEYS.length, 11);
    assert.equal(lib.PIPELINE_CATEGORY_LABEL.unrecommended, "我的未推荐");
    assert.equal(lib.PIPELINE_CATEGORY_LABEL.all_active, "所有人选[进展中]");
    // 漏斗归列
    assert.equal(lib.funnelColumnOf({ stage: "recommended" }), "recommended");
    assert.equal(lib.funnelColumnOf({ stage: "screened" }), "recommended");
    assert.equal(lib.funnelColumnOf({ stage: "interview", latestRound: null }), "interview_1");
    assert.equal(lib.funnelColumnOf({ stage: "interview", latestRound: 1 }), "interview_1");
    assert.equal(lib.funnelColumnOf({ stage: "interview", latestRound: 2 }), "interview_2");
    assert.equal(lib.funnelColumnOf({ stage: "interview", latestRound: 3 }), "interview_final");
    assert.equal(lib.funnelColumnOf({ stage: "interview", latestRound: 4 }), "interview_multi");
    assert.equal(lib.funnelColumnOf({ stage: "negotiating" }), "negotiating");
    assert.equal(lib.funnelColumnOf({ stage: "offered" }), "offered");
    assert.equal(lib.funnelColumnOf({ stage: "offered", overdueOnboard: true }), "overdue_onboard");
    assert.equal(lib.funnelColumnOf({ stage: "hired" }), "hired");
    assert.equal(lib.funnelColumnOf({ stage: "onJob" }), "onJob");
    assert.equal(lib.funnelColumnOf({ stage: "sourced" }), null);
    assert.equal(lib.funnelColumnOf({ stage: "rejected" }), null);
    // 个人分类
    assert.equal(lib.pipelineCategoryOf({ stage: "sourced" }), "unrecommended");
    assert.equal(lib.pipelineCategoryOf({ stage: "recommended" }), "recommended");
    assert.equal(lib.pipelineCategoryOf({ stage: "interview", latestRound: 1 }), "interview");
    assert.equal(lib.pipelineCategoryOf({ stage: "interview", latestRound: 3 }), "final_interview");
    assert.equal(lib.pipelineCategoryOf({ stage: "negotiating" }), "offer");
    assert.equal(lib.pipelineCategoryOf({ stage: "offered", overdueOnboard: true }), "overdue_onboard");
    assert.equal(lib.pipelineCategoryOf({ stage: "hired" }), "hired");
    assert.equal(lib.pipelineCategoryOf({ stage: "onJob" }), "passed_probation");
    assert.equal(lib.pipelineCategoryOf({ stage: "left", outcome: "failed_probation" }), "failed_probation");
    assert.equal(lib.pipelineCategoryOf({ stage: "rejected" }), "rejected");
    // 逾期未入职: accepted + startDate 已过 + 未入职
    const past = new Date(Date.now() - 86400000);
    assert.equal(lib.isOfferOverdueOnboard("offered", { status: "accepted", startDate: past }), true);
    assert.equal(lib.isOfferOverdueOnboard("offered", { status: "issued", startDate: past }), false);
    assert.equal(lib.isOfferOverdueOnboard("hired", { status: "accepted", startDate: past }), false);
    assert.equal(lib.isOfferOverdueOnboard("offered", { status: "accepted", startDate: new Date(Date.now() + 86400000) }), false);
    // 旧数据别名归一
    assert.equal(lib.normalizePipelineStage("interviewed"), "interview");
    assert.equal(lib.normalizePipelineStage("offer"), "offered");
    assert.equal(lib.normalizePipelineStage("contacted"), "screened");
  });
});

describe("P0: 看板入口 / left 列 / 拖拽弹窗 / 卡片动作", () => {
  test("1) 项目看板页: STAGES 含 left + negotiating, 分组归一, 传保证期", () => {
    const code = strip(read(PAGE));
    assert.ok(code.includes('"left"'), "STAGES 应含 left");
    assert.ok(code.includes('"negotiating"'), "STAGES 应含 negotiating");
    assert.ok(code.includes("normalizePipelineStage"), "分组前应归一旧 stage 别名");
    assert.ok(code.includes("guaranteeMonths"), "应把项目保证期传给看板弹窗");
    assert.ok(code.includes("nextRound"), "应带下一轮面试轮次");
    assert.ok(code.includes("ProjectEditButton"), "保留编辑入口");
  });

  test("2) PipelineBoard: 拖到淘汰/入职/面试中走弹窗; 卡片挂动作菜单", () => {
    const code = strip(read(BOARD));
    assert.ok(code.includes("CandidateActionMenu"), "卡片应挂共享动作菜单");
    assert.ok(code.includes('targetStage === "rejected"'), "拖到淘汰应拦截弹窗");
    assert.ok(code.includes('targetStage === "hired"'), "拖到入职应拦截弹窗");
    assert.ok(code.includes('targetStage === "interview"'), "拖到面试中应问是否安排面试");
    assert.ok(code.includes("OUTCOME_KEYS") && code.includes("OUTCOME_LABELS"), "淘汰弹窗结局选项来自 outcome 字典");
    assert.ok(code.includes("onboardDate") && code.includes("probationEndDate"), "入职弹窗填入职日期/保证期");
    assert.ok(code.includes("/interview/new?candidateId="), "面试提示带候选人/项目/轮次去约面");
    assert.ok(code.includes("router.refresh"), "动作完成后刷新服务端 props");
  });

  test("3) 动作菜单: 推荐/约面/Offer/淘汰/回退/移除/流程备注 都在", () => {
    const code = strip(read(MENU));
    for (const s of ["流程备注", "推荐给客户", "安排客户面试", "签订 Offer", "淘汰", "回退上一步", "从项目中移除"]) {
      assert.ok(code.includes(s), "动作菜单应有 " + s);
    }
    assert.ok(code.includes("/stage-undo"), "回退调 stage-undo");
    assert.ok(code.includes("/projects"), "移除调 candidate projects DELETE");
    assert.ok(code.includes("method: \"DELETE\""), "移除用 DELETE");
    assert.ok(code.includes("/communications"), "流程备注写 communications");
    assert.ok(code.includes("/api/advisor/offers"), "签订 Offer 调 offers POST");
    assert.ok(code.includes("projectId") && code.includes("stage: normalizePipelineStage(stage)"), "备注挂项目+阶段");
    assert.ok(code.includes("outcome") && code.includes("outcomeReason"), "淘汰必须带结局+原因");
    assert.ok(code.includes("rejectFormError"), "淘汰前端校验存在");
  });

  test("4) stage PATCH: 拖到已推荐自动补推荐记录", () => {
    const code = strip(read(STAGE_ROUTE));
    assert.ok(/targetStage === "recommended"/.test(code), "应识别 targetStage recommended");
    const idx = code.indexOf('targetStage === "recommended"');
    const around = code.slice(idx, idx + 500);
    assert.ok(around.includes("ensureRecommendation"), "推荐阶段应 ensureRecommendation");
  });

  test("5) 入口: 项目详情页头 / 候选人区 / 项目卡 都链到 Pipeline 看板", () => {
    const page = strip(read(PROJ_DETAIL));
    assert.ok(page.includes("Pipeline 看板"), "项目详情页头应有 Pipeline 看板入口");
    assert.ok(page.includes("/pipeline`"), "链接应指向 /pipeline");
    assert.ok(page.includes("卡片看板"), "候选人区应有卡片看板入口");
    const sum = strip(read(SUMMARY));
    assert.ok(sum.includes("/pipeline"), "项目卡应有看板入口");
  });
});

describe("P0-5: 项目详情候选人表", () => {
  test("1) 新组件: 结局列 + 阶段 Tag 色 + 计数筛选 + 推进/动作", () => {
    const code = strip(read(PROJ_TABLE));
    assert.ok(code.includes("结局"), "应有结局列");
    assert.ok(code.includes("OUTCOME_TONES") && code.includes("outcomeLabel"), "结局用 Tag 语义色");
    assert.ok(code.includes("PIPELINE_STAGE_TONE"), "阶段用 Tag 色");
    assert.ok(code.includes("CHIPS") && code.includes("客户面试") && code.includes("已推荐未面试"), "应有计数筛选 chips");
    assert.ok(code.includes("推进"), "应有行内推进按钮");
    assert.ok(code.includes("CandidateActionMenu"), "行内应有动作菜单");
    assert.ok(code.includes("project-candidate/") && code.includes("/stage"), "推进调 stage PATCH");
    assert.ok(code.includes("onboardDate"), "入职字段可填");
  });

  test("2) 项目详情页接入新表 + 候选 API 返回入职/保证期", () => {
    const page = strip(read(PROJ_DETAIL));
    assert.ok(page.includes("ProjectCandidateTable"), "应渲染 ProjectCandidateTable");
    const api = strip(read(PROJ_API));
    assert.ok(api.includes("onboardDate: pc.onboardDate"), "项目候选人 API 应带 onboardDate");
    assert.ok(api.includes("probationEndDate: pc.probationEndDate"), "应带 probationEndDate");
  });
});

describe("P1: /pipeline 中心 (我的 Pipeline / 流程看板 / 团队漏斗)", () => {
  test("1) 页面 + tabs + 侧栏入口", () => {
    const page = strip(read(HUB_PAGE));
    assert.ok(page.includes("PageHeader"), "新页面必须接 PageHeader (UI 棘轮)");
    assert.ok(page.includes("NavTabs") && page.includes("PIPELINE_TABS"), "应有页内 tab");
    assert.ok(page.includes("loadPipelineOverview"), "服务端加载数据");
    const tabs = strip(read(NAV_TABS));
    assert.ok(tabs.includes("PIPELINE_TABS"), "NavTabs 应导出 PIPELINE_TABS");
    for (const k of ["/pipeline", "/pipeline?view=board", "/pipeline?view=team"]) {
      assert.ok(tabs.includes(k), "tabs 应含 " + k);
    }
    const nav = strip(read(NAV_CONFIG));
    assert.ok(/label:\s*"Pipeline",\s*href:\s*"\/pipeline"/.test(nav), "侧栏应有 Pipeline 入口");
  });

  test("2) 我的 Pipeline 列表: 11 类计数 + 筛选 + 批量淘汰 + 导出 + 行内动作", () => {
    const code = strip(read(HUB_CLIENT));
    assert.ok(code.includes("PIPELINE_CATEGORY_KEYS"), "左栏分类来自共享口径 (11 类)");
    assert.ok(code.includes("个人分类") && code.includes("团队分类"), "个人/团队分类切换");
    assert.ok(code.includes("批量淘汰") && code.includes("/stage"), "批量淘汰");
    assert.ok(code.includes("导出 CSV"), "导出 CSV");
    assert.ok(code.includes("Blob") && code.includes("text/csv"), "前端生成 CSV");
    assert.ok(code.includes("CandidateActionMenu"), "行内动作菜单");
    assert.ok(code.includes("最近联系记录"), "最近联系记录列");
    assert.ok(code.includes("stageFilter") && code.includes("ownerFilter"), "筛选维度");
  });

  test("3) 流程看板: 10 列 + 按顾问/按客户 + 漏斗归列", () => {
    const code = strip(read(HUB_CLIENT));
    assert.ok(code.includes("FUNNEL_COLUMNS"), "用共享 FUNNEL_COLUMNS");
    assert.ok(code.includes("按顾问") && code.includes("按客户"), "按顾问/按客户切换");
    assert.ok(code.includes("funnelColumnOf"), "卡片按漏斗列归集");
    assert.ok(code.includes("未入列"), "提示未入列数量");
    assert.ok(code.includes("CandidateActionMenu"), "看板卡片也有动作菜单");
  });

  test("4) 团队漏斗统计表: 按顾问一行 × 阶段计数", () => {
    const code = strip(read(HUB_CLIENT));
    assert.ok(code.includes("TEAM_COLS"), "团队统计列");
    for (const l of ["未推荐", "推荐", "一面", "二面", "多面", "终试", "谈薪", "Offer", "逾期未入职", "入职保证期中", "过保", "未过保", "淘汰"]) {
      assert.ok(code.includes(l), "团队漏斗应含列 " + l);
    }
  });

  test("5) 服务端加载器: 按 scope 过滤 + 逾期/轮次/最近联系/项目小计数", () => {
    const code = strip(read(LOADER));
    assert.ok(code.includes("getScopedUserIds"), "按 scope 过滤");
    assert.ok(code.includes("isOfferOverdueOnboard"), "计算逾期未入职");
    assert.ok(code.includes("latestRound"), "取最新面试轮次");
    assert.ok(code.includes("lastCommText"), "取最近联系记录");
    assert.ok(code.includes("projectRecommended"), "项目推荐小计数");
    assert.ok(code.includes("ownerId"), "归属顾问");
  });
});

describe("P1-9: 项目卡补 推荐/面试 指标", () => {
  test("1) 项目 API 计算 recommended/interviewed, 卡片展示", () => {
    const api = strip(read(PROJECTS_API));
    assert.ok(api.includes("recommendedCount"), "应计算推荐数");
    assert.ok(api.includes("interviewedCount"), "应计算面试数");
    assert.ok(api.includes("recommended: recommendedCount"), "metrics 带 recommended");
    assert.ok(api.includes("interviewed: interviewedCount"), "metrics 带 interviewed");
    const sum = strip(read(SUMMARY));
    assert.ok(sum.includes("推荐 <b>"), "卡片展示推荐数");
    assert.ok(sum.includes("面试 <b>"), "卡片展示面试数");
  });
});

describe("规范: 新文件无硬编码色值 / 无 emoji / 无新增内联样式 / 不 import CSS", () => {
  test("新文件规范检查", () => {
    for (const rel of [LIB, BOARD, MENU, PROJ_TABLE, HUB_PAGE, HUB_CLIENT, LOADER, "tests/pipeline-pinpin-alignment.test.mjs"]) {
      const src = read(rel);
      assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(src), rel + " 不应硬编码色值");
      assert.ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(src), rel + " 不应含 emoji");
      assert.ok(!/import\s+["'][^"']+\.css["']/.test(src), rel + " 不应 import CSS");
    }
    // PipelineBoard 的列头分隔线色是改造前就有的 1 处 (总量不变), 不算新增
    for (const rel of [MENU, PROJ_TABLE, HUB_CLIENT, HUB_PAGE, LOADER, LIB]) {
      const code = strip(read(rel));
      assert.ok(!code.includes("style={{"), rel + " 不应新增内联 style={{ (UI 棘轮只降不升)");
    }
  });
});
