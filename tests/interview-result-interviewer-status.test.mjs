// AI Hunter · 面试结论「候选人放弃」+ 面试官姓名 + 项目状态「已完成」+ 薪资/JD 冲突提示 (2026-12-22, 品聘借鉴 第二轮)
//
// 锁:
//   1) 项目状态 completed:「已完成」标签 + tone + PATCH 白名单 + 编辑页状态下拉;
//   2) 面试结论 declined:「候选人放弃」映射 (InterviewSection + 面试记录页);
//   3) Interview.interviewerNames: POST/PATCH 接受与透传 + GET 映射 + 两处 UI 展示;
//   4) 薪资 vs JD 冲突: 纯函数行为 + 项目详情页调用与提示条;
//   5) 新文件不硬编码色值 / 无 emoji / 不新增 CSS。
//
// 运行: node --test tests/interview-result-interviewer-status.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const DETAIL_PAGE = "src/app/advisor/projects/[id]/page.tsx";
const EDIT_PAGE = "src/app/advisor/projects/[id]/edit/page.tsx";
const PROJECT_PATCH = "src/app/api/advisor/projects/[id]/route.ts";
const IV_POST = "src/app/api/admin/candidates/[id]/interviews/route.ts";
const IV_PATCH = "src/app/api/admin/candidates/[id]/interviews/[ivId]/route.ts";
const IV_SECTION = "src/app/advisor/candidates/[id]/InterviewSection.tsx";
const IV_PAGE = "src/app/interviews/page.tsx";
const CONFLICT_LIB = "src/lib/salary-jd-conflict.ts";

describe("项目状态 completed「已完成」 (2026-12-22)", () => {
  test("1) labels.ts 与详情页都有 completed → 已完成, 且保留原四态", () => {
    const labels = stripComments(read("src/lib/labels.ts"));
    assert.ok(/PROJECT_STATUS_LABEL[\s\S]*completed:\s*"已完成"/.test(labels), "labels.ts 应含 completed: 已完成");
    for (const [k, v] of [["active", "进行中"], ["paused", "暂停"], ["closed", "已关闭"], ["archived", "已归档"]]) {
      assert.ok(new RegExp(`${k}:\\s*"${v}"`).test(labels), `labels.ts 应保留 ${k} → ${v}`);
    }
    const detail = stripComments(read(DETAIL_PAGE));
    assert.ok(/PROJECT_STATUS_LABEL[\s\S]*completed:\s*"已完成"/.test(detail), "详情页 PROJECT_STATUS_LABEL 应含 completed");
    assert.ok(/STATUS_TONE[\s\S]*\n\s*completed:\s*"ok"/.test(detail), "详情页 STATUS_TONE 应给 completed 一个 tone (ok)");
  });

  test("2) PATCH /api/advisor/projects/[id] 校验 status 白名单", () => {
    const api = stripComments(read(PROJECT_PATCH));
    assert.ok(api.includes("body.status"), "PATCH 应处理 body.status");
    for (const s of ["active", "paused", "closed", "archived", "completed"]) {
      assert.ok(api.includes(`"${s}"`), `状态白名单应含 ${s}`);
    }
    assert.ok(api.includes("invalid_status"), "非法 status 应返回 invalid_status");
    assert.ok(/{ status: 400 }/.test(api), "非法 status 应 400");
    assert.ok(/data\.status\s*=/.test(api), "应写入 data.status");
  });

  test("3) 编辑页有项目状态下拉并随 payload 提交", () => {
    const edit = stripComments(read(EDIT_PAGE));
    assert.ok(/interface ProjectData[\s\S]*status\?:\s*string/.test(edit), "ProjectData 应含 status?: string");
    assert.ok(edit.includes("项目状态"), "应有「项目状态」字段标签");
    assert.ok(/STATUS_OPTIONS[\s\S]*completed[\s\S]*已完成/.test(edit), "状态选项应含 completed → 已完成");
    assert.ok(/status:\s*"active"/.test(edit), "form 默认 status 应为 active");
    assert.ok(/status:\s*p\.status\s*\|\|\s*"active"/.test(edit), "编辑页加载应回填 status");
    assert.ok(/status:\s*form\.status/.test(edit), "保存 payload 应带 status");
  });
});

describe("面试结论 declined「候选人放弃」 (2026-12-22)", () => {
  test("1) InterviewSection 与面试记录页 RECOMMENDATION_META 都加 declined", () => {
    for (const rel of [IV_SECTION, IV_PAGE]) {
      const code = stripComments(read(rel));
      assert.ok(
        /declined:\s*\{\s*tone:\s*"warn",\s*label:\s*"候选人放弃"\s*\}/.test(code),
        `${rel} 应含 declined → { tone: warn, label: 候选人放弃 }`
      );
      for (const [k, v] of [
        ["strong-yes", "强烈推荐"],
        ["yes", "推荐"],
        ["maybe", "待定"],
        ["no", "不推荐"],
        ["strong-no", "强烈不推荐"],
      ]) {
        assert.ok(new RegExp(`"?${k}"?:\\s*\\{[^}]*"${v}"`).test(code), `${rel} 应保留 ${k} → ${v}`);
      }
    }
  });
});

