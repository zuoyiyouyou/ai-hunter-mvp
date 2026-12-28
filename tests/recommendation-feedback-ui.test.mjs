// 推荐汇总 · 客户反馈录入回归测试 (2026-12-14)
//
// 起因: 全链路体检发现「推荐汇总」是闭环里的**断点** ——
//   - `/recommendations` 是纯 server component: 能看列表、能看漏斗, 却**没有任何交互**
//     (use client 数 = 0, 无 form / onClick / useState)。
//   - 三个现成端点零调用方: POST /api/recommendations/[id]/feedback、
//     PATCH /api/recommendations/[id]、GET /api/recommendations/stats。
//   - 后果: 推荐能登记, 但永远停在 status="sent"; 拒绝原因分布与画像反哺建议
//     因为拿不到反馈数据, 等于没通电。
//
// 顺带修掉的真 bug: 「最新反馈」单元格用 REJECT_REASON_LABEL[lastFb.result] 渲染,
//   而那个 map 只有 salary/experience/stability/culture/other 五个键,
//   read / interview 永远查不到 ⇒ 页面直接露出英文原值。
//
// 本文件锁:
//   1) 汇总页挂上了反馈录入, 且恰好一处;
//   2) result 有独立的中文映射, 不再借用拒绝原因表;
//   3) 组件走现成端点, 不新建接口;
//   4) 终态 (interview/rejected) 不提供录入口 —— feedback 端点不做状态机校验,
//      终端行再提交会把状态改回去, 只能靠 UI 守;
//   5) 拒绝必须带原因 (与后端 400 reject_reason_required 对齐);
//   6) 保存成功后刷新服务端数据 (router.refresh), 否则页面数字不更新;
//   7) 不新增 CSS 文件、不硬编码色值、无 emoji。
//
// 运行: node --test tests/recommendation-feedback-ui.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");

const PAGE = "app/recommendations/page.tsx";
const COMP = "app/recommendations/RecommendationFeedback.tsx";

/** 去掉注释行, 避免注释里出现的关键字造成假命中 */
function codeOf(src) {
  return src
    .split("\n")
    .filter((l) => {
      const t = l.trim();
      return !t.startsWith("//") && !t.startsWith("*") && !t.startsWith("/*");
    })
    .join("\n");
}

/**
 * 剥注释 —— 与 scripts/preflight.mjs 的 stripComments 同一口径。
 * 仓库注释里大量使用 ⚠️ (既有的"注意"标记), 那是文档不是界面装饰,
 * preflight 也是先剥注释再查 emoji, 否则满仓报错。
 */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

