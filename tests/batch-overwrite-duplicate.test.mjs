// 批量导入 · 重复简历可勾选覆盖旧档案 回归测试 (2026-12-18)
//
// 起因 (维护者): 「简历重复，但有时候想把最新简历录入，覆盖旧的简历的」。
// 现场: 批量导入表格里 冷梅钦简历.pdf 被查重标成「重复 · 冷梅钦」, 勾选框禁用,
//       没有任何"用最新简历覆盖旧档案"的出口。
//
// 本文件锁:
//   1) 批量表格: 重复行 (有 candidate.id) 可手动勾选, 但不会被自动勾选;
//   2) 入库: 重复行 POST mode="update" + candidateId (原地覆盖), 非重复照旧 mode="create";
//      覆盖前弹确认; 成功后状态显示「已覆盖更新」;
//   3) buildOverwriteData: 字段走 candidateFieldsFromParsed (totalWorkYears 等不再丢),
//      旧 rawResumeText 归档进 rawResumeHistory, 邮箱/手机不在新简历里时保留旧值;
//   4) ingest 路由 update 分支真的调用 buildOverwriteData, 不存在候选人时 404。
//
// 运行: node --test tests/batch-overwrite-duplicate.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");

const BATCH = "components/BatchResumeImport.tsx";
const ROUTE = "app/api/extension/ingest/route.ts";

