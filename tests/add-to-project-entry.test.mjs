// 「加入项目」入口 回归测试 (2026-12-14)
//
// 起因 (维护者 12-14): 「以这位为例, 两个页面都没有 加入项目 的按钮」
//
// 实测确认的三个事实 (生产库 + 生产接口):
//   1) 毛雨汐 ownerId = u-9 = 当前登录人 (维护者本人)
//      ⇒ 旧代码 `c.ownerId === me.id ? "已是您的" : (按钮)` 走的是「已是您的」分支,
//        **按钮整个不渲染** —— 自己负责的候选人反而加不了项目。
//   2) 详情页只显示「已加入 0 个项目」这个数字, 没有任何可点入口;
//      列表页 (/advisor/candidates) 干脆**没有操作列**。
//   3) 端点权限实测:
//      POST /api/public-pool/candidates/[id]/add-to-project  → admin 返 **403 role_forbidden**
//      POST /api/projects/[id]/candidates                     → admin 返 **200 created**
//      ⇒ 维护者拍板: 用后者, 谁在用都能加。
//
// 本文件锁:
//   A) 三个页面都有「加入项目」入口, 且**不按 owner 隐藏**;
//   B) 走的是能通的那个端点 (POST /api/projects/[id]/candidates);
//   C) 列表页表头有「操作」列, 空状态的 colSpan 同步 (加了一列 ⇒ 9→10)。
//
// 运行: node --test tests/add-to-project-entry.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const jiti = getJiti();
const R = path.join(PROJECT_ROOT, "src");

const read = (rel) => readFileSync(path.join(R, rel), "utf8");

describe("「加入项目」入口 (2026-12-14)", () => {
  test("共用组件存在, 且走实测能通的那个端点", () => {
    const src = read("components/AddToProjectButton.tsx");
    assert.ok(
      src.includes("/api/projects/${encodeURIComponent(selectedProjectId)}/candidates"),
      "应调 POST /api/projects/[id]/candidates (实测 admin 身份 200 成功)",
    );
    // 只看代码行 (注释里提到旧端点是为了说明取舍, 不该误判)
    const code = src
      .split("\n")
      .filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*"))
      .join("\n");
    assert.ok(
      !code.includes("add-to-project"),
      "代码里不应再用 /add-to-project (实测对 admin 返 403 role_forbidden)",
    );
    assert.ok(src.includes("method: \"POST\""), "应为 POST");
    assert.ok(src.includes("candidateId"), "应传 candidateId");
  });

  test("共用组件: 项目列表在打开弹窗时才拉 (不在列表里给每行发请求)", () => {
    const src = read("components/AddToProjectButton.tsx");
    const fetchIdx = src.indexOf("fetch(\"/api/advisor/projects");
    const openIdx = src.indexOf("const openModal");
    assert.ok(openIdx > 0 && fetchIdx > openIdx, "拉项目列表的请求应在 openModal 里");
    assert.ok(
      src.includes("const [open, setOpen] = useState(false)"),
      "弹窗应默认关闭 (不打开就不请求)",
    );
  });

  test("共用组件: 没有项目时给出明确提示, 不让用户对着空下拉发呆", () => {
    const src = read("components/AddToProjectButton.tsx");
    assert.ok(
      src.includes("暂无可加入的项目"),
      "应提示暂无可加入的项目",
    );
    assert.ok(
      src.includes("projects.length === 0"),
      "应处理项目列表为空的情况",
    );
  });

  test("共用组件: 错误信息透传给用户 (409 已在项目 / Offer 锁定都有明确 message)", () => {
    const src = read("components/AddToProjectButton.tsx");
    assert.ok(src.includes("j?.message || j?.error"), "应优先展示后端返回的 message");
    assert.ok(src.includes("setError("), "应有错误展示状态");
  });

  test("候选人详情页: banner 的「已加入 N 个项目」旁边有按钮", () => {
    const src = read("app/advisor/candidates/[id]/page.tsx");
    assert.ok(
      src.includes("已加入 {initialProjectProgress.length} 个项目"),
      "应保留「已加入 N 个项目」提示",
    );
    assert.ok(
      src.includes("<AddToProjectInline"),
      "「已加入 N 个项目」旁应有「加入项目」按钮",
    );
    assert.ok(
      src.includes('import { AddToProjectInline } from "./AddToProjectInline"'),
      "应 import AddToProjectInline",
    );
  });

  test("候选人详情页: 只有一处「加入项目」入口 (旧 ClaimButton 已移除)", () => {
    const src = read("app/advisor/candidates/[id]/page.tsx");
    // 12-14 实机验收发现详情页有两个一模一样的「加入项目」按钮:
    //   banner 旁 (AddToProjectInline) + 「跟进顾问」旁的旧 ClaimButton。
    // 同一页两个同名按钮会让人以为功能不同, 只保留 banner 旁那处。
    assert.ok(
      !src.includes("<ClaimButton") && !src.includes('from "./ClaimButton"'),
      "详情页不该再引用 ClaimButton —— 会跟 banner 旁那个重复",
    );
    assert.ok(
      src.includes("<AddToProjectInline"),
      "保留的那处 (banner 旁) 必须还在",
    );
    assert.equal(
      (src.match(/<AddToProjectInline/g) || []).length,
      1,
      "详情页「加入项目」入口应恰好一处",
    );
  });

  test("候选人列表页: 有「操作」列, 空状态 colSpan 同步", () => {
    const src = read("app/advisor/candidates/CandidatesFilter.tsx");
    assert.ok(src.includes("pg-col-action"), "表头应有操作列");
    assert.ok(src.includes("<AddToProjectButton"), "行内应有加入项目按钮");
    assert.ok(
      src.includes('colSpan={10}'),
      "空状态 colSpan 要跟列数一致 (加了操作列 ⇒ 9→10)",
    );
    assert.ok(
      !src.includes('colSpan={9}'),
      "旧的 colSpan={9} 会让空行少占一格",
    );
  });

  test("公共人才库: 「加入项目」不再对「已是您的」隐藏", () => {
    const src = read("app/advisor/public-pool/PublicPoolClient.tsx");
    assert.ok(
      src.includes("<AddToProjectButton"),
      "应使用共用组件",
    );
    assert.ok(
      !src.includes("c.ownerId === me.id ? ("),
      "不能再把整块按钮包在 owner 判断里",
    );
    assert.ok(
      src.includes("{c.ownerId === me.id && <span className=\"adv-sub\">已是您的</span>}"),
      "「已是您的」应只作为提示, 不再顶替按钮",
    );
  });

  test("三个入口指向同一个共用组件 (不再各写一份弹窗)", () => {
    const btn = read("components/AddToProjectButton.tsx");
    const detail = read("app/advisor/candidates/[id]/page.tsx");
    const list = read("app/advisor/candidates/CandidatesFilter.tsx");
    const pool = read("app/advisor/public-pool/PublicPoolClient.tsx");
    for (const [name, src] of [["详情页", detail], ["列表页", list], ["公共人才库", pool]]) {
      assert.ok(
        src.includes("AddToProject"),
        `${name} 应引用共用的 AddToProject* 组件`,
      );
    }
    // 公共人才库里旧的 modal 不该还在
    assert.ok(
      !pool.includes("handleConfirmAddToProject"),
      "公共人才库旧的「加入项目」modal 已移到共用组件, 这里不该还有残留",
    );
    assert.ok(
      !pool.includes("add-to-project`"),
      "公共人才库不该再直连 /add-to-project 端点",
    );
    assert.ok(btn.includes("createPortal"), "共用组件的弹窗应继续用 createPortal (修 stacking context)");
  });
});
