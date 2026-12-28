// 简历入库后自动刷新候选人列表 回归测试 (2026-12-18)
//
// 起因: /advisor/candidates 是 force-dynamic server component, 列表数据由服务端车好
//   传给 CandidatesFilter (只看 props)。批量导入 / 单份录入成功后只回调 onImported,
//   但 ResumeImportBar 从未接线, 也不调 router.refresh() ⇒ 入库成功列表不更新,
//   要手动刷新浏览器才看到新人选。
//
// 本文件锁:
//   1) ResumeImportBar 用 useRouter + router.refresh(), 并给两个面板接 onImported;
//      批量逐条入库时合并刷新 (debounce), 最后一条成功后一定刷新; 不硬 reload 页面;
//   2) BatchResumeImport: create / update(覆盖) 成功都回调 onImported, 失败不回调;
//   3) ImportResumeCard: 入库成功 (新建/新旧并存/存为附件) 回调 onImported, 跳过不回调;
//   4) 候选人页仍是 force-dynamic server component, refresh 能取到最新列表。
//
// 运行: node --test tests/import-auto-refresh.test.mjs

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

describe("简历入库后自动刷新候选人列表 (2026-12-18)", () => {
  test("1) 导入栏用 router.refresh() 并给两个子面板接 onImported", () => {
    const bar = read(BAR);
    assert.ok(bar.includes('import { useRouter } from "next/navigation"'), "应引入 useRouter");
    assert.ok(bar.includes("const router = useRouter()"), "应创建 router");
    assert.ok(bar.includes("router.refresh()"), "入库成功后应调 router.refresh()");
    assert.ok(!bar.includes("location.reload"), "不能用整页硬刷新 (会冲掉批量表格状态)");
    assert.ok(
      !bar.includes("window.location"),
      "不能用 window.location 整页跳转来代替刷新",
    );
    // 两个子面板都接线 onImported={handleImported}
    const batchPos = bar.indexOf("<BatchResumeImport");
    const singlePos = bar.indexOf("<ImportResumeCard");
    assert.ok(batchPos !== -1 && singlePos !== -1 && batchPos < singlePos, "应渲染两个子面板");
    const batchBlock = bar.slice(batchPos, singlePos);
    const singleBlock = bar.slice(singlePos);
    assert.ok(
      batchBlock.includes("onImported={handleImported}"),
      "批量面板必须接 onImported",
    );
    assert.ok(
      singleBlock.includes("onImported={handleImported}"),
      "单份面板必须接 onImported",
    );
    // 合并/防抖批量连续回调, 且最后一条成功后仍会触发 (trailing debounce)
    assert.ok(bar.includes("const handleImported = useCallback"), "应有稳定的 onImported 回调");
    assert.ok(bar.includes("clearTimeout(refreshTimer.current)"), "连续回调应合并/防抖");
    assert.ok(bar.includes("refreshTimer.current = setTimeout("), "定时器结束后触发刷新");
    assert.ok(bar.includes("refreshTimer.current = null;\n      router.refresh();"), "定时器到点调用 router.refresh()");
    assert.ok(bar.includes("if (refreshTimer.current) clearTimeout(refreshTimer.current);"), "卸载时清理定时器");
  });

  test("2) 批量导入: create 与 update 覆盖成功都回调 onImported, 失败不回调", () => {
    const batch = read(BATCH);
    assert.ok(batch.includes('mode: "update", candidateId: overwriteId'), "保留覆盖更新分支");
    assert.ok(batch.includes('mode: "create"'), "保留新建分支");
    assert.ok(batch.includes('const newId = j.id || overwriteId || "";'), "update 兜底用 overwriteId");
    assert.ok(
      batch.includes("if (onImported && newId) onImported(newId);"),
      "成功入库后应回调 onImported",
    );
    // 回调必须在成功分支内
    const successIdx = batch.indexOf("if (r.ok && j?.ok)");
    const cbIdx = batch.indexOf("if (onImported && newId) onImported(newId);");
    assert.ok(successIdx !== -1 && cbIdx > successIdx, "onImported 应在成功分支里");
    // 失败分支 (else / catch) 不回调
    const elseIdx = batch.indexOf("} else {", successIdx);
    assert.ok(elseIdx > cbIdx, "失败分支在成功分支之后");
    assert.equal((batch.match(/onImported\(/g) || []).length, 1, "只有成功入库这一处回调");
  });

  test("3) 单份录入: 入库成功回调 onImported, 跳过不回调", () => {
    const single = read(SINGLE);
    assert.ok(single.includes('onImported?: (id: string) => void;'), "保留 onImported prop");
    assert.ok(
      single.includes('if (id && dedupAction !== "skipped") onImported?.(id);'),
      "入库成功 (新建/新旧并存/存为附件/替换) 应回调, 跳过不回调",
    );
    assert.ok(
      single.includes('handleIngest("keep-both")'),
      "新旧并存 (会产生新候选人) 走 handleIngest 成功分支",
    );
    assert.ok(
      single.includes('handleIngest("keep-history-only")'),
      "存为附件走 handleIngest 成功分支",
    );
    assert.ok(single.includes('handleIngest("create")'), "新建走 handleIngest 成功分支");
  });

  test("4) 候选人页是 force-dynamic server component, 刷新能取到最新列表", () => {
    const page = read(PAGE);
    assert.ok(page.includes('export const dynamic = "force-dynamic"'), "页面应强制动态渲染");
    assert.ok(page.includes("prisma.candidate.findMany"), "列表由服务端 prisma 查询");
    assert.ok(page.includes('<ResumeImportBar defaultOpen={openBatch} defaultSingle={openSingle} />'), "页面渲染统一导入栏");
  });
});