describe("批量导入 · 重复简历覆盖旧档案 (2026-12-18)", () => {
  test("1) 重复行可手动勾选, 但作业结束仍不自动勾", () => {
    const src = read(BATCH);
    // 自动勾选: 仍然排除重复
    assert.ok(
      src.includes('if (it.status === "done" && !it.dup?.isDuplicate && (it.parsed?.name || "").trim())'),
      "解析完成后只自动勾不重复的行",
    );
    // 手动勾选: 重复行只要有 candidate id 就能勾
    assert.ok(src.includes("const dupId = dup ? it.dup?.candidate?.id : undefined;"), "取重复命中的 candidate id");
    assert.ok(
      src.includes("const canPick = it.status === \"done\" && !it.imported && hasName && (!dup || !!dupId);"),
      "canPick 不应再把重复行一刀切禁用 (加上了 !dup 就又勾不了了)",
    );
    assert.ok(src.includes("勾选 = 覆盖旧档案"), "查重列应有覆盖提示文字");
    assert.ok(src.includes("勾选后会用这份最新简历覆盖旧档案"), "勾选框 title 说明会覆盖旧档");
  });

  test("2) 重复行入库走 mode=update + candidateId, 覆盖前确认, 状态显示已覆盖更新", () => {
    const src = read(BATCH);
    const fn = src.slice(src.indexOf("const importSelected"), src.indexOf("const toggle"));
    assert.ok(fn.includes("overwriteTargets"), "应区分出被勾选的重复行");
    assert.ok(fn.includes("window.confirm("), "覆盖前应弹确认");
    assert.ok(fn.includes("旧简历原文会存进历史"), "确认文案要说明旧简历会归档");
    assert.ok(fn.includes('mode: "update"') && fn.includes("candidateId: overwriteId"), "重复行应走 update + candidateId");
    assert.ok(fn.includes('mode: "create"'), "不重复的行仍走 create");
    assert.ok(fn.includes("updatedExisting: !!overwriteId"), "记录这行是覆盖更新");
    assert.ok(src.includes("已覆盖更新"), "状态列应有「已覆盖更新」");
    assert.ok(src.includes("覆盖更新选中的"), "按钮文案要随勾选类型变化");
    assert.ok(src.includes("想用这份最新简历覆盖旧档案，手动勾上它即可"), "底部提示要告诉用户怎么覆盖");
  });

  test("3) ingest 路由 update 分支改用 buildOverwriteData", () => {
    const src = read(ROUTE);
    assert.ok(
      src.includes('import { buildOverwriteData, candidateFieldsFromParsed, resumeTextFor } from "@/lib/ingest-fields"'),
      "路由应引入 buildOverwriteData",
    );
    const block = src.slice(src.indexOf('if (mode === "update" && candidateId)'), src.indexOf('if (mode === "ingest-batch")'));
    assert.ok(block.includes("buildOverwriteData"), "update 分支应调用 buildOverwriteData");
    assert.ok(block.includes("candidate_not_found"), "候选人不存在时返回 404");
    assert.ok(block.includes("archivedPrevious: archived"), "响应带归档标记");
  });

  test("4) buildOverwriteData: 字段齐 + totalWorkYears 正确 + 旧原文归档", () => {
    const jiti = getJiti();
    const { buildOverwriteData } = jiti(path.join(PROJECT_ROOT, "src/lib/ingest-fields.ts"));
    const parsed = {
      name: "冷梅钦",
      phone: "13900000006",
      gender: "女",
      age: 34,
      location: "广州",
      currentCompany: "新公司",
      currentPosition: "总经理",
      totalWorkYears: 9,
      skills: "战略,管理",
      languages: "英语",
      certifications: "PMP",
      workExperiences: JSON.stringify([{ company: "新公司", title: "总经理" }]),
      projectExperiences: JSON.stringify([{ name: "新项目" }]),
      education: JSON.stringify([{ school: "某大学", degree: "本科" }]),
      techStack: "Excel",
      managementExp: JSON.stringify({ total_years: 5 }),
      industryExp: JSON.stringify({ 制造: 9 }),
      companyTierHistory: "[]",
      businessFocus: "[]",
      softSkillsSignals: "[]",
      potentialSignals: "[]",
      redFlagSignals: "[]",
      rawResumeText: "新版简历原文",
      parseTime: 100,
      parseModel: "x",
    };
    const existing = {
      email: "old@example.com",
      phone: "13900000005",
      rawResumeText: "旧版简历原文",
      rawResumeHistory: null,
      sourceUrl: "manual",
    };
    const { data, archived } = buildOverwriteData(parsed, existing);
    assert.equal(archived, true, "旧原文应被归档");
    assert.equal(data.totalWorkYears, 9, "totalWorkYears 不能丢 (旧代码只认 years)");
    assert.equal(data.gender, "女");
    assert.equal(data.languages, "英语");
    assert.equal(data.certifications, "PMP");
    assert.equal(data.currentCompany, "新公司");
    assert.equal(data.rawResumeText, "新版简历原文");
    assert.equal(data.email, "old@example.com", "新简历没写邮箱时保留旧邮箱");
    assert.equal(data.phone, "13900000006", "新简历写了手机就用新的");
    assert.equal(data.sourceUrl, "manual", "新简历没带 rawUrl 时保留旧 sourceUrl");
    assert.ok(data.dedupedAt instanceof Date, "覆盖应记 dedupedAt");
    assert.ok(!("parseTime" in data) && !("parseModel" in data), "解析元数据不写库");
    const hist = JSON.parse(data.rawResumeHistory);
    assert.equal(hist.length, 1);
    assert.equal(hist[0].rawText, "旧版简历原文");
    assert.ok(String(hist[0].note).includes("覆盖"));

    // 旧内容与新内容相同 → 不重复堆历史
    const same = buildOverwriteData(parsed, { ...existing, rawResumeText: "新版简历原文" });
    assert.equal(same.archived, false);
    assert.ok(!("rawResumeHistory" in same.data), "原文相同时不新增历史");

    // 已有历史 → 追加而不是覆盖
    const prevHist = JSON.stringify([{ capturedAt: "2025-01-01T00:00:00.000Z", rawText: "更早原文" }]);
    const second = buildOverwriteData(parsed, { ...existing, rawResumeHistory: prevHist });
    assert.equal(second.archived, true);
    const hist2 = JSON.parse(second.data.rawResumeHistory);
    assert.equal(hist2.length, 2, "历史应是追加");
    assert.equal(hist2[0].rawText, "更早原文");
    assert.equal(hist2[1].rawText, "旧版简历原文");
  });
});
