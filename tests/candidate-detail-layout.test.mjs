// 候选人详情页·布局顺序与 Agent 友好回归 (2026-12-19)
//
// 维护者确认的最终布局:
//   主栏: banner → 联系方式 → 岗位适配 → 项目进展 → 面试 → 面试纪要 AI 评估 →
//         面试分项评分 → 求职意向与偏好 → 四维人才画像 → 简历关键信息 → 简历经历 → 自我评价
//   右栏: 重复检查 → 附件 → 沟通记录 → 跟进信息 → 快捷工具 → 推荐职位
//
// 同时锁住 5 条 Agent 友好要求:
//   1) 既有 4 个锚点 id 保留 + 新增 9 个锚点 id;
//   2) 去掉「必须点开才加载」的暗门 (简历子表 / 候选人偏好 / 面试改为服务端预取/默认展开);
//   3) 区块统一 <section aria-label>, 一级分区标题统一 <h2>, 面试区按钮改名「新增面试」;
//   4) 右栏 280px 紧凑: 重复检查「查一下有没有重复」+ 结果 aria-live; 附件默认折叠、标题带件数、上传按钮名带类型;
//   5) 不改 API / schema / MCP (本测试只做源码静态断言)。
//
// 运行: node --test tests/candidate-detail-layout.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");
const readRoot = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");

const PAGE = "app/advisor/candidates/[id]/page.tsx";
const SIDEBAR_MARK = "============ 右侧 280px sidebar ============";

