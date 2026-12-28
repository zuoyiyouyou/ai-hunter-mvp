// 简历批量导入 · 入口显眼 + 多份录入 回归测试 (2026-12-18)
//
// 起因 (维护者): 「批量录入简历入口太隐蔽, 太难找, 而且试了, 不能多份录入」。
// 生产日志证据: 4 次 POST /api/resume/batch-import 都是 1 份一份 (total=1);
// 其中一份解析 73 秒, 其轮询在用户继续上传新批次后仍不停, 把表格覆盖回旧那一份。
//
// 本文件锁:
//   1) 入口: 候选人页导入栏在标题下方, 「批量导入简历」实心主按钮打头;
//   2) 批量卡片: 文件输入 multiple; 新批次「追加」而不是清空上一批;
//      每个作业独立计时器 + 过期响应丢弃; 清空按钮会清掉所有计时器;
//      收起态按钮也接收拖拽的多份文件;
//   3) 单份卡片: 选/拖到多份文件时转交批量导入 (不再只取 files[0]);
//   4) 跨组件事件 dispatchBatchImport 真能把文件派发出去。
//
// 运行: node --test tests/batch-import-multi.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");

const PAGE = "app/advisor/candidates/page.tsx";
const BAR = "components/ResumeImportBar.tsx";
const BATCH = "components/BatchResumeImport.tsx";
const SINGLE = "components/ImportResumeCard.tsx";

