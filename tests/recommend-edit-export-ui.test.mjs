// 推荐报告 · 在线编辑 / Word 导出 / 打印页 UI 回归测试 (2026-12-15)
//
// 锁定的契约:
//   1) ReportExportBar: 拉 GET /api/report-templates 做模板下拉 (失败静默),
//      导出 docx (带可选 templateId) / md / txt, 并给出打印页入口。
//   2) ReportEditPanel: 内联展开编辑 7 段内容, PATCH /api/fcg-recommend/[id]
//      body { sections }, 成功 router.refresh(), 失败展示后端 message || error。
//   3) 详情页挂载两个组件, 服务端 canEdit = 创建者 或 admin/boss/leader。
//   4) 打印页 /fcg-recommend/[id]/print 鉴权同详情页, 提供 window.print() 按钮与打印样式。
//   5) 新增页面/组件无 emoji、无硬编码 hex、无 dangerouslySetInnerHTML。
//
// 运行: node --test tests/recommend-edit-export-ui.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

const EXPORT_BAR = "components/ReportExportBar.tsx";
const EDIT_PANEL = "components/ReportEditPanel.tsx";
const PRINT_TRIGGER = "components/PrintTrigger.tsx";
const PRINT_PAGE = "app/fcg-recommend/[id]/print/page.tsx";
const DETAIL_PAGE = "app/fcg-recommend/[id]/page.tsx";

const UI_FILES = [EXPORT_BAR, EDIT_PANEL, PRINT_TRIGGER, PRINT_PAGE, DETAIL_PAGE];
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F1E6}-\u{1F1FF}\u{FE0F}]/u;
const HEX = /#[0-9a-fA-F]{6}\b/;

