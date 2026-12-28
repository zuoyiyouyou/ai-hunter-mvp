// 低风险界面批改回归测试 (2026-12-21 第四批)
//
// 按审计清单做的低风险收口（3 个子 Agent 并行）：
//   W1 候选人详情: 两处 href="#" 死链移除；stage/active 读真实 Candidate.status；
//      去掉「可考虑远程」「1 个月内」「已脱敏展示」等假兜底；owner 兜底改「未分配」；
//      TalentProfileCard 两栏 grid 响应式 + 旧语义 token 换 --ds-*-ink；
//      JobFitCard padding 16→20；
//      ResumeEditorModal 本地 Field → ds Field + role=dialog/aria-modal/Esc；
//      BatchInterviewButton 加 dialog 语义/Esc/关闭 aria-label，去掉「耗时 Nms」与 ✓/✗；
//   W2 候选人列表: batch 操作 window.location.reload → router.refresh；
//      删掉 6 行 mock 筛选（行业/职能/学历/简历推荐/客户面试/项目阶段）；
//      分组「我的候选人」按 owner 过滤；拥有者列真实姓名；删除死按钮「导出」「新建分组」；
//      advisor 工作台: getGreeting 问候语、startOfWeek 本周口径、待办真实 count、
//      我的项目按 owner/mainConsultant 过滤、项目行/面试行可点、空态 EmptyState、stat-card → StatTile；
//      PendingTasksBoard: priClass 对齐 CSS(p0/p1/p2) + 高/中/低 + aria-label + 页内错误提示；
//   W3 design-system.css: .ds-pagehead__actions 可换行；移动端侧栏关闭态 visibility hidden；
//      3 个详情页 loading.tsx（PageSkeleton form）；项目详情去掉内部 userId 展示。
//
// 运行: node --test tests/low-risk-ui-batch.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