describe("推荐汇总 · 反馈录入 (2026-12-14)", () => {
  test("1) 汇总页挂上了反馈录入组件, 且恰好一处", () => {
    const page = read(PAGE);
    assert.ok(
      page.includes('from "./RecommendationFeedback"'),
      "应 import 同目录的 RecommendationFeedback",
    );
    assert.equal(
      (page.match(/<RecommendationFeedback/g) || []).length,
      1,
      "反馈录入应恰好挂一处 (每行一个, 不要再复制)",
    );
    for (const prop of ["recommendationId={r.id}", "candidateName={r.candidate.name}", "projectTitle={r.project.title}", "status={r.status}"]) {
      assert.ok(page.includes(prop), `应传入 ${prop}`);
    }
  });

  test("2) result 有独立中文映射, 不再借用拒绝原因表", () => {
    const page = read(PAGE);
    assert.ok(/const RESULT_LABEL[^=]*=\s*\{/.test(page), "应有 RESULT_LABEL 映射");
    for (const [k, v] of [["read", "已读"], ["interview", "约面"], ["rejected", "已拒绝"]]) {
      assert.ok(
        new RegExp(`${k}:\\s*"${v}"`).test(page),
        `RESULT_LABEL.${k} 应为「${v}」`,
      );
    }
    assert.ok(
      page.includes("RESULT_LABEL[lastFb.result]"),
      "「最新反馈」应用 RESULT_LABEL 渲染 result (原来误用 REJECT_REASON_LABEL ⇒ 露英文)",
    );
    assert.ok(
      page.includes("REJECT_REASON_LABEL[lastFb.rejectReason]"),
      "拒绝原因仍应走 REJECT_REASON_LABEL",
    );
    // 反向断言: 不允许 result 再回退到拒绝原因表
    assert.ok(
      !page.includes("REJECT_REASON_LABEL[lastFb.result]"),
      "不得再用 REJECT_REASON_LABEL 查 result",
    );
  });

  test("3) 走现成端点 POST /api/recommendations/[id]/feedback", () => {
    const src = read(COMP);
    assert.ok(
      src.includes("/api/recommendations/${encodeURIComponent(recommendationId)}/feedback"),
      "应调 POST /api/recommendations/[id]/feedback (不新建接口)",
    );
    assert.ok(src.includes('method: "POST"'), "应为 POST");
    assert.ok(src.includes('credentials: "same-origin"'), "应带 cookie 凭证");
    assert.ok(src.includes('"Content-Type": "application/json"'), "应发 JSON");
    for (const field of ["result", "rejectReason", "rejectNote"]) {
      assert.ok(src.includes(field), `payload 应包含 ${field}`);
    }
  });

  test("4) 终态不提供录入口 (feedback 端点不校验状态机, 只能 UI 守)", () => {
    const src = codeOf(read(COMP));
    assert.ok(
      /status === "interview"\s*\|\|\s*status === "rejected"/.test(src),
      "应判定 interview / rejected 为终态",
    );
    // 终态分支必须早返回, 且里面没有可点的反馈按钮
    const terminalBlock = src.slice(src.indexOf("if (isTerminal)"));
    const earlyReturn = terminalBlock.slice(0, terminalBlock.indexOf("\n  }"));
    assert.ok(earlyReturn.includes("流程已结束"), "终态应显示「流程已结束」");
    assert.ok(!earlyReturn.includes("录反馈"), "终态分支不得渲染「录反馈」按钮");
    // 后端确实没有状态机校验 —— 这条事实一旦改变, 本守门可以放宽
    const api = read("app/api/recommendations/[id]/feedback/route.ts");
    assert.ok(
      !api.includes("TRANSITIONS"),
      "反馈端点目前不做状态机校验, 故 UI 守门是必需的",
    );
  });

  test("5) 拒绝必须带原因 (与后端 400 reject_reason_required 对齐)", () => {
    const src = codeOf(read(COMP));
    assert.ok(
      /result === "rejected" && !rejectReason/.test(src),
      "已拒绝且未选原因时应拦住",
    );
    assert.ok(
      /submitDisabled[\s\S]{0,120}rejectReason/.test(src),
      "未选原因时提交按钮应 disabled",
    );
    assert.ok(
      /if \(result === "rejected"\) payload\.rejectReason = rejectReason/.test(src),
      "仅在 rejected 时发送 rejectReason",
    );
    const api = read("app/api/recommendations/[id]/feedback/route.ts");
    assert.ok(api.includes("reject_reason_required"), "后端契约应仍是 reject_reason_required");
  });

  test("6) 保存成功后刷新服务端数据", () => {
    const src = read(COMP);
    assert.ok(src.includes('from "next/navigation"'), "应引入 next/navigation");
    assert.ok(src.includes("useRouter"), "应使用 useRouter");
    assert.ok(src.includes("router.refresh()"), "成功后应 refresh, 否则漏斗与状态不更新");
  });

  test("6b) 「已读」不是终态: 保存后按钮要恢复, 否则同一行录不了第二次", () => {
    const src = codeOf(read(COMP));
    assert.ok(
      /setSaved\(false\)/.test(src),
      "保存成功后的「已记录」必须能复位 (已读之后还要补录约面/已拒绝)",
    );
    assert.ok(/setTimeout\(/.test(src), "应延时复位, 而不是永久 disable");
  });

  test("7) 错误透传后端中文 message, 不吞成裸码", () => {
    const src = codeOf(read(COMP));
    assert.ok(/j\?\.message\s*\|\|/.test(src), "优先展示后端 message");
    assert.ok(src.includes("role=\"alert\""), "错误应可被读屏播报");
    // 2026-12-21: 错误色迁入 misc.css 的 .recfb-error（token 仍是 --ds-danger-ink）
    assert.ok(src.includes("recfb-error"), "错误应用 recfb-error 类");
    const fbCss = read("app/pages/misc.css");
    assert.ok(
      /\.recfb-error\s*\{[^}]*var\(--ds-danger-ink\)/.test(fbCss),
      "错误应走设计系统危险色 token",
    );
  });

  test("8) 复用既有弹窗写法, 不新增 CSS 文件 / 不硬编码色值 / 无 emoji", () => {
    const src = read(COMP);
    assert.ok(src.includes("createPortal"), "弹窗应走 createPortal (sidebar 的 z-index 会盖住普通 modal)");
    assert.ok(src.includes("document.body"), "portal 应挂 document.body");
    assert.ok(src.includes("adv-modal-mask") && src.includes("adv-modal__bd"), "应复用 adv-modal 既有 class");
    assert.ok(!/import\s+["'][^"']+\.css["']/.test(src), "不得 import 新的 CSS 文件");

    for (const [name, body] of [[PAGE, read(PAGE)], [COMP, src]]) {
      const code = stripComments(body);
      const hex = code.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
      assert.deepEqual(hex, [], `${name} 不得硬编码色值: ${hex.join(", ")}`);
      const rgb = code.match(/\brgba?\(/g) || [];
      assert.deepEqual(rgb, [], `${name} 不得硬编码 rgb() 色值`);
      // emoji (常见区段): 只查代理对与杂项符号, 避免误伤中文标点
      const emoji = code.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu) || [];
      assert.deepEqual(emoji, [], `${name} 不应含 emoji: ${emoji.join("")}`);
    }
  });

  test("9) 页面口径说明: 指标按当前状态统计", () => {
    const page = read(PAGE);
    assert.ok(
      page.includes("按当前状态统计"),
      "四个指标是当前 status 分布 (反馈一落库「已发送」就减少), 必须在页头说明口径",
    );
  });
});
