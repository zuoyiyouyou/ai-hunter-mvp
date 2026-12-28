// 推荐报告附件上传入口回归测试 (2026-12-15)
//
// 起因 (维护者): 「推荐报告环节，有上传推荐报告附件入口吗？」
//
// 勘查确认的现状:
//   - 附件上传原先只在「候选人详情页」底部 AttachmentSection (10 类, 含「推荐报告」);
//   - 推荐报告详情页 /fcg-recommend/[id] 的「下一步」只有登记推荐/约面试/加入项目,
//     没有任何上传附件的入口。
//
// 本文件锁:
//   1) 报告详情页挂上了 ReportAttachmentUpload, 且传入 candidateId;
//   2) 组件复用既有候选人附件上传接口 (不新建接口), multipart type=recommendation;
//   3) 上传中有禁用态 + 错误态, 成功后显示文件名与候选人详情链接;
//   4) 后端已有 requireBusinessUser 与 type 校验 (推荐报告是合法类型)。
//
// 运行: node --test tests/report-attachment-upload.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");

describe("推荐报告详情页上传附件入口 (2026-12-15)", () => {
  test("1) 报告详情页挂载 ReportAttachmentUpload 并传 candidateId", () => {
    const page = read("app/fcg-recommend/[id]/page.tsx");
    assert.ok(
      page.includes('from "@/components/ReportAttachmentUpload"'),
      "页面应 import ReportAttachmentUpload",
    );
    assert.ok(page.includes("<ReportAttachmentUpload"), "页面应渲染上传组件");
    assert.ok(
      page.includes("candidateId={report.candidateId}"),
      "应传入报告关联的 candidateId",
    );
  });

  test("2) 组件复用既有候选人附件接口, 以 type=recommendation 上传", () => {
    const src = read("components/ReportAttachmentUpload.tsx");
    assert.ok(
      src.includes("/api/admin/candidates/${encodeURIComponent(candidateId)}/attachments"),
      "应调用既有 /api/admin/candidates/[id]/attachments",
    );
    assert.ok(src.includes('fd.append("type", "recommendation")'), "type 应为 recommendation");
    assert.ok(src.includes('fd.append("file", file)'), "应带 file 字段");
    assert.ok(src.includes("FormData"), "应使用 multipart FormData");
  });

  test("3) 上传中有禁用态、失败有错误提示、成功有文件名与详情链接", () => {
    const src = read("components/ReportAttachmentUpload.tsx");
    assert.ok(/disabled=\{uploading\}/.test(src), "上传中禁用按钮");
    assert.ok(src.includes("上传失败"), "应有失败提示");
    assert.ok(src.includes("已上传："), "成功应显示文件名");
    assert.ok(src.includes("/advisor/candidates/"), "成功应给候选人详情链接");
    assert.ok(src.includes('credentials: "same-origin"'), "应带 credentials");
  });

  test("4) 接口侧已有权限与类型校验 (advisor/leader/boss 可传, recommendation 合法)", () => {
    const api = read("app/api/admin/candidates/[id]/attachments/route.ts");
    assert.ok(api.includes("requireBusinessUser(req)"), "POST 应受业务角色守卫");
    assert.ok(api.includes("isAttachmentType(type)"), "应校验 type 合法");
    const types = read("lib/attachment-types.ts");
    assert.ok(/recommendation:\s*\{/.test(types), "attachment-types 应含 recommendation 类型");
  });
});