describe("低风险界面批改 (2026-12-21 第四批)", () => {
  test("1) 候选人详情: 死链移除 / 真实状态 / 去假兜底", () => {
    const page = stripComments(read("src/app/advisor/candidates/[id]/page.tsx"));
    assert.ok(!page.includes('href="#"'), "不应再有 href=\"#\" 死链");
    assert.ok(!page.includes("可考虑远程"), "去掉写死的可考虑远程");
    assert.ok(!page.includes("已脱敏展示"), "电话副标不应写已脱敏展示");
    assert.ok(!page.includes('availableIn || "1 个月内"'), "到岗时间不应兜底 1 个月内");
    assert.ok(page.includes("STATUS_TO_STAGE"), "stage 应按真实 Candidate.status 映射");
    assert.ok(!page.includes('stage: "sourced" as const'), "不再写死 stage=sourced");
    assert.ok(page.includes('ownerName || "未分配"'), "owner 兜底应为未分配");
    const profile = stripComments(read("src/app/advisor/candidates/[id]/TalentProfileCard.tsx"));
    // 2026-12-21: 网格内联样式迁入 ai.css 的 .tpc-sw-grid
    const aiCss = read("src/app/pages/ai.css");
    assert.ok(profile.includes("tpc-sw-grid"), "TalentProfileCard 网格应使用 tpc-sw-grid 类");
    const swGridRule = (aiCss.match(/\.tpc-sw-grid\s*\{[^}]*\}/) || [""])[0];
    assert.ok(swGridRule.includes("repeat(auto-fit, minmax(160px, 1fr))"), "两栏网格应响应式可堆叠");
    for (const f of ["TalentProfileCard", "JobFitCard", "InterviewEvaluationPanel"]) {
      const code = stripComments(read(`src/app/advisor/candidates/[id]/${f}.tsx`));
      assert.ok(!/var\(--(success|warning|danger)\)/.test(code), `${f} 不应再用旧语义 token`);
      assert.ok(/var\(--ds-(ok|warn|danger)-ink\)/.test(code), `${f} 应使用 --ds-*-ink token`);
    }
    const fit = stripComments(read("src/app/advisor/candidates/[id]/JobFitCard.tsx"));
    // 2026-12-21: padding 已迁入 ai.css 的 .jfc-card
    const jfcRule = (aiCss.match(/\.jfc-card\s*\{[^}]*\}/) || [""])[0];
    assert.ok(fit.includes("jfc-card"), "JobFitCard 应使用 jfc-card 类");
    assert.ok(jfcRule.includes("padding: 20px"), "JobFitCard 内边距应与 ds-card__bd 一致 20");
  });

  test("2) 两个手写 Modal: ds Field + dialog 语义 + Esc + 清理开发文案", () => {
    const resume = stripComments(read("src/app/advisor/candidates/[id]/ResumeEditorModal.tsx"));
    assert.ok(resume.includes('import { Field } from "@/components/ds"'), "应改用 ds Field");
    assert.ok(!/function Field\s*\(/.test(resume), "本地 Field 应已删除");
    assert.ok(resume.includes('role="dialog"') && resume.includes('aria-modal="true"'), "应补 dialog 语义");
    assert.ok(resume.includes("Escape"), "应支持 Esc 关闭");

    const batch = stripComments(read("src/app/advisor/candidates/BatchInterviewButton.tsx"));
    assert.ok(batch.includes('role="dialog"') && batch.includes('aria-modal="true"'), "批量排面试弹层应有 dialog 语义");
    assert.ok(batch.includes('aria-label="关闭"'), "关闭按钮应有 aria-label");
    assert.ok(batch.includes("Escape"), "应支持 Esc 关闭");
    assert.ok(!batch.includes("耗时 {"), "不应把耗时 ms 展示给用户");
    assert.ok(!/[✓✗]/.test(batch), "结果不应再用 ✓/✗ 字符");
  });

  test("3) 候选人列表与工作台: 真实筛选/拥有者/刷新/口径/ds 组件", () => {
    const filter = stripComments(read("src/app/advisor/candidates/CandidatesFilter.tsx"));
    assert.ok(!filter.includes("window.location.reload"), "批量操作应改 router.refresh 不再整页 reload");
    assert.ok(filter.includes("router.refresh()"), "应使用 router.refresh()");
    for (const gone of ["简历推荐", "客户面试", "项目阶段", "新建分组"]) {
      assert.ok(!filter.includes(gone), "应移除未实现的死筛选项/死入口: " + gone);
    }
    assert.ok(filter.includes("ownerName"), "拥有者列应使用真实 ownerName");
    assert.ok(!filter.includes(">维护者<"), "不应硬编码拥有者维护者");
    assert.ok(filter.includes("currentUserId"), "我的候选人分组应基于 currentUserId 过滤");
    assert.ok(!filter.includes(">导出</button>"), "删除无事件的导出按钮");

    const advisor = stripComments(read("src/app/advisor/page.tsx"));
    assert.ok(advisor.includes("getGreeting"), "问候语应按时段（getGreeting）");
    assert.ok(!advisor.includes("张伟"), "不应再有硬编码人名兜底");
    assert.ok(advisor.includes("startOfWeek"), "本周面试/新增应按本周起点");
    assert.ok(advisor.includes("mainConsultantId"), "我的项目应按 owner/主顾问过滤");
    assert.ok(advisor.includes("<StatTile"), "stat-card 应用 ds StatTile");
    assert.ok(advisor.includes("adv-stat-link"), "StatTile 链接外壳用 adv-stat-link");
    assert.ok(!advisor.includes("wb3-stat-card"), "不应再用 wb3-stat-card");
    assert.ok(advisor.includes("<EmptyState"), "空态应用 ds EmptyState");
    assert.ok(advisor.includes("/advisor/projects/${p.id}"), "我的项目行应可点进项目详情");
    assert.ok(advisor.includes("/advisor/candidates/${iv.candidateId}"), "今日面试行应可点进候选人");
    assert.ok(advisor.includes("pendingTasksTotal"), "待办数应为真实 count 而非列表长度");

    const pending = stripComments(read("src/app/advisor/PendingTasksBoard.tsx"));
    assert.ok(!pending.includes("alert("), "待办失败提示不应再用原生 alert");
    assert.ok(!pending.includes('"p3"'), "不应再生成未定义的 pri p3");
    assert.ok(pending.includes('"p0"') && pending.includes('"p1"') && pending.includes('"p2"'), "优先级别应映射到 CSS 已有的 p0/p1/p2");
    assert.ok(!pending.includes(">P{t.priority}<"), "不应再直接显示 P8 这种原始数字");
    assert.ok(pending.includes("aria-label"), "checkbox 应有 aria-label");
  });

  test("4) CSS/loading/项目详情: 页头换行 + 侧栏焦点 + loading + 去内部 id", () => {
    const ds = read("src/app/design-system.css");
    const idx = ds.indexOf(".ds-pagehead__actions {");
    assert.ok(idx !== -1, "应有 .ds-pagehead__actions");
    const block = ds.slice(idx, ds.indexOf("}", idx));
    assert.ok(block.includes("flex-wrap: wrap"), "页头 actions 应可换行");
    // 移动端侧栏关闭态 visibility hidden
    assert.ok(/visibility:\s*hidden/.test(ds), "移动端侧栏关闭态应 visibility hidden");
    assert.ok(/\.h-sidebar\.is-drawer-open[\s\S]{0,200}visibility:\s*visible/.test(ds), "侧栏打开态应 visible");

    for (const rel of [
      "src/app/advisor/candidates/[id]/loading.tsx",
      "src/app/advisor/projects/[id]/loading.tsx",
      "src/app/fcg-recommend/[id]/loading.tsx",
    ]) {
      assert.ok(existsSync(path.join(PROJECT_ROOT, rel)), "应新增 " + rel);
      const code = read(rel);
      assert.ok(code.includes("PageSkeleton") && code.includes('variant="form"'), rel + " 应使用 PageSkeleton form");
    }
    const proj = stripComments(read("src/app/advisor/projects/[id]/page.tsx"));
    assert.ok(!proj.includes("成员编号"), "成员表不应展示内部成员编号(userId)");
    assert.ok(proj.includes("memberUserName"), "加入人应解析为姓名");
    assert.ok(!proj.includes("(${u.id})"), "下拉选项不应拼接内部 userId");
  });
});