describe("批量导入入口 + 多份录入 (2026-12-18)", () => {
  test("1) 候选人页: 导入栏在标题下方, 蓝底醒目, 批量页签打头", () => {
    const page = read(PAGE);
    // 2026-12-19 P0 收口: 自写 <h1> 改成 ds PageHeader(title="候选人")
    const titlePos = page.indexOf('title="候选人"');
    const barUse = page.indexOf("<ResumeImportBar");
    assert.ok(titlePos !== -1 && barUse !== -1 && barUse > titlePos, "导入栏应在页头「候选人」标题之后");
    assert.ok(page.includes("<PageHeader"), "页头应使用 ds PageHeader");
    assert.ok(page.includes("<ResumeImportBar defaultOpen={openBatch} defaultSingle={openSingle} />"), "?import=batch 直达展开要保持");

    const bar = read(BAR);
    // 2026-12-21: 内联样式迁进 components.css 的 uim-rib-* 类，断言改查类名 + CSS 规则值
    const css = read("app/pages/components.css");
    assert.ok(bar.includes('aria-label="导入简历"'), "应有单独的导入栏");
    assert.ok(bar.includes('className="uim-rib-root"'), "导入栏根节点应使用 uim-rib-root 类");
    const rootRule = (css.match(/\.uim-rib-root\s*\{[^}]*\}/) || [""])[0];
    assert.ok(rootRule.includes("background: var(--ds-accent-soft)"), "导入栏应有蓝色浅底背景");
    assert.ok(rootRule.includes("border-left: 4px solid var(--ds-accent)"), "导入栏左侧应有蓝色边条");
    const titleRule = (css.match(/\.uim-rib-title\s*\{[^}]*\}/) || [""])[0];
    assert.ok(titleRule.includes("color: var(--ds-accent-ink)"), "「导入简历」标题应为强调色");
    const batchPos = bar.indexOf("<BatchResumeImport");
    const singlePos = bar.indexOf("<ImportResumeCard");
    assert.ok(batchPos !== -1 && singlePos !== -1, "两处入口都应渲染");
    assert.ok(batchPos < singlePos, "批量导入应排在单份录入之前");
    assert.ok(bar.includes("hideLauncher"), "两个面板由导入栏页签控制, 不再各自渲染收起态按钮");
  });

  test("2) 批量卡片: 文件输入 multiple, 收起态也接收拖拽", () => {
    const src = read(BATCH);
    assert.ok(/type="file"\s+multiple/.test(src), "批量文件输入框必须是 multiple");
    assert.ok(src.includes("onDrop={onDropFiles}"), "展开态拖拽区应接多份");
    // 收起态按钮外层 div 也要有 onDrop (直接拖到按钮上)
    const openIdx = src.indexOf("if (!open)");
    const collapsedPart = src.slice(openIdx, src.indexOf("return (\n    <div style={{ ...IMPORT_PANEL_STYLE", openIdx));
    assert.ok(collapsedPart.includes("onDrop={(e) => { openPanel(); onDropFiles(e); }}"), "收起态的「批量导入简历」按钮也要能拖入多份");
    assert.ok(collapsedPart.includes("批量导入简历"), "应有批量导入简历标题");
    assert.ok(collapsedPart.includes("可多选"), "收起态副标题应写明可多选");
    assert.ok(collapsedPart.includes("var(--ds-accent)"), "收起态应是实心主按钮 (accent 底色)");
  });

  test("3) 批量卡片: 新批次追加而不是清空, 每个作业独立计时器 + 丢弃过期响应", () => {
    const src = read(BATCH);
    // 上传成功后追加占位行, 不再 setItems([])
    assert.ok(src.includes("setItems((prev) => [...prev, ...placeholders])"), "新上传应追加到现有表格");
    assert.ok(src.includes("orderRef.current = [...orderRef.current, ...placeholders.map((p) => p.uid)]"), "行顺序应跨批次保留");
    // 每个 job 独立计时器
    assert.ok(src.includes("timers.current[id] = setTimeout(() => poll(id), 1500)"), "每个作业各一个计时器");
    assert.ok(src.includes("activeJobs.current.has(id)"), "轮询响应必须校验作业仍有效 (丢弃过期响应)");
    assert.ok(src.includes("orderRef.current\n          .map((u) => byUid.get(u))") || src.includes("orderRef.current"), "按 orderRef 组装合并后的行");
    // 作业结束只加选中, 不清掉别批已勾的
    assert.ok(src.includes("const next = new Set(prev);"), "作业结束勾选应增量合并");
    // 清空列表会清掉全部计时器与作业
    assert.ok(src.includes("const clearAll = () =>"), "应有清空列表");
    assert.ok(src.includes("for (const t of Object.values(timers.current)) clearTimeout(t)"), "清空时应清掉所有计时器");
    assert.ok(src.includes("activeJobs.current.clear()"), "清空时应作废所有作业");
    assert.ok(src.includes("清空列表"), "应有清空列表按钮");
  });

  test("4) 批量卡片: 累计份数 / 体积上限有前端校验与提示", () => {
    const src = read(BATCH);
    assert.ok(/const MAX_FILES = 20;/.test(src), "累计上限 20 份");
    assert.ok(/const MAX_UPLOAD_BYTES = 9 \* 1024 \* 1024;/.test(src), "单次上传 9MB 上限");
    assert.ok(src.includes("超过一次 ${MAX_FILES} 份上限"), "超份数要有明确中文提示");
    assert.ok(src.includes("超过 ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)}MB 上传上限"), "超体积要有明确中文提示");
  });

  test("5) 单份卡片: 选/拖到多份时转交批量导入, 不再只取第一份", () => {
    const src = read(SINGLE);
    assert.ok(src.includes('import { dispatchBatchImport } from "@/lib/batch-import-event"'), "应引入转交函数");
    const dropBlock = src.slice(src.indexOf("const handleDrop"), src.indexOf("const handleDragOver"));
    assert.ok(dropBlock.includes("droppedFiles.length > 1"), "拖拽多份应识别");
    assert.ok(dropBlock.includes("dispatchBatchImport(droppedFiles)"), "拖拽多份应转交批量卡片");
    const selBlock = src.slice(src.indexOf("const handleFileSelect"), src.indexOf("const loadFile"));
    assert.ok(selBlock.includes("files.length > 1"), "多选应识别");
    assert.ok(selBlock.includes("dispatchBatchImport(files)"), "多选应转交批量卡片");
    assert.ok(/<input\s+type="file"\s+multiple/.test(src), "单份卡片文件框也开 multiple, 让用户能多选后自动转批量");
  });

  test("6) 跨组件事件 dispatchBatchImport 把文件派发出去", async () => {
    const jiti = getJiti();
    const mod = jiti(path.join(R, "lib/batch-import-event.ts"));
    assert.equal(mod.BATCH_IMPORT_EVENT, "aihunter:batch-import-files");
    const listeners = [];
    const fakeWindow = {
      addEventListener: (name, fn) => listeners.push({ name, fn }),
      dispatchEvent: (ev) => listeners.filter((l) => l.name === ev.type).forEach((l) => l.fn(ev)),
    };
    const prev = globalThis.window;
    globalThis.window = fakeWindow;
    try {
      let got = null;
      fakeWindow.addEventListener(mod.BATCH_IMPORT_EVENT, (ev) => { got = ev.detail.files; });
      const files = [{ name: "a.pdf" }, { name: "b.pdf" }];
      mod.dispatchBatchImport(files);
      assert.deepEqual(got, files, "监听方应收到转交的文件数组");
      // 空数组不派发
      got = null;
      mod.dispatchBatchImport([]);
      assert.equal(got, null);
    } finally {
      globalThis.window = prev;
    }
  });
});
