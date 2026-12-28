// 推荐报告「下一步动作」回归测试 (2026-12-14)
//
// 起因 (维护者): 「推荐报告做好后下一步动作的按钮没看到」
//
// 勘查确认的现状:
//   - 报告详情页 `/fcg-recommend/[id]` 原先只有「导出 md / 导出 txt / 返回列表」
//     ⇒ 报告看完就断, 没有任何推进动作。
//   - 生产数据佐证: 推荐报告 1 份, 而 Recommendation(反馈闭环) **0 条**
//     ⇒ 报告发出去之后从来没有进过反馈闭环。
//   - 但链路其实是现成的:
//       登记推荐 → POST /api/recommendations → 进「推荐汇总」, 并飞书通知项目负责人
//       约面试   → /interview/new?candidateId=&projectId=
//       加入项目 → POST /api/projects/[id]/candidates
//
// 本文件锁:
//   1) 报告详情页挂上了下一步动作, 且三条链路都指向现成端点;
//   2) 无关联项目时降级 (只留约面试, 不渲染需要 projectId 的两个按钮);
//   3) POST /api/recommendations **有去重** —— 同一项目同一候选人未走完流程时不重复建;
//   4) 已走完流程 (rejected/interview) 不拦, 允许重新登记。
//
// 运行: node --test tests/report-next-actions.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");

describe("推荐报告下一步动作 (2026-12-14)", () => {
  test("1) 报告详情页挂上了下一步动作组件", () => {
    const page = read("app/fcg-recommend/[id]/page.tsx");
    assert.ok(
      page.includes('from "@/components/ReportNextActions"'),
      "应 import ReportNextActions",
    );
    assert.ok(page.includes("<ReportNextActions"), "应渲染下一步动作");
    assert.equal(
      (page.match(/<ReportNextActions/g) || []).length,
      1,
      "下一步动作应恰好一处",
    );
  });

  test("2) 页面把报告的真实关联传给组件 (项目/候选人)", () => {
    const page = read("app/fcg-recommend/[id]/page.tsx");
    for (const prop of ["reportId", "candidateId", "projectId", "projectTitle"]) {
      assert.ok(page.includes(`${prop}=`), `应传入 ${prop}`);
    }
    assert.ok(
      page.includes("report.projectId ?? null"),
      "projectId 可能为空 (通用推荐模式), 要显式转 null",
    );
  });

  test("3) 三条动作都指向现成端点, 不需要新建接口", () => {
    const src = read("components/ReportNextActions.tsx");
    assert.ok(src.includes('"/api/recommendations"'), "登记推荐应调 POST /api/recommendations");
    assert.ok(
      src.includes("/api/projects/${encodeURIComponent(") || src.includes("/api/projects/"),
      "加入项目应调 POST /api/projects/[id]/candidates",
    );
    assert.ok(src.includes("/interview/new?"), "约面试应跳 /interview/new 并带上参数");
    // 报告链接存相对路径, 换环境不失效
    assert.ok(
      src.includes("/fcg-recommend/${reportId}"),
      "reportUrl 应存相对路径 /fcg-recommend/<id>",
    );
  });

  test("4) projectId 为空时降级: 不渲染需要项目的两个按钮", () => {
    const src = read("components/ReportNextActions.tsx");
    // 组件里统一把 projectId 收敛成 pid, 再用 {pid ? <Button/> : null} 控制渲染
    assert.ok(
      /const pid\s*=\s*\(projectId/.test(src),
      "应把 projectId 收敛成 pid (空串按 null 处理)",
    );
    assert.equal(
      (src.match(/\{pid \?/g) || []).length,
      2,
      "登记推荐与加入项目两处都应以 {pid ? ... : null} 降级",
    );
    assert.ok(src.includes("约面试"), "约面试不依赖项目, 应始终可用");
  });

  test("5) POST /api/recommendations 有去重 (防重复登记)", () => {
    const api = read("app/api/recommendations/route.ts");
    assert.ok(
      api.includes("already_registered"),
      "重复登记应返回 already_registered",
    );
    assert.ok(
      api.includes("recommendation.findFirst"),
      "应查询是否已存在推荐记录",
    );
    assert.ok(
      api.includes("409"),
      "重复应返回 409",
    );
    // 去重口径: 只拦还没走完流程的
    assert.ok(
      /status:\s*\{\s*in:\s*\[\s*"sent",\s*"read"\s*\]\s*\}/.test(api),
      "只拦 sent/read (未走完流程), 已 rejected/interview 的允许重新登记",
    );
  });

  test("6) 组件做了防重复点击 (loading + 锁)", () => {
    const src = read("components/ReportNextActions.tsx");
    assert.ok(src.includes("useRef"), "应有 ref 锁, 防同一帧连点");
    assert.ok(/disabled=\{/.test(src), "请求中按钮应禁用");
    assert.ok(src.includes('credentials: "same-origin"'), "请求应带 credentials");
  });
});
