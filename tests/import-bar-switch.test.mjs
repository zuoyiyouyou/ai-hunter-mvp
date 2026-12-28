// 导入简历栏 · 批量/单份切换回归测试 (2026-12-18)
//
// 起因 (维护者): 「单份和多份录入切换过程及界面有些乱」。
// 现场: 两个组件各自开合 —— 点开一个另一个不关, 两个同时撑开把蓝栏撑高;
//   收起按钮一个叫「收起」一个叫「关闭」; 卡片标题一个「批量导入简历」一个「录入候选人」;
//   展开/收起来回跳。
//
// 现在: ResumeImportBar 统一管两个页签 + 一个面板区:
//   - 同一时间只显示一个面板 (display 切换, 都常驻保活);
//   - 再点当前页签收起;
//   - 面板里只有「收起」一种说法; 单份面板里有「切到批量导入简历」直达按钮;
//   - 单份卡片拖入多份 → 派发事件 → 自动切到批量页签。
//
// 运行: node --test tests/import-bar-switch.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");

const PAGE = "app/advisor/candidates/page.tsx";
const BAR = "components/ResumeImportBar.tsx";
const BATCH = "components/BatchResumeImport.tsx";
const SINGLE = "components/ImportResumeCard.tsx";

describe("导入简历栏 · 单份/批量切换 (2026-12-18)", () => {
  test("1) 导入栏用两个页签 + 常驻面板, 同一时间只显示一个", () => {
    const bar = read(BAR);
    assert.ok(bar.includes('role="tablist"'), "应有页签容器");
    assert.ok(bar.includes('role="tab"'), "应有页签按钮");
    assert.ok(bar.includes('aria-selected={mode === "batch"}'), "批量页签应有选中态");
    assert.ok(bar.includes('aria-selected={mode === "single"}'), "录入简历页签应有选中态");
    // 再点当前页签收起
    assert.ok(bar.includes('setMode(mode === "batch" ? "closed" : "batch")'), "点当前批量页签应收起");
    assert.ok(bar.includes('setMode(mode === "single" ? "closed" : "single")'), "点当前单份页签应收起");
    // 面板只用一个 display 控制显隐 (常驻保活, 切换不丢进度)
    assert.ok(bar.includes('display: mode === "batch" ? "block" : "none"'), "批量面板按页签显隐");
    assert.ok(bar.includes('display: mode === "single" ? "block" : "none"'), "单份面板按页签显隐");
    assert.ok(bar.includes("hideLauncher"), "两个子面板都隐藏各自的启动按钮");
    assert.ok(bar.includes('controlledOpen={mode === "batch"}'), "批量面板受控");
    assert.ok(bar.includes('controlledOpen={mode === "single"}'), "单份面板受控");
    // 页签副标题在批量有份数时提示已添加
    assert.ok(bar.includes("已添加 ${batchCount} 份"), "批量页签应显示已添加份数");
    // 拖入多份 → 切到批量页签
    assert.ok(bar.includes("window.addEventListener(BATCH_IMPORT_EVENT"), "应监听批量转交事件");
    assert.ok(bar.includes('const onBatch = () => setMode("batch");'), "单份转交多份时切到批量页签");
    assert.ok(bar.includes('"一次最多 20 份 · 可多选 · 每次 ≤9MB"'), "页签副标题统一成「每次 ≤9MB」");
  });

  test("1b) 两个面板共用同一套卡片壳/标题栏/拖拽区/选文件按钮", () => {
    const batch = read(BATCH);
    const single = read(SINGLE);
    assert.ok(batch.includes('from "./import-panel-styles"'), "批量面板应引用共用样式");
    assert.ok(single.includes('from "./import-panel-styles"'), "单份面板应引用共用样式");
    for (const name of [
      "IMPORT_PANEL_STYLE",
      "IMPORT_PANEL_HEAD_STYLE",
      "IMPORT_PANEL_TITLE_STYLE",
      "IMPORT_PANEL_ACTION_STYLE",
      "IMPORT_DROPZONE_STYLE",
      "IMPORT_DROPZONE_ACTIVE_STYLE",
      "IMPORT_FILE_BTN_STYLE",
      "IMPORT_HELPER_ROW_STYLE",
      "IMPORT_HELPER_TEXT_STYLE",
      "IMPORT_FOOTER_STYLE",
    ]) {
      assert.ok(batch.includes(name), `批量面板应使用共用样式 ${name}`);
      assert.ok(single.includes(name), `单份面板应使用共用样式 ${name}`);
    }
    // 两个面板顶栏都是 <h3> + 同一套样式, 不再一个 <b> 一个 <h3>
    assert.ok(batch.includes("<h3 style={IMPORT_PANEL_TITLE_STYLE}>批量导入简历</h3>"), "批量面板标题统一");
    assert.ok(single.includes("<h3 style={IMPORT_PANEL_TITLE_STYLE}>录入简历</h3>"), "单份面板标题统一");
    // 两边各只有一个「收起」
    assert.equal((batch.match(/>\s*收起\s*</g) || []).length, 1, "批量面板应只有一个收起");
    assert.equal((single.match(/>\s*收起\s*</g) || []).length, 1, "单份面板应只有一个收起");
    // 不再保留 .h-card 混搭和旧的内联蓝色提示条
    assert.ok(!single.includes('className="h-card" style={{ marginBottom: inline ? 0 : 20'), "单份面板不再混用 .h-card");
  });

  test("1c) 两个面板等高: 同高拖拽区 + 同高底部动作栏 + 同一选文件文案 (2026-12-18 二改)", () => {
    const styles = read("components/import-panel-styles.ts");
    const batch = read(BATCH);
    const single = read(SINGLE);
    // 拖拽区统一 minHeight 132 + flex 列 (单份 textarea 填满, 批量文案居中)
    assert.ok(styles.includes("minHeight: 132"), "拖拽区应有统一最小高度 132");
    assert.ok(styles.includes("display: \"flex\""), "拖拽区应 flex 布局");
    assert.ok(styles.includes("flexDirection: \"column\""), "拖拽区应纵向 flex");
    assert.ok(styles.includes("minHeight: 32"), "底部动作栏应统一最小高度 32 (对齐 .h-btn)");
    assert.ok(styles.includes("export const IMPORT_FOOTER_STYLE"), "应有共享底部动作栏样式");
    // 单份: textarea 填满拖拽区高度、不可拖拽撑高、不再写死 rows={6}
    // 2026-12-21: textarea 样式迁到 components.css 的 .uim-irc-textarea
    const css = read("app/pages/components.css");
    const taRule = (css.match(/\.uim-irc-textarea\s*\{[^}]*\}/) || [""])[0];
    assert.ok(!single.includes("rows={6}"), "单份 textarea 不再用 rows={6} 撑出不同高度");
    assert.ok(single.includes('className="uim-irc-textarea"'), "单份 textarea 应使用 uim-irc-textarea 类");
    assert.ok(taRule.includes("flex: 1"), "单份 textarea 应 flex:1 填满拖拽区");
    assert.ok(taRule.includes("resize: none"), "单份 textarea 不可拖拽改变面板高度");
    // 两边都用同一底部动作栏
    assert.ok(single.includes("<div style={IMPORT_FOOTER_STYLE}>"), "单份面板底部动作栏用共享样式");
    assert.ok(batch.includes("<div style={IMPORT_FOOTER_STYLE}>"), "批量面板底部提示栏用共享样式");
    // 选文件文案统一为「选文件（可多选）」(单份的 input 也支持 multiple, 多选会转批量)
    assert.ok(single.includes("选文件（可多选）"), "单份面板选文件文案统一");
    assert.ok(batch.includes("选文件（可多选）"), "批量面板选文件文案统一");
    // 单份面板不再混用旧 token (--text-* / --bg)
    assert.ok(!/var\(--text-[0-9]\)/.test(single), "单份面板不应再用旧 --text-* token");
    assert.ok(!single.includes("var(--bg)"), "单份面板不应再用旧 --bg token");
    assert.ok(single.includes("var(--ds-text-1)"), "改用 --ds-text-* token");
    // 顶栏清空按钮: 有内容才显示 (与批量面板「清空列表」行为一致)
    assert.ok(single.includes("(resumeText.trim() || fileBase64) && ("), "单份清空按钮有内容才显示");
    // 辅助说明文案共用一条 (同长度 → 换行/高度一致); 单份限制与服务端 extract 一致 9MB
    assert.ok(styles.includes("export const IMPORT_HELPER_COPY"), "应有共享辅助说明文案");
    assert.ok(single.includes("IMPORT_HELPER_COPY"), "单份面板用共享辅助文案");
    assert.ok(batch.includes("IMPORT_HELPER_COPY"), "批量面板用共享辅助文案");
    assert.ok(!single.includes("≤10MB"), "不再有 10MB 的旧说法");
    assert.ok(single.includes("file.size > 9 * 1024 * 1024"), "单份大小上限与服务端 extract 一致 9MB");
  });

  test("2) 两个面板都受控: 收起统一叫「收起」", () => {
    const batch = read(BATCH);
    assert.ok(batch.includes("controlledOpen"), "批量卡片应支持受控展开");
    assert.ok(batch.includes("const open = hideLauncher ? true : (controlledOpen ?? openState);"), "受控/非受控两用");
    assert.ok(batch.includes("onClick={() => requestOpen(false)}"), "批量卡片收起走受控回调");
    assert.ok(batch.includes("requestOpenRef.current?.(true)"), "转交事件时应通知外层切到批量");

    const single = read(SINGLE);
    assert.ok(single.includes("controlledOpen"), "单份卡片应支持受控展开");
    assert.ok(single.includes("const open = hideLauncher ? true : (controlledOpen ?? openState);"), "受控/非受控两用");
    assert.ok(single.includes("onClick={() => requestOpen(false)}"), "单份卡片收起走受控回调");
    assert.ok(/收起\s*<\/(?:button|Button)>/.test(single), "单份卡片的收起按钮统一叫「收起」");
    assert.ok(!/关闭\s*<\/(?:button|Button)>/.test(single), "不应再有「关闭」这种不一致说法");
    assert.ok(single.includes(">录入简历</h3>"), "单份面板标题与页签叫法一致");
    assert.ok(!single.includes("手上有<b>一批</b>简历要录？"), "不再有那块额外的蓝色提示条");
    // 内嵌在导入栏里时底部不留 20px 空隙
    assert.ok(single.includes("marginBottom: inline ? 0 : 20"), "inline 卡片不应多出底部外边距");
  });

  test("3) 候选人页只渲染 ResumeImportBar, 不再各自直接挂两个卡片", () => {
    const page = read(PAGE);
    assert.ok(page.includes('import { ResumeImportBar } from "@/components/ResumeImportBar"'), "应引入统一导入栏");
    assert.ok(page.includes("<ResumeImportBar defaultOpen={openBatch} defaultSingle={openSingle} />"), "?import=batch 直达批量页签 (2026-12-23 加 defaultSingle 后仍保持)");
    assert.ok(!page.includes("<BatchResumeImport"), "页面不应再直接挂批量卡片");
    assert.ok(!page.includes("<ImportResumeCard"), "页面不应再直接挂单份卡片");
  });
});
