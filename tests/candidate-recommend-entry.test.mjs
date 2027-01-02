// 候选人详情「推荐报告」入口 + 推荐报告新建页带参预填 回归测试 (2026-12-15)
//
// 起因 (维护者 12-15): 「候选人详情页面没有 推荐报告 按钮」
//
// 核实后的事实:
//   - 候选人详情页顶部只有 拨打电话/安排面试/加为好友/收藏/下载简历, 没有去推荐报告的入口;
//   - /fcg-recommend/new 原本既不读 URL 参数 (无法从候选人详情带参进入), 拉候选人下拉用的
//     `/api/candidates?limit=50` 与预填简历用的 `/api/candidates/[id]` 两个路由都不存在
//     (实测生产均 404) ⇒ 候选人下拉为空、选人也不会填简历文本。
//
// 本文件锁:
//   1) 候选人详情页顶部有「推荐报告」Link → /fcg-recommend/new?candidateId=<id>(+ 有项目时 projectId);
//   2) /fcg-recommend/new 读 searchParams 预填 candidateId/projectId, 拉简历原文(截 10000 字),
//      选项目时用项目客户名预填客户名;
//   3) 新增 GET /api/candidates 与 GET /api/candidates/[id]: requireUser + #6 scope,
//      后者返回 rawResumeText;
//   4) 页面不硬编码色值、无 emoji。
//
// 运行: node --test tests/candidate-recommend-entry.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");

const DETAIL_PAGE = "app/advisor/candidates/[id]/page.tsx";
const NEW_PAGE = "app/fcg-recommend/new/page.tsx";
const LIST_API = "app/api/candidates/route.ts";
const ITEM_API = "app/api/candidates/[id]/route.ts";

describe("候选人详情「推荐报告」入口 (2026-12-15)", () => {
  test("1) 详情页顶部操作区有「推荐报告」按钮, 带 candidateId 与(有项目时)projectId", () => {
    const src = read(DETAIL_PAGE);
    assert.ok(src.includes("推荐报告"), "顶部按钮文案「推荐报告」");
    assert.ok(
      src.includes("/fcg-recommend/new?candidateId=${encodeURIComponent(dbCandidate.id)}"),
      "应跳 /fcg-recommend/new 并带 candidateId",
    );
    assert.ok(src.includes("initialProjectProgress[0]?.projectId"), "有项目时带上第一个项目 id");
    assert.ok(src.includes("projectId=${encodeURIComponent(initialProjectProgress[0].projectId)}"), "projectId 需编码");
  });

  test("2) 新建报告页读 URL 参数预填候选人/项目/简历, 并修掉 404 的候选人下拉", () => {
    const src = read(NEW_PAGE);
    assert.ok(src.includes("useSearchParams"), "必须读 URL 参数");
    assert.ok(/searchParams\?\.get\("candidateId"\)/.test(src), "读 candidateId");
    assert.ok(/searchParams\?\.get\("projectId"\)/.test(src), "读 projectId");
    assert.ok(src.includes("candidateId: urlCandidateId"), "表单 candidateId 用 URL 初始化");
    assert.ok(src.includes("projectId: urlProjectId"), "表单 projectId 用 URL 初始化");
    assert.ok(src.includes("rawResumeText"), "预填简历文本");
    assert.ok(src.includes(".slice(0, 10000)"), "接口上限 10000 字符, 超出要截断");
    assert.ok(src.includes("handleSelectProject"), "选项目时用项目客户名预填客户名");
    assert.ok(src.includes("/api/candidates?limit=50"), "候选人多拉取仍走 /api/candidates");
    assert.ok(src.includes("r.ok ? r.json() : null"), "404 响应不要当 JSON 解析");
  });

  test("3) 新增 GET /api/candidates 与 /api/candidates/[id], 按 workspace 隔离", () => {
    const list = read(LIST_API);
    assert.ok(/export async function GET/.test(list), "/api/candidates 应有 GET");
    assert.ok(list.includes("requireUser(req)"), "需登录");
    assert.ok(list.includes("resolveDefaultWorkspaceId()"), "2026-12-31: 与 MCP 对齐, 按 workspace 隔离");
    assert.ok(list.includes("workspaceId: listWs"), "workspace 过滤候选人");
    assert.ok(!list.replace(/\/\/.*$/gm, "").includes("getScopedUserIds"), "不应再调用 #6 owner scope 函数");
    assert.ok(list.includes("take: limit"), "limit 生效");
    assert.ok(list.includes("candidates,"), "返回 candidates 数组");

    const item = read(ITEM_API);
    assert.ok(/export async function GET/.test(item), "/api/candidates/[id] 应有 GET");
    assert.ok(item.includes("requireUser(req)"), "需登录");
    assert.ok(item.includes("resolveDefaultWorkspaceId()"), "2026-12-31: 与 MCP 对齐, 按 workspace 隔离");
    assert.ok(item.includes("workspaceId: itemWs"), "workspace 过滤候选人");
    assert.ok(!item.replace(/\/\/.*$/gm, "").includes("getScopedUserIds"), "不应再调用 #6 owner scope 函数");
    assert.ok(item.includes("rawResumeText: true"), "返回简历原文");
    assert.ok(item.includes("rawResumeText: candidate.rawResumeText"), "响应体含 rawResumeText");
    assert.ok(item.includes("{ status: 404 }"), "不存在/越权一律 404");
  });

  test("4) 规范: 新文件不硬编码色值、无 emoji", () => {
    for (const rel of [LIST_API, ITEM_API]) {
      const src = read(rel);
      assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(src), `${rel} 不应硬编码色值`);
      assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(src), `${rel} 不应含 emoji`);
    }
    const page = read(NEW_PAGE);
    assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(page), "new page 不应含 emoji");
  });
});
