// AI Hunter · 界面一致性棘轮 (2026-12-19)
//
// 为什么要有这个文件:
//   preflight 第 1-5 节只管"颜色 / emoji / 渐变 / 技术文案"—— 这些是 0/1 违规, 能一刀切。
//   但"体验割裂"大多不是违规: 同一个说明文字这页 11px 那页 12px、按钮三套写法
//   (.h-btn / 裸 .ds-btn / ds <Button>)、卡片两套 (.h-card / <Card>)、有些页面自己写
//   <h1> 不用 PageHeader、内联 style 满天飞 (859 处)。这些存量有几百处, 直接一刀切会卡死
//   所有改动; 不设门禁则每轮只修被指出的那一处, 别处同类照旧。
//
// 做法: 棘轮 (ratchet) ——
//   scripts/ui-baseline.json 记当前值; 每次 preflight 重新数一遍:
//     · 高于基线 ⇒ 失败 (exit 1), 不准把旧的割裂带回来/新造割裂;
//     · 低于基线 ⇒ 提示"可下调基线" (手动把 ui-baseline.json 改小, 只降不升);
//     · 持平     ⇒ 通过。
//   迁移一个页面 / 消灭一批旧写法后把基线往下调, 就永远回不去了。
//
// 改动指标口径时: 必须同步更新 ui-baseline.json 并在提交说明里写清楚为什么。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const BASELINE_REL = "scripts/ui-baseline.json";

/**
 * 豁免 PageHeader 的页面 (有正当理由不做标准页头)。
 * 用正则按路径匹配, 避免把 password 之类的动态段写死。
 */
const EXEMPT_PAGE_HEADER_RULES = [
  [/^src\/app\/login\/page\.tsx$/, "登录页: 独立版式, 无 AppShell"],
  [/^src\/app\/forgot-[^/]+\/page\.tsx$/, "忘记密钥页: 鉴权独立页"],
  [/^src\/app\/change-[^/]+\/page\.tsx$/, "修改密钥页: 鉴权独立页"],
  [/^src\/app\/fcg-recommend\/[^/]+\/print\/page\.tsx$/, "打印版式, 不是屏幕页面"],
  [/^src\/app\/jobs\/[^/]+\/page\.tsx$/, "候选人公开投递页, 独立设计"],
  [/^src\/app\/public-pool\/page\.tsx$/, "仅 redirect, 无界面"],
  [/^src\/app\/page\.tsx$/, "首页渲染 Dashboard 组件, 页头在 Dashboard 内部"],
  // 2026-12-19 口径修正: 以下都是纯 redirect / 客户端跳转页, 没有可接 PageHeader 的界面
  [/^src\/app\/admin\/projects\/[^/]+\/page\.tsx$/, "仅 redirect 到 /advisor/projects/[id]"],
  [/^src\/app\/admin\/users\/page\.tsx$/, "仅 redirect 到 /admin"],
  [/^src\/app\/projects\/[^/]+\/kanban\/page\.tsx$/, "仅 redirect 到 /advisor/projects/[id]/pipeline"],
  [/^src\/app\/search\/page\.tsx$/, "仅 redirect 到候选人列表"],
  [/^src\/app\/settings\/llm\/page\.tsx$/, "仅 redirect 到 /admin/llm-settings"],
  [/^src\/app\/settings\/users\/page\.tsx$/, "仅 redirect 到 /admin"],
  [/^src\/app\/tools\/page\.tsx$/, "客户端跳转页 (跳 /advisor#tools), 只有加载态"],
  // 2026-12-21: 详情页头部是自定义 hero banner (头像 / 姓名 / 阶段标签 / 加入项目 / 主操作)，
  // 已含 h1 与操作区，不套标准 PageHeader 组件。按豁免口径登记，未接页头债务清零。
  [/^src\/app\/advisor\/candidates\/[^/]+\/page\.tsx$/, "候选人详情: 自定义 hero banner 页头 (头像/姓名/阶段/操作), 已含 h1"],
];

export function pageHeaderExemptReason(rel) {
  for (const [re, reason] of EXEMPT_PAGE_HEADER_RULES) {
    if (re.test(rel)) return reason;
  }
  return null;
}

/**
 * 有些 page.tsx 只是薄包装, 把内容交给同目录客户端组件 (如 PublicPoolClient / MappingBoard),
 * PageHeader 在子组件里 —— 这种不算"未接 PageHeader"。
 * 只看 page.tsx 里直接 import 的本地组件文件 (不递归, 避免误判)。
 */