describe("推荐报告 · 在线编辑 / 导出 / 打印 UI (2026-12-15)", () => {
  test("1) 新增文件都存在", () => {
    for (const rel of UI_FILES) {
      assert.ok(existsSync(path.join(R, rel)), `缺少文件 src/${rel}`);
    }
  });

  test("2) ReportExportBar: 模板下拉 + docx/md/txt 导出 + 打印链接", () => {
    const src = read(EXPORT_BAR);
    assert.ok(src.trimStart().startsWith('"use client"'), "应为 client 组件");
    assert.ok(
      src.includes('fetch("/api/report-templates"'),
      "应 fetch /api/report-templates 拉模板列表",
    );
    assert.ok(src.includes('credentials: "same-origin"'), "模板请求应带登录 cookie");
    assert.ok(src.includes("标准版式"), "无模板时应有「标准版式」默认选项");
    assert.ok(src.includes("templates"), "应使用模板列表 state");
    assert.ok(src.includes("templateId"), "应保存选中的模板 id");
    assert.ok(src.includes("format=docx"), "应有 Word 导出链接 (format=docx)");
    assert.ok(
      /templateId=\$\{encodeURIComponent\(templateId\)\}/.test(src),
      "选模板后导出链接应拼接 templateId",
    );
    assert.ok(src.includes("format=md"), "应保留导出 md 链接");
    assert.ok(src.includes("format=txt"), "应保留导出 txt 链接");
    assert.ok(
      src.includes("/fcg-recommend/${encodedId}/print") ||
        src.includes("/fcg-recommend/${reportId}/print"),
      "应有跳转打印页的链接",
    );
    assert.ok(src.includes('target="_blank"'), "打印页应新标签打开");
    assert.ok(src.includes("from \"@/components/ds\""), "应复用设计系统组件");
    assert.ok(src.includes("<Select"), "模板选择应使用 ds Select");
    assert.ok(!src.includes("dangerouslySetInnerHTML"), "不得使用 dangerouslySetInnerHTML");
  });

  test("3) ReportEditPanel: PATCH /api/fcg-recommend/[id] 提交 sections", () => {
    const src = read(EDIT_PANEL);
    assert.ok(src.trimStart().startsWith('"use client"'), "应为 client 组件");
    assert.ok(src.includes('method: "PATCH"'), "保存应走 PATCH");
    assert.ok(src.includes("/api/fcg-recommend/"), "应调用 /api/fcg-recommend/[id]");
    assert.ok(
      src.includes('"Content-Type": "application/json"'),
      "应以 JSON 提交",
    );
    assert.ok(src.includes('credentials: "same-origin"'), "应带 cookie 凭证");
    assert.ok(
      src.includes("JSON.stringify({ sections: buildSections(draft) })"),
      "body 应为 { sections }",
    );
    assert.ok(src.includes('from "next/navigation"'), "应使用 next/navigation");
    assert.ok(src.includes("useRouter"), "应使用 useRouter");
    assert.ok(src.includes("router.refresh()"), "保存成功后应刷新服务端数据");
    assert.ok(
      src.includes("data?.message || data?.error"),
      "失败时应展示后端 message || error",
    );
    assert.ok(src.includes("已保存"), "成功应有「已保存」提示");
    assert.ok(/disabled=\{saving\}/.test(src), "保存中应禁用按钮");
    assert.ok(/loading=\{saving\}/.test(src), "保存按钮应有 loading 态");
    assert.ok(src.includes("onSaved?.()"), "应支持 onSaved 回调");
    assert.ok(!src.includes("dangerouslySetInnerHTML"), "不得使用 dangerouslySetInnerHTML");
  });

  test("4) ReportEditPanel: 7 段字段可编辑 + 增删行 + 每行一条转数组", () => {
    const src = read(EDIT_PANEL);
    for (const key of [
      "basicInfo",
      "selfEvaluation",
      "education",
      "salary",
      "workExperience",
      "projects",
      "aiRecommendation",
    ]) {
      assert.ok(src.includes(key), `应包含段落字段 ${key}`);
    }
    for (const label of [
      "姓名",
      "性别",
      "年龄",
      "最高学历",
      "工作年限",
      "专业",
      "毕业院校",
      "目前所在地",
      "自我评价",
      "时间",
      "学校",
      "学位",
      "目前薪资",
      "期望薪资",
      "公司",
      "职位",
      "汇报对象",
      "下属",
      "离职原因",
      "主要职责",
      "核心业绩",
      "项目名称",
      "角色",
      "项目描述",
      "综合评分",
      "匹配度",
      "推荐结论",
      "AI 置信度",
      "优势",
      "顾虑",
      "关键观察",
    ]) {
      assert.ok(src.includes(label), `编辑表单应包含字段「${label}」`);
    }
    for (const rec of [
      "strong_recommend",
      "recommend",
      "cautious",
      "not_recommend",
      "强烈推荐",
      "谨慎考虑",
      "不推荐",
    ]) {
      assert.ok(src.includes(rec), `推荐结论选项应含 ${rec}`);
    }
    for (const action of [
      "新增教育背景",
      "删除这段教育背景",
      "新增工作经历",
      "删除这段工作经历",
      "新增项目",
      "删除这个项目",
    ]) {
      assert.ok(src.includes(action), `应支持${action}`);
    }
    assert.ok(
      src.includes("split(/\\r?\\n/)") || src.includes("split(/\\n/)"),
      "多行文本提交时应按行拆分",
    );
    assert.ok(src.includes(".filter(Boolean)"), "应过滤空行");
    assert.ok(src.includes("每行一条"), "多行字段应有 hint 说明每行一条");
    assert.ok(src.includes("0-1 小数"), "置信度应说明 0-1 小数输入");
    assert.ok(src.includes("Number("), "数字字段应转 Number");
  });

  test("5) 详情页: 挂载导出条与编辑面板, 且仅 canEdit 可见", () => {
    const page = read(DETAIL_PAGE);
    assert.ok(
      page.includes('from "@/components/ReportExportBar"'),
      "应 import ReportExportBar",
    );
    assert.ok(
      page.includes('from "@/components/ReportEditPanel"'),
      "应 import ReportEditPanel",
    );
    assert.equal(
      (page.match(/<ReportExportBar/g) || []).length,
      1,
      "ReportExportBar 应恰好挂载一处",
    );
    assert.equal(
      (page.match(/<ReportEditPanel/g) || []).length,
      1,
      "ReportEditPanel 应恰好挂载一处",
    );
    assert.ok(
      page.includes("report.createdById === me.id"),
      "canEdit 应判断报告创建者",
    );
    assert.ok(
      page.includes('["admin", "boss", "leader"].includes(me.role || "")'),
      "canEdit 应包含 admin/boss/leader 角色",
    );
    assert.ok(page.includes("const canEdit ="), "应计算 canEdit");
    assert.ok(page.includes("canEdit ? ("), "编辑面板应仅在 canEdit 时渲染");
    assert.ok(
      page.includes("initialSections={sections}") ||
        page.includes("initialSections={sections}"),
      "编辑面板应传入解析后的 sections",
    );
    assert.ok(
      !page.includes("format=md") && !page.includes("format=txt"),
      "原导出链接应已移入 ReportExportBar",
    );
    // 既有区块保持不动
    assert.ok(page.includes("<ReportNextActions"), "ReportNextActions 应保留");
    assert.ok(page.includes("<ReportAttachmentUpload"), "ReportAttachmentUpload 应保留");
  });

  test("6) 打印页: 鉴权 + 7 段内容 + 打印按钮与打印样式", () => {
    const page = read(PRINT_PAGE);
    assert.ok(page.includes("getSessionFromCookies"), "打印页应校验登录态");
    assert.ok(page.includes('redirect("/login")'), "未登录应跳 /login");
    assert.ok(page.includes("notFound()"), "报告不存在应 notFound");
    assert.ok(page.includes("parseSections"), "打印页应解析 sections");
    assert.ok(page.includes('from "@/components/PrintTrigger"'), "应引入打印按钮组件");
    assert.ok(page.includes("<PrintTrigger"), "应渲染打印按钮");
    assert.ok(page.includes("@media print"), "应包含打印样式");
    assert.ok(page.includes(".h-sidebar"), "打印样式应隐藏侧栏");
    assert.ok(page.includes(".h-topbar"), "打印样式应隐藏顶栏");
    for (const heading of [
      "一、基本信息",
      "二、自我评价",
      "三、教育背景",
      "四、薪资状况",
      "五、工作经历",
      "六、主要项目",
      "七、AI 推荐评估",
    ]) {
      assert.ok(page.includes(heading), `打印页应包含 ${heading}`);
    }
    assert.ok(page.includes("fcgp-brand"), "打印页应有品牌页眉区块");
    assert.ok(page.includes("左宜右有"), "打印页品牌页眉应含 左宜右有");
    assert.ok(page.includes("AI Hunter · 智能猎头系统"), "打印页品牌页眉应含产品副标");
    assert.ok(page.includes("M11 13 L32 32 L11 51 Z") && page.includes("M53 13 L32 32 L53 51 Z"), "品牌图形应为轴对称双三角 SVG");
    assert.ok(page.includes("print-color-adjust: exact"), "打印时应保留品牌图形底色");
    assert.ok(!/fcgp-brand[^}]*display:\s*none/.test(page), "打印样式不应隐藏品牌页眉");
    const trigger = read(PRINT_TRIGGER);
    assert.ok(trigger.trimStart().startsWith('"use client"'), "PrintTrigger 应为 client 组件");
    assert.ok(trigger.includes("window.print()"), "打印按钮应调用 window.print()");
  });

  test("6.1) misc.css 品牌样式使用 --ds-* token 且无硬编码 hex", () => {
    const cssRaw = read("app/pages/misc.css");
    const sectionStart = cssRaw.indexOf("/* --- /fcg-recommend/[id]/print --- */");
    assert.ok(sectionStart >= 0, "misc.css 应有 print 分区");
    const sectionEnd = cssRaw.indexOf("/* --- /fcg-recommend/new --- */", sectionStart);
    const section = stripComments(cssRaw.slice(sectionStart, sectionEnd > 0 ? sectionEnd : undefined));
    for (const cls of [".fcgp-brand", ".fcgp-brand-logo", ".fcgp-brand-name", ".fcgp-brand-sub"]) {
      assert.ok(section.includes(cls), `print 分区应含 ${cls}`);
    }
    assert.ok(!HEX.test(section), "品牌样式不应硬编码 hex");
    assert.ok(!EMOJI.test(section), "品牌样式不应含 emoji");
  });

  test("7) 规范: 无 emoji / 无硬编码 hex / 无新增 dangerouslySetInnerHTML", () => {
    for (const rel of UI_FILES) {
      const text = stripComments(read(rel));
      assert.ok(!EMOJI.test(text), `${rel} 含 emoji`);
      assert.ok(!HEX.test(text), `${rel} 含硬编码 hex 色值`);
      assert.ok(
        !text.includes("dangerouslySetInnerHTML"),
        `${rel} 使用了 dangerouslySetInnerHTML`,
      );
    }
  });
});