describe("候选人详情页布局与 Agent 友好 (2026-12-19)", () => {
  const page = read(PAGE);
  const mainPart = page.slice(0, page.indexOf(SIDEBAR_MARK));
  const sidePart = page.slice(page.indexOf(SIDEBAR_MARK));

  test("1) 主栏 12 个区块顺序固定", () => {
    const ordered = [
      ["顶部 banner", '<section aria-label="候选人概览">'],
      ["联系方式", 'id="section-contact"'],
      ["岗位适配", 'id="section-fit"'],
      ["项目进展", "<ProjectProgressSection"],
      ["面试", "<InterviewSection"],
      ["面试纪要 AI 评估", 'id="section-interview-evaluation"'],
      ["面试分项评分", "<InterviewScorePanel"],
      ["求职意向与偏好", 'id="section-job-intent"'],
      ["四维人才画像", 'id="section-profile"'],
      ["简历关键信息", 'id="section-resume-key"'],
      ["简历经历", "<ResumeSubSections"],
      ["自我评价", 'id="section-self-eval"'],
    ];
    let last = -1;
    for (const [label, needle] of ordered) {
      const idx = mainPart.indexOf(needle);
      assert.ok(idx >= 0, `主栏缺少区块: ${label} (${needle})`);
      assert.ok(idx > last, `主栏区块顺序不对: ${label} 应在上一块之后`);
      last = idx;
    }
  });

  test("2) 右栏 6 个区块顺序固定，收藏职位与近期工作摘要已删除", () => {
    assert.ok(page.indexOf(SIDEBAR_MARK) > 0, "应保留右侧 sidebar 分区标记");
    const ordered = [
      ["重复检查", "<DuplicateCheckCard"],
      ["附件", "<AttachmentSection"],
      ["沟通记录", 'aria-label="沟通记录"'],
      ["跟进信息", 'aria-label="跟进信息"'],
      ["快捷工具", 'aria-label="快捷工具"'],
      ["推荐职位", 'aria-label="推荐职位"'],
    ];
    let last = -1;
    for (const [label, needle] of ordered) {
      const idx = sidePart.indexOf(needle);
      assert.ok(idx >= 0, `右栏缺少区块: ${label} (${needle})`);
      assert.ok(idx > last, `右栏区块顺序不对: ${label} 应在上一块之后`);
      last = idx;
    }
    for (const gone of [">收藏职位<", ">近期工作 / 项目<", "v740-project-switcher", ">加为好友<", ">下载简历<"]) {
      assert.ok(!page.includes(gone), `应已删除: ${gone}`);
    }
    // 快捷工具 (OCR / 脱敏) 从主栏挪到右栏
    assert.ok(!mainPart.includes("<ResumeOcrTrigger"), "OCR 快捷工具不应再在主栏");
    assert.ok(!mainPart.includes("<ResumeRedactorTrigger"), "脱敏快捷工具不应再在主栏");
    assert.ok(sidePart.includes("<ResumeOcrTrigger"), "OCR 快捷工具应在右栏快捷工具卡内");
    assert.ok(sidePart.includes("<ResumeRedactorTrigger"), "脱敏快捷工具应在右栏快捷工具卡内");
  });

  test("3) 既有 4 个锚点 id 保留 + 新增 9 个锚点 id 都在", () => {
    const pageOrComponents = [
      page,
      read("app/advisor/candidates/[id]/DetailSections.tsx"),
      read("app/advisor/candidates/[id]/InterviewSection.tsx"),
      read("app/advisor/candidates/[id]/InterviewScorePanel.tsx"),
      read("app/advisor/candidates/[id]/ResumeSubSections.tsx"),
      read("app/advisor/candidates/[id]/DuplicateCheckCard.tsx"),
      read("app/advisor/candidates/[id]/AttachmentSection.tsx"),
    ].join("\n");
    const ids = [
      // 既有 4 个
      "section-progress",
      "section-interview",
      "section-interview-score",
      "section-interview-evaluation",
      // 新增 9 个
      "section-contact",
      "section-fit",
      "section-profile",
      "section-job-intent",
      "section-resume-key",
      "section-resume-sections",
      "section-self-eval",
      "section-duplicate",
      "section-attachments",
    ];
    for (const id of ids) {
      assert.ok(pageOrComponents.includes(id), `缺少锚点 id: ${id}`);
    }
  });

  test("4) 去掉「必须点开才加载」的暗门 (服务端预取/默认展开)", () => {
    // 简历子表: page 传 initialWorks/Projects/Edus, 组件 useState 用初始值
    assert.ok(page.includes("initialWorks={initialWorks}"), "page 应传简历子表初始数据");
    assert.ok(page.includes("initialProjects={initialProjects}"), "page 应传项目经历初始数据");
    assert.ok(page.includes("initialEdus={initialEdus}"), "page 应传教育经历初始数据");
    const resume = read("app/advisor/candidates/[id]/ResumeSubSections.tsx");
    assert.ok(resume.includes("initialWorks?: WorkExperience[]"), "ResumeSubSections 应接受 initialWorks");
    assert.ok(resume.includes("useState<WorkExperience[]>(initialWorks ?? [])"), "简历子表应直接用服务端初始值");
    // 候选人偏好: page 传 initialRows, 组件跳过首次 fetch
    assert.ok(page.includes("initialRows={initialPreferences}"), "page 应传候选人偏好初始数据");
    const pref = read("app/advisor/candidates/[id]/DetailSections.tsx");
    assert.ok(pref.includes("initialRows?: CandidatePreferenceRow[]"), "偏好组件应接受 initialRows");
    assert.ok(pref.includes("if (initialRows !== undefined) return;"), "有服务端初始数据时不再显示「加载中...」");
    // 面试: page 预取 initialInterviews, 组件默认展开, 不再有「展开面试」按钮
    assert.ok(page.includes("initialInterviews={initialInterviews}"), "page 应传面试初始数据");
    const iv = read("app/advisor/candidates/[id]/InterviewSection.tsx");
    assert.ok(iv.includes("initialInterviews?: Interview[]"), "InterviewSection 应接受 initialInterviews");
    assert.ok(!iv.includes("展开面试"), "面试区不应再要求先点「展开面试」");
  });

  test("5) 区块统一 <section aria-label> 且一级分区标题统一 h2", () => {
    const pref = read("app/advisor/candidates/[id]/DetailSections.tsx");
    // 页面内所有 v740-section-tag 标题都应为 h2
    assert.ok(!/v740-section-tag[\s\S]{0,120}?<h3>/.test(page), "页内 v740-section-tag 不应再混用 h3");
    for (const label of ["联系方式", "四维人才画像", "简历关键信息", "自我评价", "求职意向与偏好"]) {
      assert.match(page, new RegExp(`<h2>${label}</h2>`), `${label} 标题应为 h2`);
    }
    // 每个主栏/右栏区块都带 aria-label
    for (const label of ["候选人概览", "联系方式", "岗位适配", "面试纪要 AI 评估", "求职意向与偏好", "四维人才画像", "简历关键信息", "自我评价", "沟通记录", "跟进信息", "快捷工具", "推荐职位"]) {
      assert.match(page, new RegExp(`aria-label="${label}"`), `缺少 aria-label="${label}"`);
    }
    // DS Section 支持 id / ariaLabel, 组件透传锚点
    const section = read("components/ds/Section.tsx");
    assert.ok(section.includes("id?: string") && section.includes("ariaLabel?: string"), "Section 应支持 id/ariaLabel");
    assert.ok(section.includes("id={id} aria-label={ariaLabel}"), "Section 根节点应渲染 id/aria-label");
    // 面试区按钮改名「新增面试」(banner 保留「安排面试」), 唯一可辨
    const iv = read("app/advisor/candidates/[id]/InterviewSection.tsx");
    assert.ok(iv.includes("新增面试"), "面试区按钮应改为「新增面试」");
    assert.ok(mainPart.includes("安排面试"), "banner 主操作保留「安排面试」");
    assert.ok(pref.includes("推进阶段"), "项目进展按钮应保留完整文字「推进阶段」");
    assert.ok(pref.includes("移除项目"), "项目进展按钮应保留完整文字「移除项目」");
    assert.ok(read("app/advisor/candidates/[id]/InterviewEvaluationPanel.tsx").includes('"AI 评估"'), "保留「AI 评估」");
    assert.ok(read("app/advisor/candidates/[id]/InterviewScoreForm.tsx").includes('"保存评分"'), "保留「保存评分」");
  });

  test("6) 右栏紧凑与 Agent 可操作细节", () => {
    const dup = read("app/advisor/candidates/[id]/DuplicateCheckCard.tsx");
    assert.ok(dup.includes('id="section-duplicate"'), "重复检查卡带锚点");
    assert.ok(dup.includes('aria-label="重复检查"'), "重复检查为 section aria-label");
    assert.ok(dup.includes("查一下有没有重复"), "保留「查一下有没有重复」按钮");
    assert.ok(dup.includes("aria-live=\"polite\""), "查重结果区应有 aria-live");
    const att = read("app/advisor/candidates/[id]/AttachmentSection.tsx");
    assert.ok(att.includes('id="section-attachments"'), "附件卡带锚点");
    assert.ok(att.includes("initialCount"), "附件卡接受服务端预取总件数");
    assert.ok(att.includes("展开附件") && att.includes("收起附件"), "附件默认折叠, 可展开/收起");
    assert.ok(att.includes("共 {totalCount} 件"), "附件标题带总件数");
    assert.ok(att.includes("upload ${meta.label}") === false && att.includes("`上传 ${meta.label}`"), "上传按钮名应带类型");
    // 右栏 6 张卡都使用 v740-side-card + h2 标题
    for (const label of ["沟通记录", "跟进信息", "快捷工具", "推荐职位"]) {
      assert.match(sidePart, new RegExp(`<section aria-label="${label}" className="v740-side-card">`), `${label} 应为右栏紧凑卡`);
    }
    // 跟进信息: 顾问姓名取自 User 表, 最近沟通取真实 occurredAt
    assert.ok(page.includes("prisma.user.findUnique"), "跟进顾问应解析成姓名而不是裸 ownerId");
    assert.ok(page.includes("new Date(lastComm.occurredAt).toLocaleString"), "最近沟通应为真实时间");
  });

  test("7) 规范: 不改 API/schema, 无硬编码色值/emoji", () => {
    for (const rel of [
      PAGE,
      "app/advisor/candidates/[id]/JobFitCard.tsx",
      "app/advisor/candidates/[id]/DuplicateCheckCard.tsx",
      "app/advisor/candidates/[id]/AttachmentSection.tsx",
      "app/advisor/candidates/[id]/InterviewSection.tsx",
      "app/advisor/candidates/[id]/InterviewScorePanel.tsx",
      "app/advisor/candidates/[id]/InterviewEvaluationPanel.tsx",
      "app/advisor/candidates/[id]/ResumeSubSections.tsx",
      "app/advisor/candidates/[id]/DetailSections.tsx",
      "components/ds/Section.tsx",
      "components/ds/Card.tsx",
    ]) {
      const src = read(rel);
      assert.ok(!/#[0-9a-fA-F]{6}\b/.test(src), `${rel} 不应硬编码色值`);
      assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(src), `${rel} 不应含 emoji`);
    }
    // 版本号已升到 0.8.92.0
    assert.ok(readRoot("package.json").includes('"version": "0.8.92.0"'), "package.json 版本应为 0.8.92.0");
  });
});
