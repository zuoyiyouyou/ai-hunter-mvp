// 项目职位审核 UI 回归测试 (2026-12-15)
//
// 背景: 项目职位审核上线 —— 新建项目职位 pending 待审核, 创建者直属上级审核;
// 待审核/已驳回期间不能加候选人、生成推荐报告或约面试; 驳回后可修改并重新提交。
//
// 本文件锁 (静态断言):
//   1) ProjectReviewActions 导出契约与显示条件;
//   2) pending + canReview 走 POST /api/advisor/projects/[id]/review (approve/reject);
//   3) rejected + canResubmit 走 PATCH /api/advisor/projects/[id] { resubmit: true };
//   4) 请求带 credentials + JSON, 失败优先透传后端 message/error, 成功 router.refresh;
//   5) 驳回弹窗沿用 adv-modal + createPortal, 支持 Esc 关闭, 提交中禁用;
//   6) 无 emoji / 无硬编码色值 / 不新增 CSS 或依赖;
//   7) 项目详情页读取 review 并挂载 ProjectReviewActions, 展示审核状态与提示;
//   8) AddCandidatePicker 仅在 approved 时渲染, 否则给提示;
//   9) MyProjectsSummary 展示待审核/已驳回标签, canReview 时给「去审核」入口;
//  10) projects/new 发布成功页按返回 reviewStatus 展示待审核 Banner。
//
// 运行: node --test tests/project-review-ui.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");

const COMP = "components/ProjectReviewActions.tsx";
const DETAIL = "app/advisor/projects/[id]/page.tsx";
const SUMMARY = "components/MyProjectsSummary.tsx";
const NEW_PAGE = "app/projects/new/page.tsx";
const SHARED = "lib/review-shared.ts";

/** 去掉注释行, 避免注释里的关键字造成假命中 */
function codeOf(src) {
  return src
    .split("\n")
    .filter((l) => {
      const t = l.trim();
      return !t.startsWith("//") && !t.startsWith("*") && !t.startsWith("/*");
    })
    .join("\n");
}

/** 剥注释 —— 与 scripts/preflight.mjs 的 stripComments 同一口径 */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