function hasDelegatedPageHeader(absFile, raw) {
  const dir = path.dirname(absFile);
  const re = /from\s+["'](\.[^"']+)["']/g;
  let m;
  while ((m = re.exec(raw))) {
    const base = path.resolve(dir, m[1]);
    for (const cand of [base + ".tsx", base + ".ts", path.join(base, "index.tsx")]) {
      try {
        if (fs.existsSync(cand) && fs.readFileSync(cand, "utf8").includes("PageHeader")) return true;
      } catch {
        /* ignore */
      }
    }
  }
  return false;
}

/** 与 preflight.mjs 同一口径剥注释 (注释里的示例数字不算数) */
function stripComments(s) {
  let out = s.replace(/\/\*[\s\S]*?\*\//g, "");
  out = out.replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  return out;
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(tsx|ts)$/.test(e.name)) out.push(p);
  }
  return out;
}

export const METRIC_LABELS = {
  rawFontSize: "裸 fontSize 数字 (tsx 内联)",
  rawBorderRadius: "裸 borderRadius 数字 (tsx 内联)",
  hBtnLegacy: "旧按钮类 h-btn 出现次数",
  hCardLegacy: "旧卡片类 h-card 出现次数",
  legacyTokenRefs: "旧 token (--text-*/--bg/--surface/--border/--divider)",
  inlineStyleAttrs: "内联 style={{ 次数",
  pagesWithoutPageHeader: "未接 PageHeader 的页面数 (已扣豁免)",
};

/**
 * 数当前 UI 碎片化指标。
 * @param root 仓库根 (默认本文件上一级)
 */
export function computeUiMetrics(root = DEFAULT_ROOT) {
  const src = path.join(root, "src");
  const metrics = {
    rawFontSize: 0,
    rawBorderRadius: 0,
    hBtnLegacy: 0,
    hCardLegacy: 0,
    legacyTokenRefs: 0,
    inlineStyleAttrs: 0,
    pagesWithoutPageHeader: 0,
  };
  const pagesWithoutPageHeader = [];

  for (const f of walk(src)) {
    const rel = path.relative(root, f).split(path.sep).join("/");
    const raw = fs.readFileSync(f, "utf8");

    if (f.endsWith(".tsx")) {
      const text = stripComments(raw);
      metrics.rawFontSize += (text.match(/fontSize:\s*\d+(?:\.\d+)?/g) || []).length;
      metrics.rawBorderRadius += (text.match(/borderRadius:\s*\d+(?:\.\d+)?/g) || []).length;
      metrics.hBtnLegacy += (text.match(/h-btn/g) || []).length;
      metrics.hCardLegacy += (text.match(/h-card/g) || []).length;
      metrics.legacyTokenRefs += (
        text.match(/var\(--(?:text-[1-4]|bg|surface|border|divider)\)/g) || []
      ).length;
      metrics.inlineStyleAttrs += (text.match(/style=\{\{/g) || []).length;
    }

    if (rel.endsWith("/page.tsx") || rel === "src/app/page.tsx") {
      if (
        !raw.includes("PageHeader") &&
        !pageHeaderExemptReason(rel) &&
        !hasDelegatedPageHeader(f, raw)
      ) {
        pagesWithoutPageHeader.push(rel);
      }
    }
  }

  metrics.pagesWithoutPageHeader = pagesWithoutPageHeader.length;
  return { metrics, pagesWithoutPageHeader };
}

export function loadBaseline(root = DEFAULT_ROOT) {
  const p = path.join(root, BASELINE_REL);
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

/**
 * 逐项比较当前值 vs 基线。
 * @returns rows [{ key, label, current, baseline, delta, state: "up"|"down"|"same" }]
 */
export function compareToBaseline(metrics, baseline) {
  const rows = [];
  for (const [key, label] of Object.entries(METRIC_LABELS)) {
    const cur = metrics[key];
    const base = baseline[key];
    if (typeof base !== "number") {
      rows.push({ key, label, current: cur, baseline: base, delta: NaN, state: "up" });
      continue;
    }
    const delta = cur - base;
    rows.push({
      key,
      label,
      current: cur,
      baseline: base,
      delta,
      state: delta > 0 ? "up" : delta < 0 ? "down" : "same",
    });
  }
  return rows;
}
