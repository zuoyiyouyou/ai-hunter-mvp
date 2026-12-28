// AI Hunter · 入职/保证期结构化 (2026-12-22 品聘借鉴)
//
// 1) stage PATCH: hired 时写 onboardDate / probationEndDate (缺省 = 入职 + 项目 guaranteeMonths 个月),
//    并回写候选人 currentCompany / currentPosition / currentSalary
// 2) project-progress (API + server lib) 输出 onboardDate / probationEndDate
// 3) 候选人详情 ProjectProgressSection: 展示入职日期/保证期至 + 推进 modal 有输入框
// 4) post-hire/candidates: 优先用 onboardDate, 按 probationEndDate 判转正
//
// 运行: node --test tests/onboard-probation-structured.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const STAGE = "src/app/api/admin/project-candidate/[id]/stage/route.ts";
const PROGRESS_API = "src/app/api/admin/candidates/[id]/project-progress/route.ts";
const PROGRESS_LIB = "src/lib/server/project-progress.ts";
const DETAIL = "src/app/advisor/candidates/[id]/DetailSections.tsx";
const POST_HIRE = "src/app/api/post-hire/candidates/route.ts";

describe("入职/保证期结构化 (2026-12-22)", () => {
  test("1) stage PATCH: hired 写 onboard/probation + 回写候选人", () => {
    const code = stripComments(read(STAGE));
    assert.ok(code.includes("invalid_onboard_date"), "非法入职日应 400");
    assert.ok(code.includes("invalid_probation_date"), "非法保证期日应 400");
    assert.ok(code.includes("guaranteeMonths"), "保证期默认按项目 guaranteeMonths 计算");
    assert.ok(code.includes("addMonths"), "应有加月函数");
    assert.ok(code.includes("resolveOnboardDates"), "应解析入职/保证期日期");
    assert.ok(code.includes("syncHiredCandidate"), "入职应回写候选人");
    assert.ok(code.includes("currentCompany") && code.includes("currentPosition"), "回写当前公司/职位");
    assert.ok(code.includes("currentSalary"), "回写当前薪资 (万)");
    assert.ok(code.includes("onboardDate: true") && code.includes("probationEndDate: true"), "返回字段带入职/保证期");
  });

  test("2) project-progress API / 服务端 lib 输出 onboardDate/probationEndDate", () => {
    const api = stripComments(read(PROGRESS_API));
    assert.ok(api.includes("onboardDate: pc.onboardDate"), "API 应输出 onboardDate");
    assert.ok(api.includes("probationEndDate: pc.probationEndDate"), "API 应输出 probationEndDate");
    const lib = stripComments(read(PROGRESS_LIB));
    assert.ok(lib.includes("onboardDate?: string | null"), "ProjectProgress 接口应有 onboardDate");
    assert.ok(lib.includes("probationEndDate?: string | null"), "ProjectProgress 接口应有 probationEndDate");
    assert.ok(lib.includes("onboardDate: pc.onboardDate"), "lib 映射应输出 onboardDate");
  });

  test("3) 候选人详情: 展示入职日期/保证期 + modal 输入", () => {
    const code = stripComments(read(DETAIL));
    assert.ok(code.includes("入职日期"), "应展示 入职日期");
    assert.ok(code.includes("保证期至"), "应展示 保证期至");
    assert.ok(code.includes("已过保证期") && code.includes("保证期内"), "应显示保证期状态");
    assert.ok(code.includes('id="pg-onboard-date"'), "modal 应有入职日期输入");
    assert.ok(code.includes('id="pg-probation-date"'), "modal 应有保证期结束日输入");
    assert.ok(code.includes('editing.newStage === "hired"'), "仅 hired 阶段显示入职字段");
  });

  test("4) post-hire: 优先 onboardDate + 按 probationEndDate 判转正", () => {
    const code = stripComments(read(POST_HIRE));
    assert.ok(code.includes("pc.onboardDate ||"), "应优先用结构化 onboardDate");
    assert.ok(code.includes("pc.probationEndDate"), "应读 probationEndDate");
    assert.ok(code.includes("probationEndDate.getTime() < Date.now()"), "按保证期结束日判断转正");
    assert.ok(code.includes("probationEndDate:"), "返回对象带 probationEndDate");
  });
});