describe("项目职位审核 · ProjectReviewActions (2026-12-15)", () => {
  test("1) 客户端组件导出契约与显示条件", () => {
    const src = read(COMP);
    assert.ok(src.includes('"use client"'), "应为客户端组件");
    assert.ok(
      src.includes("export interface ProjectReviewActionsProps"),
      "应导出 ProjectReviewActionsProps 接口 (leader 页也按此引用)",
    );
    for (const field of [
      "projectId: string;",
      "projectTitle?: string;",
      'reviewStatus: "pending" | "approved" | "rejected";',
      "canReview: boolean;",
      "canResubmit?: boolean;",
      "reviewNote?: string | null;",
    ]) {
      assert.ok(src.includes(field), `接口应包含 ${field}`);
    }
    assert.ok(
      src.includes("export function ProjectReviewActions"),
      "应命名导出 ProjectReviewActions",
    );
  });

  test("2) pending + canReview 显示通过/驳回, 走 POST /review", () => {
    const src = codeOf(read(COMP));
    assert.ok(
      src.includes('reviewStatus === "pending" && canReview'),
      "仅 pending 且 canReview 时显示审核按钮",
    );
    assert.ok(src.includes('submit("approve")'), "「通过」应直接提交 approve");
    assert.ok(src.includes('submit("reject", note)'), "「确认驳回」应提交 reject 与 note");
    assert.ok(
      src.includes("/api/advisor/projects/${encodeURIComponent(projectId)}/review"),
      "应调 POST /api/advisor/projects/[id]/review",
    );
    assert.ok(
      src.includes('payload.action = action === "approve" ? "approve" : "reject"'),
      "payload 应带 action=approve/reject",
    );
    assert.ok(
      src.includes('if (action === "reject" && trimmed) payload.note = trimmed'),
      "驳回原因应 trim 后仅在非空时提交",
    );
    assert.ok(src.includes("通过") && src.includes("驳回"), "应显示「通过」「驳回」按钮");
  });

  test("3) rejected + canResubmit 显示「重新提交审核」, 走 PATCH resubmit", () => {
    const src = codeOf(read(COMP));
    assert.ok(
      src.includes('reviewStatus === "rejected" && !!canResubmit'),
      "仅 rejected 且 canResubmit 时显示重新提交",
    );
    assert.ok(src.includes("重新提交审核"), "应有「重新提交审核」按钮");
    assert.ok(src.includes('action === "resubmit"'), "应区分 resubmit 动作");
    assert.ok(src.includes("payload.resubmit = true"), "body 应为 { resubmit: true }");
    assert.ok(
      src.includes("/api/advisor/projects/${encodeURIComponent(projectId)}"),
      "重新提交应走 PATCH /api/advisor/projects/[id]",
    );
    assert.ok(
      src.includes('method: isResubmit ? "PATCH" : "POST"'),
      "重新提交用 PATCH, 审核用 POST",
    );
  });

  test("4) 其他情况不渲染", () => {
    const src = codeOf(read(COMP));
    assert.ok(
      src.includes("if (!showReviewButtons && !showResubmit) return null;"),
      "不可审且不可重新提交时应 return null",
    );
  });

  test("5) 请求契约: credentials / JSON / 错误透传 / 成功 refresh", () => {
    const src = read(COMP);
    assert.ok(
      src.includes('credentials: "same-origin"'),
      "请求应带 credentials",
    );
    assert.ok(src.includes('"Content-Type": "application/json"'), "应发 JSON");
    assert.ok(src.includes("!r.ok || j?.ok !== true"), "应同时检查 HTTP 状态与 ok");
    assert.ok(src.includes("j?.message ||"), "错误优先展示后端 message");
    assert.ok(src.includes("j?.error"), "其次展示后端 error");
    assert.ok(src.includes("HTTP ${r.status}"), "兜底错误应带 HTTP 状态");
    assert.ok(src.includes('role="alert"'), "错误应可被读屏播报");
    // 2026-12-21: 错误色迁入 components.css 的 .uim-pra-err（token 仍是 --ds-danger-ink）
    assert.ok(src.includes("uim-pra-err"), "错误应用 uim-pra-err 类");
    const praCss = read("app/pages/components.css");
    assert.ok(
      /\.uim-pra-err\s*\{[^}]*var\(--ds-danger-ink\)/.test(praCss),
      "错误色应走设计系统 token",
    );
    assert.ok(src.includes('from "next/navigation"'), "应引入 next/navigation");
    assert.ok(src.includes("useRouter"), "应使用 useRouter");
    assert.ok(src.includes("router.refresh()"), "成功后应刷新服务端数据");
    assert.ok(src.includes("disabled={submitting}"), "提交中按钮应禁用");
  });

  test("6) 驳回弹窗沿用 adv-modal + createPortal + Esc, 不引入新 CSS/库", () => {
    const src = read(COMP);
    assert.ok(src.includes("createPortal"), "弹窗应走 createPortal");
    assert.ok(src.includes("document.body"), "portal 应挂 document.body");
    for (const cls of ["adv-modal-mask", "adv-modal__hd", "adv-modal__bd"]) {
      assert.ok(src.includes(cls), `应复用既有 ${cls} class`);
    }
    assert.ok(src.includes('role="dialog"') && src.includes('aria-modal="true"'), "应有弹窗语义");
    assert.ok(src.includes("驳回原因（选填）"), "textarea 标签应为「驳回原因（选填）」");
    assert.ok(src.includes("确认驳回"), "底部应有「确认驳回」");
    assert.ok(src.includes("取消"), "底部应有「取消」");
    assert.ok(src.includes("textarea"), "驳回应提供原因输入框");
    assert.ok(src.includes('e.key !== "Escape"'), "应支持 Esc 关闭");
    assert.ok(/if \(submitting\) return;/.test(src), "提交中不可关闭弹窗");
    assert.ok(src.includes("useEffect(() => setMounted(true), [])"), "mounted 应由 useEffect 设置");
    assert.ok(!/import\s+["'][^"']+\.css["']/.test(src), "不得 import 新的 CSS 文件");
  });

  test("7) 无 emoji / 无硬编码色值 (剥注释后)", () => {
    for (const rel of [COMP, DETAIL, SUMMARY, NEW_PAGE]) {
      const body = read(rel);
      const code = stripComments(body);
      const hex = code.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
      assert.deepEqual(hex, [], `${rel} 不得硬编码色值: ${hex.join(", ")}`);
      const rgb = code.match(/\brgba?\(/g) || [];
      assert.deepEqual(rgb, [], `${rel} 不得硬编码 rgb() 色值`);
      const emoji = code.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu) || [];
      assert.deepEqual(emoji, [], `${rel} 不应含 emoji: ${emoji.join("")}`);
    }
  });
});