describe("面试官姓名 interviewerNames (2026-12-22)", () => {
  test("1) POST 接受、写入、返回 interviewerNames (trim + slice 200, 空 → null)", () => {
    const api = stripComments(read(IV_POST));
    assert.ok(api.includes("body.interviewerNames"), "POST 应读取 body.interviewerNames");
    assert.ok(/trim\(\)\.slice\(0,\s*200\)\s*\|\|\s*null/.test(api), "应 trim + slice(0,200), 空转 null");
    assert.ok(/data:\s*\{[\s\S]*interviewerNames/.test(api), "应写入 interviewerNames");
    assert.ok(api.includes("created.interviewerNames"), "POST 返回应透传 interviewerNames");
  });

  test("2) PATCH 接受、写入、返回 interviewerNames; GET 列表透传", () => {
    const patch = stripComments(read(IV_PATCH));
    assert.ok(patch.includes("body.interviewerNames"), "PATCH 应处理 body.interviewerNames");
    assert.ok(/trim\(\)\.slice\(0,\s*200\)\s*\|\|\s*null/.test(patch), "PATCH 应 trim + slice(0,200), 空转 null");
    assert.ok(patch.includes("updates.interviewerNames"), "PATCH 应写入 updates.interviewerNames");
    assert.ok(patch.includes("updated.interviewerNames"), "PATCH 返回应透传 interviewerNames");
    const list = stripComments(read(IV_POST));
    assert.ok(list.includes("iv.interviewerNames"), "GET 列表映射应含 interviewerNames");
  });

  test("3) InterviewSection 与面试记录页展示面试官", () => {
    const section = stripComments(read(IV_SECTION));
    assert.ok(/interface Interview[\s\S]*interviewerNames\?:\s*string \| null/.test(section), "Interview 接口应加 interviewerNames");
    assert.ok(/iv\.interviewerNames/.test(section), "InterviewSection 应条件展示 interviewerNames");
    assert.ok(section.includes("面试官："), "InterviewSection 应带「面试官：」文案");
    const page = stripComments(read(IV_PAGE));
    assert.ok(/iv\.interviewerNames/.test(page), "面试记录页应条件展示 interviewerNames");
    assert.ok(page.includes("面试官："), "面试记录页应带「面试官：」文案");
  });
});

describe("薪资 vs JD 冲突提示 (2026-12-22)", () => {
  test("1) detectSalaryConflict 行为", () => {
    const jiti = getJiti();
    const mod = jiti(path.join(PROJECT_ROOT, CONFLICT_LIB));
    const fn = mod.detectSalaryConflict;
    assert.equal(typeof fn, "function", "应导出 detectSalaryConflict");

    // 无重迭 → 提示
    const msg = fn("薪资 10-25K，五险一金", 5, 5);
    assert.ok(typeof msg === "string" && msg.includes("10-25K") && msg.includes("5-5 万/月") && msg.includes("不一致"), `应提示冲突, 实际: ${msg}`);
    // 有重叠 → null
    assert.equal(fn("10-25K", 1, 2), null, "项目 10-20K 与 JD 10-25K 重叠 → null");
    assert.equal(fn("10-25K", 2, 3), null, "端点相接 25K=2.5万 重叠 → null");
    // 无 JD 薪资 / 无区间 / 无项目薪资 → null
    assert.equal(fn("薪资面议", 5, 6), null);
    assert.equal(fn(null, 5, 6), null);
    assert.equal(fn(undefined, 5, 6), null);
    assert.equal(fn("10-25K", null, null), null);
    assert.equal(fn("10-25K", 5, null), null);
    // min/max 归一: 传入 5/1 视为 1-5 万 = 10-50K, 与 10-25K 重叠
    assert.equal(fn("10-25K", 5, 1), null, "salaryMin>salaryMax 应归一后判重叠");
    // 波浪号 / 至 / 空格
    assert.ok(fn("15~20K", 5, 6) !== null, "~ 分隔应识别, 50-60K vs 15-20K 冲突");
    assert.ok(fn("15 至 20k", 5, 6) !== null, "至 + 小写 k 应识别");
    // 小数
    assert.ok(fn("8.5-12.5K", 3, 4) !== null, "小数区间应识别");
  });

  test("2) 详情页调用 detectSalaryConflict 并在 PageHeader 下方渲染提示条", () => {
    const detail = stripComments(read(DETAIL_PAGE));
    assert.ok(detail.includes("detectSalaryConflict"), "详情页应导入并调用 detectSalaryConflict");
    assert.ok(
      /detectSalaryConflict\(\s*project\.jdText\s*,\s*project\.salaryMin\s*,\s*project\.salaryMax\s*\)/.test(detail),
      "应传入 project.jdText / salaryMin / salaryMax"
    );
    assert.ok(/jdText\?:\s*string/.test(detail) && /salaryMin\?:\s*number/.test(detail) && /salaryMax\?:\s*number/.test(detail), "Project 接口应有 jdText/salaryMin/salaryMax");
    // 提示条在 <PageHeader ... /> 之后
    const headerEnd = detail.indexOf("<PageHeader");
    assert.ok(headerEnd >= 0, "应有 PageHeader");
    const conflictRender = detail.indexOf("{salaryConflict &&");
    assert.ok(conflictRender > headerEnd, "冲突提示条应在 PageHeader 之后渲染");
    assert.ok(/adv-note/.test(detail.slice(conflictRender, conflictRender + 200)), "提示条应沿用 adv-note class");
  });

  test("3) 新文件不硬编码色值 / 无 emoji / 不新增 CSS", () => {
    for (const rel of [CONFLICT_LIB, "tests/interview-result-interviewer-status.test.mjs"]) {
      const code = read(rel);
      if (rel === CONFLICT_LIB) {
        const hex = stripComments(code).match(/#[0-9a-fA-F]{3,8}\b/g) || [];
        assert.deepEqual(hex, [], `${rel} 硬编码色值`);
        const rgb = stripComments(code).match(/\brgba?\(/g) || [];
        assert.deepEqual(rgb, [], `${rel} 硬编码 rgb`);
        assert.ok(!/import\s+["'][^"']+\.css["']/.test(code), "不应 import CSS");
      }
      const emoji = code.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu) || [];
      assert.deepEqual(emoji, [], `${rel} 含 emoji`);
    }
  });
});
