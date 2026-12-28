// 「加入项目」三处补入口 + 保存后刷新 回归测试 (2026-12-14 晚)
//
// 起因 (外部 Agent 12-14 反馈):
//   「项目详情页『从公共人才库或我的候选人加入』只是链接到列表;
//     『岗位适配排序-全库』里每行来源只显示『库内未加入』标签, 没有『加入』按钮;
//     候选人列表批量操作里也没有『加入项目』。这一步目前卡住, 没打通。」
//   以及「保存后页面不刷新, 要手动 reload 才看到更新」。
//
// 本文件锁:
//   A) 项目详情页空状态有「加入候选人」选择器 (不再只是两个死链接);
//   B) 岗位适配排序-全库 每行未加入的人有「加入」按钮, 直连当前项目;
//   C) 候选人列表批量操作栏有「加入项目」;
//   D) 三处都走实测能通的 POST /api/projects/[id]/candidates;
//   E) 简历编辑保存后触发 router.refresh() (否则基础信息改动要手动 reload 才可见);
//
// 运行: node --test tests/add-to-project-entries-round2.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");

describe("「加入项目」补入口 + 保存后刷新 (2026-12-14 晚)", () => {
  test("A) 项目详情页: 空状态有「加入候选人」选择器, 不再只是死链接", () => {
    const page = read("app/advisor/projects/[id]/page.tsx");
    assert.ok(
      page.includes("<AddCandidatePicker"),
      "项目候选人空状态应有 AddCandidatePicker (当场搜人并加入)",
    );
    assert.ok(
      page.includes('from "./AddCandidatePicker"'),
      "应 import AddCandidatePicker",
    );
    // 原来的两个链接保留为「也可以去别处看看」, 但不再是唯一入口
    assert.ok(
      page.includes("/advisor/public-pool"),
      "公共人才库链接应保留 (只是不再是唯一路径)",
    );
  });

  test("A2) AddCandidatePicker: 搜人 + 逐个加入当前项目", () => {
    const src = read("app/advisor/projects/[id]/AddCandidatePicker.tsx");
    assert.ok(src.includes("/api/candidates/search"), "应调候选人搜索端点");
    assert.ok(
      src.includes("projectId={projectId}"),
      "应把当前项目 id 传给 AddToProjectButton (直连本项目, 不再弹项目选择器)",
    );
    // 2026-12-14 实测踩坑: 项目详情页是 client component, 数据在 useEffect([projectId]) 里拉,
    //   router.refresh() 不会重跑那个 useEffect ⇒ 加入成功但页面计数还是 0。
    //   正解是让父组件把 load() 传进来。
    assert.ok(
      !src.includes("useRouter"),
      "不能用 router.refresh() —— 父页是 client component, refresh 不会重跑它的 useEffect",
    );
    assert.ok(src.includes("onChanged"), "应通过 onChanged 回调让父组件重拉数据");
    assert.ok(
      !src.includes("pg-mini-table"),
      "不要用不存在的 CSS 类 (设计系统里没有 pg-mini-table)",
    );
  });

  test("A3) 项目详情页把 load 传给 AddCandidatePicker", () => {
    const page = read("app/advisor/projects/[id]/page.tsx");
    assert.ok(
      page.includes("onChanged={load}"),
      "应把 load() 传进去, 否则加入成功后项目候选人计数不会变",
    );
  });

  test("B) 岗位适配排序-全库: 未加入的行有「加入」按钮", () => {
    const page = read("app/advisor/projects/[id]/fit/page.tsx");
    assert.ok(
      page.includes("<AddToThisProjectButton"),
      "「库内未加入」的行应有加入按钮",
    );
    assert.ok(
      page.includes('from "./AddToThisProjectButton"'),
      "应 import AddToThisProjectButton",
    );
    // 标签本身要保留 —— 顾问需要知道这人是库里的、还没进项目
    assert.ok(page.includes("库内未加入"), "「库内未加入」标签应保留");
  });

  test("B2) AddToThisProjectButton: 直连当前项目, 成功后刷新", () => {
    const src = read("app/advisor/projects/[id]/fit/AddToThisProjectButton.tsx");
    assert.ok(src.includes("projectId={projectId}"), "应把当前项目 id 传下去");
    assert.ok(src.includes("router.refresh()"), "成功后应刷新排序与计数");
  });

  test("C) 候选人列表: 批量操作栏有「加入项目」", () => {
    const src = read("app/advisor/candidates/CandidatesFilter.tsx");
    assert.ok(src.includes("<BatchAddToProjectButton"), "批量操作栏应有加入项目");
    assert.ok(
      src.includes("candidateIds={Array.from(selectedIds)}"),
      "应把当前勾选的人传进去",
    );
  });

  test("C2) BatchAddToProjectButton: 逐个加入 + 正确区分「已在项目」与「Offer 锁定」", () => {
    const src = read("components/BatchAddToProjectButton.tsx");
    assert.ok(
      src.includes("/api/projects/${encodeURIComponent(selectedProjectId)}/candidates"),
      "应调实测能通的 POST /api/projects/[id]/candidates",
    );
    // 2026-12-14 核对源码后修正: already_in_project 是 200 + ok:true + action,
    // 只有 candidate_in_offer 才是 409。两者语义完全不同, 不能混为一谈。
    assert.ok(
      src.includes('j.action === "already_in_project"'),
      "「已在项目中」要按 action 字段判断 (它是 200, 不是 409)",
    );
    assert.ok(
      src.includes("r.status === 409"),
      "409 (Offer 锁定) 要单独处理",
    );
    assert.ok(
      src.includes("failed.push"),
      "Offer 锁定属于真没加成, 必须进失败列表让人知道",
    );
    assert.ok(src.includes("skipped"), "应有「已在项目中跳过」的计数");
  });

  test("D) 共用组件支持 projectId 直连模式", () => {
    const src = read("components/AddToProjectButton.tsx");
    assert.ok(
      src.includes("projectId?: string;"),
      "AddToProjectButton 应支持传入已知项目 id",
    );
    assert.ok(
      src.includes("if (projectId)"),
      "传了 projectId 就应直接加入, 不弹项目选择器",
    );
    assert.ok(
      src.includes("createPortal"),
      "弹窗模式仍应继续用 createPortal (修 stacking context)",
    );
  });

  test("E) 简历编辑保存后: 触发 router.refresh()", () => {
    const src = read("app/advisor/candidates/[id]/ResumeSubSections.tsx");
    assert.ok(
      src.includes('import { useRouter } from "next/navigation"'),
      "应引入 useRouter",
    );
    assert.ok(
      src.includes("router.refresh()"),
      "保存后必须 refresh —— 基础信息渲染在父级 server component 里, 只 fetchList 刷不到",
    );
    assert.ok(
      src.includes("fetchList();"),
      "子表本身仍要重拉 (fetchList 不能去掉)",
    );
  });
});
