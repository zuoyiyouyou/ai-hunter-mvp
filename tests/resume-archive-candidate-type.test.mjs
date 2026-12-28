// AI Hunter · 旧简历存附件 + 人才类型 (2026-12-22 品聘借鉴)
//
// 1) ingest 各重复分支: 被覆盖/被替换/并存/存为附件时, 旧 rawResumeText 存成 CandidateAttachment (txt)
// 2) 手工新增候选人: candidateType (resume/cc/talent) 校验与落库; 新建页下拉; 详情页展示 CC/优质人才
//
// 运行: node --test tests/resume-archive-candidate-type.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const HELPER = "src/lib/resume-archive.ts";
const INGEST = "src/app/api/extension/ingest/route.ts";
const ADMIN = "src/app/api/admin/candidates/route.ts";
const NEW_PAGE = "src/app/advisor/candidates/new/page.tsx";
const DETAIL = "src/app/advisor/candidates/[id]/page.tsx";

describe("旧简历存附件 + 人才类型 (2026-12-22)", () => {
  test("1) resume-archive helper: 写 storage + CandidateAttachment, 失败不抛", () => {
    assert.ok(existsSync(path.join(PROJECT_ROOT, HELPER)), "应新建 src/lib/resume-archive.ts");
    const code = stripComments(read(HELPER));
    assert.ok(code.includes("getStorage") && code.includes("buildAttachmentKey"), "用 storage 存文件");
    assert.ok(code.includes("candidateAttachment.create"), "写 CandidateAttachment");
    assert.ok(code.includes("text/plain"), "txt 附件");
    assert.ok(code.includes("try {") && code.includes("catch"), "失败不阻塞主流程");
    assert.ok(code.includes("旧简历"), "文件名带旧简历");
  });

  test("2) ingest: 各重复分支都调用 archiveResumeTextAsAttachment", () => {
    const code = stripComments(read(INGEST));
    assert.ok(code.includes('from "@/lib/resume-archive"'), "应引入 helper");
    const calls = code.match(/archiveResumeTextAsAttachment\(/g) || [];
    assert.ok(calls.length >= 4, `应覆盖 update/replace/keep-both/keep-history-only 分支, 实际 ${calls.length} 处`);
    assert.ok(code.includes("archivedAttachmentId"), "update 响应返回附件 id");
  });

  test("3) candidateType: API 校验 + 新建页下拉 + 详情展示", () => {
    const api = stripComments(read(ADMIN));
    assert.ok(api.includes("invalid_candidate_type"), "非法 candidateType 应 400");
    assert.ok(api.includes("candidateType,"), "应写入 candidateType");
    const np = stripComments(read(NEW_PAGE));
    assert.ok(np.includes("candidateType"), "新建页应有 candidateType 状态");
    assert.ok(np.includes("CC 候选人"), "新建页应有 CC 候选人选项");
    assert.ok(np.includes("优质人才"), "新建页应有优质人才选项");
    const detail = stripComments(read(DETAIL));
    assert.ok(detail.includes("CC 候选人"), "详情页应显示 CC 候选人 标签");
    assert.ok(detail.includes("优质人才"), "详情页应显示 优质人才 标签");
    assert.ok(detail.includes("dbCandidate.candidateType"), "读取 candidateType");
  });
});
