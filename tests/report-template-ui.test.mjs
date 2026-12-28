// 推荐报告模板 UI 回归测试 (2026-12-15)
//
// 本文件锁 (静态断言):
//   1) /settings/report-templates 是 client 组件, 顶部 PageHeader 标题/描述正确;
//   2) 说明卡片列出全部占位符, 并提示在 Word 模板里写 {{xxx}};
//   3) 上传表单 accept=".docx", 客户端校验 .docx 与 3MB 上限;
//   4) 读取文件为 base64 (readAsDataURL 去前缀), POST /api/report-templates 带 docxBase64 + parse: true;
//   5) 提交中显示「解析中，约需 30-60 秒…」并禁用按钮, 失败保留 name/description;
//   6) GET 拉取列表 + 展示 placeholders / contentSections.heading, 空列表与无占位符有兜底提示;
//   7) 归档走 confirm + DELETE /api/report-templates/[id] 并刷新列表;
//   8) settings/layout.tsx 加入「报告模板」导航入口, 既有灰显 /settings/template 未动;
//   9) /fcg-recommend 列表页有「报告模板」链接指向 /settings/report-templates;
//  10) 规范: 无 emoji / 无硬编码 hex / 不新增 CSS 文件 / 不用 dangerouslySetInnerHTML。
//
// 运行: node --test tests/report-template-ui.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");

const PAGE = "app/settings/report-templates/page.tsx";
const LAYOUT = "app/settings/layout.tsx";
const FCG_LIST = "app/fcg-recommend/page.tsx";
const PAGE_DIR = path.join(R, "app/settings/report-templates");

/** 剥注释 —— 与 scripts/preflight.mjs 的 stripComments 同一口径 */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

/** 递归找目录下的 .css 文件 */
function findCssFiles(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...findCssFiles(full));
    else if (name.endsWith(".css")) out.push(full);
  }
  return out;
}

const EXPECTED_PLACEHOLDERS = [
  "candidate_name",
  "client_name",
  "job_title",
  "report_title",
  "date",
  "overall_score",
  "match_score",
  "recommendation",
  "recommendation_label",
  "confidence",
  "strengths",
  "concerns",
  "key_points",
  "self_evaluation",
  "basic_info",
  "education",
  "salary_current",
  "salary_expected",
  "work_experience",
  "projects",
  "ai_recommendation",
];