describe("项目职位审核 · 项目详情页 (2026-12-15)", () => {
  test("8) 读取 review 并挂载 ProjectReviewActions, 传全量 props", () => {
    const page = read(DETAIL);
    assert.ok(
      page.includes('from "@/lib/review-shared"') &&
        page.includes("normalizeReviewStatus") &&
        page.includes("reviewStatusLabel") &&
        page.includes("reviewStatusTone"),
      "应引入 review-shared 的 normalizeReviewStatus / reviewStatusLabel / reviewStatusTone",
    );
    assert.ok(
      page.includes('from "@/components/ProjectReviewActions"'),
      "应 import ProjectReviewActions",
    );
    for (const field of [
      "reviewStatus?: string;",
      "reviewNote?: string | null;",
      "reviewedAt?: string | null;",
      "reviewedById?: string | null;",
    ]) {
      assert.ok(page.includes(field), `Project 接口应包含 ${field}`);
    }
    assert.ok(page.includes("setReview(pj.review ?? null);"), "应保存详情接口返回的 review");
    for (const prop of [
      "projectId={project.id}",
      "projectTitle={project.title}",
      "reviewStatus={normalizeReviewStatus(project.reviewStatus)}",
      "canReview={review?.canReview ?? false}",
      "canResubmit={review?.canResubmit ?? false}",
      "reviewNote={project.reviewNote ?? null}",
    ]) {
      assert.ok(page.includes(prop), `应传入 ${prop}`);
    }
    assert.equal(
      (page.match(/<ProjectReviewActions/g) || []).length,
      1,
      "ProjectReviewActions 应恰好挂一处",
    );
  });

  test("9) 审核状态区展示标签/审核人/意见与 pending/rejected 提示", () => {
    const page = read(DETAIL);
    assert.ok(
      page.includes("reviewStatusLabel(normalizeReviewStatus(project.reviewStatus))"),
      "状态标签应走 reviewStatusLabel(normalizeReviewStatus(...))",
    );
    assert.ok(
      page.includes("reviewStatusTone(project.reviewStatus)"),
      "Tag tone 应走 reviewStatusTone",
    );
    assert.ok(page.includes("project.reviewedAt"), "应展示审核时间");
    assert.ok(page.includes("review?.reviewerName"), "应展示审核人");
    assert.ok(page.includes("审核意见："), "应展示审核意见");
    // pending 提示
    assert.ok(
      /reviewStatus === "pending"[\s\S]{0,300}tone="warn"[\s\S]{0,300}不能加候选人[\s\S]{0,120}生成推荐报告[\s\S]{0,80}约面试/.test(page),
      "pending 应用 warn Banner 提示待审核期间不能加候选人/生成推荐报告/约面试",
    );
    assert.ok(page.includes("待审核期间可编辑项目信息"), "应说明待审核期间仍可编辑");
    // rejected 提示
    assert.ok(
      /reviewStatus === "rejected"[\s\S]{0,300}tone="danger"[\s\S]{0,300}已驳回[\s\S]{0,300}重新提交审核/.test(page),
      "rejected 应用 danger Banner 提示已驳回及可修改后重新提交",
    );
  });

  test("10) AddCandidatePicker 仅 approved 渲染, 否则给提示", () => {
    const page = read(DETAIL);
    assert.ok(
      page.includes('const isProjectApproved = reviewStatus === "approved";'),
      "应基于 normalizeReviewStatus 后的 reviewStatus 判定 approved",
    );
    assert.ok(
      /isProjectApproved \? \(\s*<AddCandidatePicker/.test(page),
      "AddCandidatePicker 仅在 isProjectApproved 时渲染",
    );
    assert.ok(
      page.includes("通过审核后才能添加候选人"),
      "未通过审核时应提示「通过审核后才能添加候选人」",
    );
    assert.ok(page.includes("<AddCandidatePicker"), "应保留 AddCandidatePicker 引用");
    assert.ok(page.includes("onChanged={load}"), "应保留 onChanged={load}");
  });
});

describe("项目职位审核 · 列表与新建成功页 (2026-12-15)", () => {
  test("11) MyProjectsSummary 展示待审核/已驳回标签与「去审核」入口", () => {
    const src = read(SUMMARY);
    assert.ok(
      src.includes('from "@/lib/review-shared"') &&
        src.includes("normalizeReviewStatus") &&
        src.includes("reviewStatusLabel") &&
        src.includes("reviewStatusTone"),
      "应复用 review-shared 的标签与 tone",
    );
    for (const field of ["reviewStatus?: string;", "reviewNote?: string | null;", "canReview?: boolean;"]) {
      assert.ok(src.includes(field), `Project 接口应包含 ${field}`);
    }
    assert.ok(
      src.includes('normalizeReviewStatus(p.reviewStatus) !== "approved"'),
      "仅非 approved 才显示审核标签",
    );
    assert.ok(src.includes("reviewStatusLabel(p.reviewStatus)"), "标签文案走 reviewStatusLabel");
    assert.ok(src.includes("reviewStatusTone(p.reviewStatus)"), "标签 tone 走 reviewStatusTone");
    assert.ok(src.includes("p.canReview &&"), "canReview 为真才给「去审核」入口");
    assert.ok(src.includes("去审核"), "应有「去审核」入口");
    assert.ok(src.includes("cmp-proj-metric"), "入口应复用既有指标链接样式");
    // 必须位于主 <Link className="cmp-proj-link"> 之外, 避免嵌套交互元素
    const closeLinkIdx = src.indexOf("</Link>", src.indexOf("cmp-proj-link"));
    const goReviewIdx = src.indexOf("去审核");
    assert.ok(closeLinkIdx > 0 && goReviewIdx > closeLinkIdx, "「去审核」应在主 Link 之外");
  });

  test("11b) review-shared 标签口径: pending=待审核, rejected=已驳回, 缺省按 approved", () => {
    const src = read(SHARED);
    assert.ok(src.includes('pending: "待审核"'), "pending 标签应为「待审核」");
    assert.ok(src.includes('rejected: "已驳回"'), "rejected 标签应为「已驳回」");
    assert.ok(
      /if \(value === "pending" \|\| value === "rejected" \|\| value === "approved"\) return value;[\s\S]{0,40}return "approved"/.test(src),
      "历史/缺省值应归一为 approved",
    );
  });

  test("12) projects/new 发布成功页按 reviewStatus 展示待审核 Banner", () => {
    const src = read(NEW_PAGE);
    assert.ok(src.includes("publishedReviewStatus"), "应保存发布返回的 reviewStatus");
    assert.ok(
      src.includes("setPublishedReviewStatus(data.project?.reviewStatus ?? null)"),
      "应读取 data.project.reviewStatus",
    );
    assert.ok(
      /publishedReviewStatus === "pending"[\s\S]{0,240}<Banner tone="warn"/.test(src),
      "pending 时成功页应显示 warn Banner",
    );
    assert.ok(src.includes("项目职位已提交审核"), "应提示项目职位已提交审核");
    assert.ok(
      src.includes("不能加候选人") && src.includes("生成推荐报告或约面试"),
      "应提示待审核期间不能加候选人、生成推荐报告或约面试",
    );
    // 原有提交流程与成功跳转不破坏
    assert.ok(src.includes('fetch("/api/advisor/projects"'), "应保留新建项目 POST");
    assert.ok(src.includes("setPublishedProjectId(data.project.id)"), "应保留 publishedProjectId 记录");
    assert.ok(
      src.includes("router.push(`/advisor/projects/${publishedProjectId}`)"),
      "应保留查看项目跳转",
    );
  });
});
