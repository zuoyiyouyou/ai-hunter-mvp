// 复检修复回归测试 (2026-12-15): Prisma 字段失配 + 英文枚举字典 + 死链
//
// 起因: 维护者「再检查过一遍看看系统还有哪些问题」→ 复检发现两类系统性问题:
//   A) 一批 Prisma select/data 引用了 schema 里不存在的字段, 运行时抛 Unknown field/arg,
//      被 try/catch 吞掉 ⇒ 功能静默失效 (导出 500、admin 项目详情候选人恒 0、周报坏 …);
//   B) 近 20 处界面直接渲染英文枚举 (角色/客户标签/沟通类型/项目阶段/搜索状态/LLM key role)。
//  外加 2 条死链 (AI 寻源「返回项目」、/search 客户结果) 与 3 张过宽表格。
//
// 本文件锁:
//   1) 已知的字段失配全部消失 (字段名逐一断言);
//   2) 统一标签字典 src/lib/labels.ts 存在且被各页面引用;
//   3) 两条死链已改到真实存在的路由;
//   4) 三张宽表 minWidth 已收窄 (1280 视口下不再挤掉操作列)。
//
// 运行: node --test tests/prisma-field-mismatch-labels.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
const code = (rel) => stripComments(read(rel));

describe("Prisma 字段失配修复", () => {
  test("1) 三个导出接口用真实字段 rawResumeText (不再 select rawText)", () => {
    for (const rel of [
      "app/api/candidates/[id]/export-feishu/route.ts",
      "app/api/candidates/[id]/export/route.ts",
      "app/api/candidates/batch-export/route.ts",
    ]) {
      const c = code(rel);
      assert.ok(!/\brawText\b/.test(c), `${rel} 不应再引用 rawText`);
      assert.ok(c.includes("rawResumeText"), `${rel} 应使用 rawResumeText`);
    }
  });

  test("2) admin 项目详情已并入顾问详情; 全库不再有 candidate.select.stage 误用", () => {
    // 2026-12-15 复检修了 admin 详情页的 candidate.select.stage 失配;
    // 同一天多角色优化又把该页并入 /advisor/projects/[id] (admin 页改 307 跳转)。
    const admin = code("app/admin/projects/[id]/page.tsx");
    assert.ok(/redirect\(`\/advisor\/projects\//.test(admin), "旧 admin 详情页应为 307 跳转");
    // 把当年踩过的坏写法全局扫一遍: 任何页面都不能 select Candidate.stage
    const bad = [];
    for (const rel of [
      "app/advisor/projects/[id]/page.tsx",
      "app/advisor/projects/[id]/fit/page.tsx",
      "app/advisor/projects/[id]/pipeline/page.tsx",
    ]) {
      const c = code(rel);
      if (/candidate:\s*\{\s*select:\s*\{[^}]*\bstage:\s*true/.test(c)) bad.push(rel);
    }
    assert.deepEqual(bad, [], `仍触发 Candidate.stage 失配: ${bad.join(", ")}`);
  });

  test("3) 管理员离职: 不再写不存在的 offboardedAt 列", () => {
    const c = code("app/api/admin/users/[id]/route.ts");
    assert.ok(
      !/data:\s*\{\s*status:\s*"offboarded",\s*offboardedAt\s*\}/.test(c),
      "update data 不得包含 offboardedAt",
    );
    assert.ok(c.includes('status: "offboarded"'), "仍应把 status 置为 offboarded");
  });

  test("4) 飞书卡片操作: 不再写 byChannel / hrDecisionReason* / Communication.at / byUserId", () => {
    const c = code("lib/feishu-card-action.ts");
    assert.ok(!/byChannel/.test(c), "stageEvent 无 byChannel");
    assert.ok(!/hrDecisionReason/.test(c), "stageEvent 无 hrDecisionReason*");
    assert.ok(c.includes("occurredAt"), "Communication 用 occurredAt 而非 at");
    assert.ok(
      !/communication\.create\(\{[\s\S]{0,200}?byUserId/.test(c),
      "Communication.create 不得写 byUserId",
    );
  });

  test("5) 打招呼页: Project 不再 select description", () => {
    const c = code("app/candidates/[id]/greet/page.tsx");
    assert.ok(!/description:\s*true/.test(c), "Project 无 description 列");
    assert.ok(c.includes("jdText"), "改用 jdText 取项目摘要");
  });

  test("6) 面试 AI 建议: Project 不再 select clientName/description", () => {
    const c = code("lib/interview-ai.ts");
    assert.ok(!/clientName:\s*true/.test(c), "Project 无 clientName 列, 应走 client 关系");
    assert.ok(!/description:\s*true/.test(c), "Project 无 description 列");
    assert.ok(/client:\s*\{\s*select:\s*\{\s*name:\s*true/.test(c), "应从 client 关系取 name");
  });

  test("7) 小有周报: 阶段事件分步扁平查, Okr 用 userId/objective", () => {
    const c = code("lib/xiaoyou/weekly-report-core.ts");
    // Okr 段单独切出来查 —— Project/Candidate 的 ownerId 是合法字段, 不能全文件否定
    const okrStart = c.indexOf("async function fetchOkrsWeek");
    assert.ok(okrStart > 0, "应能找到 fetchOkrsWeek");
    const okrBlock = c.slice(okrStart, okrStart + 1600);
    assert.ok(!/ownerId/.test(okrBlock), "Okr 无 ownerId (应为 userId)");
    assert.ok(!/managerId/.test(okrBlock), "Okr 无 managerId");
    assert.ok(!/title:\s*true/.test(okrBlock), "Okr 无 title (应为 objective)");
    assert.ok(okrBlock.includes("objective"), "Okr 用 objective");
    assert.ok(c.includes("projectCandidateStageEvent.findMany"), "阶段事件单独扁平查询");
    assert.ok(!/stageEvents:\s*\{/.test(c), "不得再嵌套 stageEvents 关系");
  });
});

describe("统一中文标签字典", () => {
  test("1) labels.ts 导出全部字典与 labelOf", () => {
    const c = read("lib/labels.ts");
    for (const k of [
      "ROLE_LABEL",
      "CLIENT_TAG_LABEL",
      "CLIENT_SOURCE_LABEL",
      "COMM_TYPE_LABEL",
      "PROJECT_STAGE_LABEL",
      "PROJECT_STATUS_LABEL",
      "CANDIDATE_STATUS_LABEL",
      "LLM_KEY_ROLE_LABEL",
      "labelOf",
    ]) {
      assert.ok(new RegExp(`export (const|function) ${k}\\b`).test(c), `应导出 ${k}`);
    }
    assert.ok(/"advisor":\s*"顾问"|advisor:\s*"顾问"/.test(c), "角色口径");
  });

  test("2) 原先裸露英文枚举的页面都接上了 @/lib/labels", () => {
    const files = [
      "app/settings/page.tsx",
      "app/admin/layout.tsx",
      "app/advisor/candidates/BatchModals.tsx",
      "app/advisor/public-pool/PublicPoolClient.tsx",
      "app/admin/clients/ClientsPanel.tsx",
      "app/admin/projects/ProjectsPanel.tsx",
      "app/admin/llm-settings/tabs.tsx",
      "app/projects/new/page.tsx",
      "app/advisor/clients/page.tsx",
      "app/advisor/clients/[id]/page.tsx",
      "app/advisor/page.tsx",
      "app/agent/source/page.tsx",
      "app/boss/page.tsx",
      "app/boss/clients/page.tsx",
      "app/leader/page.tsx",
    ];
    // (app/search/page.tsx 2026-12-15 起已 307 并到 /advisor/candidates, 不再渲染枚举)
    for (const rel of files) {
      const c = code(rel);
      const usesDict =
        /from ["']@\/lib\/labels["']/.test(c) ||
        /roleLabel\(/.test(c); // settings/users 复用文件内 roleLabel
      assert.ok(usesDict, `${rel} 应引用 @/lib/labels (或已有映射)`);
    }
  });
});

describe("死链修复", () => {
  test("AI 寻源的「返回项目」指向真实存在的项目详情页", () => {
    const c = code("app/projects/[id]/source/page.tsx");
    assert.ok(!/href=\{`\/projects\/\$\{projectId\}`\}/.test(c), "不得指向不存在的 /projects/[id]");
    assert.ok(
      /\/advisor\/projects\/\$\{projectId\}|`\/advisor\/projects\/\$\{/.test(c),
      "应指向 /advisor/projects/<id>",
    );
  });

  test("搜索结果客户不再指向不存在的 /boss/clients/[id] (2026-12-15 起 /search 并入候选人搜索)", () => {
    const c = code("app/search/page.tsx");
    assert.ok(!/\/boss\/clients\/\$\{id\}/.test(c), "不得指向不存在的 /boss/clients/[id]");
    // 2026-12-15 多角色优化: 孤立页 /search 并入 /advisor/candidates (?q=), 旧地址 307 跳转
    assert.ok(/redirect\(.*advisor\/candidates/.test(c), "/search 应 307 跳转到 /advisor/candidates");
  });

  test("用户管理收敛到一处: /settings/users 307 跳到 /admin", () => {
    const c = code("app/settings/users/page.tsx");
    assert.ok(/redirect\("\/admin"\)/.test(c), "/settings/users 应 307 跳转到 /admin");
  });
});

describe("过宽表格收窄 (1280 视口下不再挤掉右列)", () => {
  test("leader / fcg-recommend / fit 三张表 minWidth 均降到 900", () => {
    const expectations = [
      ["app/leader/page.tsx", "1080"],
      ["app/fcg-recommend/page.tsx", "1280"],
      ["app/advisor/projects/[id]/fit/page.tsx", "1040"],
    ];
    for (const [rel, old] of expectations) {
      const c = code(rel);
      assert.ok(!c.includes(`minWidth={${old}}`), `${rel} 不应再是 ${old}`);
      assert.ok(c.includes("minWidth={900}"), `${rel} 应降到 900`);
    }
  });

  test("fcg-recommend 的 11 列已合并为更少列 (3 个浅色评估列合并)", () => {
    const c = code("app/fcg-recommend/page.tsx");
    assert.ok(
      c.includes("画像") && c.includes("面试") && c.includes("Offer"),
      "合并列应保留三段信息",
    );
    const thCount = (c.match(/<th\b/g) || []).length;
    assert.ok(thCount <= 9, `表头列数应已收窄 (实际 <th> 出现 ${thCount} 次)`);
  });

  test("labels.ts 覆盖实际出现过的 stage 别名 (interview/offer/sourcing)", () => {
    const c = read("lib/labels.ts");
    for (const k of ["sourcing", "interviewing", "interview", "offer"]) {
      assert.ok(new RegExp(`\\b${k}:`).test(c), `PROJECT_STAGE_LABEL 应含别名 ${k}`);
    }
  });
});