describe("推荐报告模板设置页 (2026-12-15)", () => {
  test("1) 页面存在、是 client 组件, PageHeader 标题与描述正确", () => {
    const src = read(PAGE);
    assert.ok(src.includes('"use client"'), "应为客户端组件");
    assert.ok(src.includes("useEffect"), "应使用 useEffect 拉列表");
    assert.ok(src.includes("useState"), "应使用 useState 管理表单/列表状态");
    assert.ok(src.includes("<PageHeader"), "使用设计系统 PageHeader");
    assert.ok(src.includes('title="报告模板"'), "标题应为「报告模板」");
    assert.ok(
      src.includes("上传公司现用的 Word 推荐报告模板，导出时自动套用版式并替换占位符"),
      "描述文案应符合约定",
    );
  });

  test("2) 占位符说明覆盖全部 21 项, 且提示写 {{xxx}}", () => {
    const src = read(PAGE);
    for (const key of EXPECTED_PLACEHOLDERS) {
      assert.ok(src.includes(`{{${key}}}`), `应包含占位符 {{${key}}}`);
    }
    assert.ok(src.includes("<code"), "占位符应用 <code> 展示");
    assert.ok(
      src.includes("在 Word 模板里需要占位符的位置写 {{xxx}}，导出时会替换成该报告内容"),
      "应有占位符写法提示",
    );
    for (const label of ["候选人姓名", "客户名称", "岗位名称", "综合评分", "推荐结论中文名"]) {
      assert.ok(src.includes(label), `占位符应有中文解释: ${label}`);
    }
  });

  test("3) 上传表单: accept=.docx, 客户端校验 .docx 与 3MB", () => {
    const src = read(PAGE);
    assert.ok(src.includes('type="file"'), "应有文件选择框");
    assert.ok(src.includes('accept=".docx"'), "accept 必须为 .docx");
    assert.ok(src.includes("/\\.docx$/i"), "客户端应校验 .docx 后缀");
    assert.ok(src.includes("3 * 1024 * 1024"), "大小上限应为 3MB");
    assert.ok(src.includes("3MB"), "错误提示应写明 3MB");
    assert.ok(src.includes("docxBase64"), "POST 体应包含 docxBase64");
  });

  test("4) 读取 base64 并 POST /api/report-templates, parse: true", () => {
    const src = read(PAGE);
    assert.ok(src.includes("FileReader"), "应使用 FileReader 读取文件");
    assert.ok(src.includes("readAsDataURL"), "使用 readAsDataURL 读成 data URL");
    assert.ok(src.includes("slice(comma + 1)"), "去掉 data URL 前缀得到纯 base64");
    assert.ok(src.includes('method: "POST"'), "应 POST 上传");
    assert.ok(src.includes('fetch("/api/report-templates"'), "应请求 /api/report-templates");
    assert.ok(/parse:\s*true/.test(src), "上传时 parse 必须为 true");
    assert.ok(src.includes("JSON.stringify"), "请求体应序列化为 JSON");
    assert.ok(src.includes('credentials: "same-origin"'), "同源带 cookie");
  });

  test("5) 提交中显示解析提示并禁用按钮; 失败保留 name/description", () => {
    const src = read(PAGE);
    assert.ok(src.includes("解析中，约需 30-60 秒…"), "提交中应显示解析提示");
    assert.ok(src.includes("disabled={submitting"), "提交中应禁用按钮/输入");
    assert.ok(src.includes("const [submitting, setSubmitting] = useState(false)"), "应有 submitting 状态");

    const submitStart = src.indexOf("const onSubmit");
    const archiveStart = src.indexOf("const onArchive");
    assert.ok(submitStart > -1 && archiveStart > submitStart, "应能定位 onSubmit 区块");
    const submitBlock = src.slice(submitStart, archiveStart);

    const catchIdx = submitBlock.lastIndexOf("catch (err");
    assert.ok(catchIdx > -1, "onSubmit 应有 catch 错误处理");
    const catchBlock = submitBlock.slice(catchIdx);
    assert.ok(catchBlock.includes("setFormError"), "失败应设置错误提示");
    assert.ok(!catchBlock.includes("setName("), "失败不应清空模板名称");
    assert.ok(!catchBlock.includes("setDescription("), "失败不应清空说明");
    assert.ok(submitBlock.indexOf('setName("")') > -1, "成功路径应清空名称");
    assert.ok(
      submitBlock.indexOf('setName("")') < catchIdx,
      "清空表单只能在成功路径 (try 内), 不能放到 catch",
    );
  });

  test("6) GET 列表展示占位符与章节, 空列表/无占位符有兜底提示", () => {
    const src = read(PAGE);
    assert.ok(src.includes("fetch(\"/api/report-templates\""), "GET 拉取模板列表");
    assert.ok(src.includes("j.templates"), "读取响应的 templates 字段");
    assert.ok(src.includes("tpl.placeholders"), "展示 placeholders");
    assert.ok(src.includes("未检测到占位符，导出将回退标准版式"), "无占位符应提示回退标准版式");
    assert.ok(src.includes("tpl.contentSections"), "展示解析出的 contentSections");
    assert.ok(src.includes("sec.heading"), "章节展示 heading");
    assert.ok(src.includes("sections.slice(0, 5)"), "章节最多展示 5 条");
    assert.ok(src.includes("<EmptyState"), "空列表使用 EmptyState");
    assert.ok(src.includes("暂无报告模板"), "空列表应引导上传");
    assert.ok(src.includes("创建于") && src.includes("createdAt"), "展示创建时间");
  });

  test("7) 归档: confirm 确认后 DELETE /api/report-templates/[id] 并刷新", () => {
    const src = read(PAGE);
    assert.ok(src.includes("confirm("), "归档前应 confirm");
    assert.ok(src.includes('method: "DELETE"'), "应发 DELETE 请求");
    assert.ok(
      src.includes("/api/report-templates/${encodeURIComponent(tpl.id)}"),
      "DELETE 路径应为 /api/report-templates/[id]",
    );
    assert.ok(src.includes("归档"), "按钮文案应为归档");
    const archiveBlock = src.slice(src.indexOf("const onArchive"), src.indexOf("return ("));
    assert.ok(archiveBlock.includes("await load()"), "归档成功后应刷新列表");
  });

  test("8) settings/layout.tsx 加入「报告模板」导航入口且保留既有灰显项", () => {
    const src = read(LAYOUT);
    assert.ok(
      src.includes('{ href: "/settings/report-templates", label: "报告模板", enabled: true, hint: "推荐报告 Word 模板与占位符" }'),
      "应在通用设置组加入报告模板入口",
    );
    assert.ok(
      src.includes('{ href: "/settings/template", label: "模板", enabled: false }'),
      "既有灰显 /settings/template 项不应改动",
    );
    assert.ok(
      src.includes('{ href: "/settings/email-templates", label: "邮件模板", enabled: true'),
      "邮件模板入口应保持原样",
    );
  });

  test("9) /fcg-recommend 列表页有「报告模板」链接", () => {
    const src = read(FCG_LIST);
    assert.ok(src.includes('href="/settings/report-templates"'), "应有链接指向 /settings/report-templates");
    assert.ok(src.includes("报告模板"), "链接文案应为「报告模板」");
    assert.ok(src.includes("ds-btn--default"), "应使用次要按钮样式");
    assert.ok(src.includes('href="/fcg-recommend/new"'), "既有新建推荐报告入口保持不变");
  });

  test("10) 规范: 无 emoji / 无硬编码 hex / 不新增 CSS / 不用 dangerouslySetInnerHTML", () => {
    const src = read(PAGE);
    const code = stripComments(src);
    assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(code), "新页面不应含 emoji");
    assert.ok(!/[\u{2600}-\u{27BF}]/u.test(code), "新页面不应含装饰符号");
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(code), "新页面不应硬编码 hex 颜色");
    assert.ok(!src.includes("dangerouslySetInnerHTML"), "不应使用 dangerouslySetInnerHTML");
    assert.ok(!/\.css["']/.test(src), "不应 import CSS 文件");
    assert.deepEqual(findCssFiles(PAGE_DIR), [], "不应在页面目录新增 CSS 文件");

    // 只允许 react / next / 项目内组件, 不引入新依赖
    const imports = [...src.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
    for (const imp of imports) {
      assert.ok(
        imp === "react" || imp.startsWith("next/") || imp.startsWith("@/"),
        `不允许新增第三方依赖: ${imp}`,
      );
    }
  });
});
