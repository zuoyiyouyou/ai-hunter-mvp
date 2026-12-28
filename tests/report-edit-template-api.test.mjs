// AI Hunter · 报告在线编辑 + 报告模板 API 回归测试 (2026-12-15)
//
// 纯静态断言 (node:test + fs 读源码):
//   1) PATCH /api/fcg-recommend/[id]: 方法存在 / 权限口径 / sections 校验 / 顶层字段同步
//   2) Prisma ReportTemplate model + 20261215200000_add_report_template 迁移
//   3) /api/report-templates (GET 列表不返回 docxBase64 / POST 上传解析)
//   4) /api/report-templates/[id] (PATCH 改名改描述改状态 / DELETE 软归档)
//   5) 项目规则: 无 emoji / 无硬编码 hex 色值 / route 无顶层 await
//
// 运行: node --test tests/report-edit-template-api.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const ROOT = PROJECT_ROOT;
const readRoot = (rel) => readFileSync(path.join(ROOT, rel), "utf8");
const existsRoot = (rel) => existsSync(path.join(ROOT, rel));

const FCG_ROUTE = "src/app/api/fcg-recommend/[id]/route.ts";
const LIST_ROUTE = "src/app/api/report-templates/route.ts";
const ITEM_ROUTE = "src/app/api/report-templates/[id]/route.ts";
const SCHEMA = "prisma/schema.prisma";
const MIGRATION = "prisma/migrations/20261215200000_add_report_template/migration.sql";

function between(text, startMarker, endMarker) {
  const i = text.indexOf(startMarker);
  assert.ok(i >= 0, `找不到标记 ${startMarker}`);
  const j = endMarker ? text.indexOf(endMarker, i + startMarker.length) : -1;
  return endMarker ? text.slice(i, j < 0 ? undefined : j) : text.slice(i);
}

describe("PATCH /api/fcg-recommend/[id]", () => {
  const src = readRoot(FCG_ROUTE);

  test("1) PATCH 方法存在, 使用 requireUser + authErrorResponse, 无顶层 await", () => {
    assert.ok(existsRoot(FCG_ROUTE), "fcg-recommend/[id] route 存在");
    assert.ok(/export async function PATCH\s*\(/.test(src), "应导出 PATCH");
    assert.ok(/export async function GET\s*\(/.test(src), "GET 保持不变");
    assert.ok(src.includes("requireUser(req)"), "应使用 requireUser 鉴权");
    assert.ok(src.includes("authErrorResponse(e)"), "鉴权失败走 authErrorResponse");
    assert.ok(!/^await\s/m.test(src), "route 不应有模块级顶层 await");
  });

  test("2) 权限口径: 创建者本人或 admin/boss/leader, 否则 403 forbidden", () => {
    assert.ok(/REPORT_EDITOR_ROLES\s*=\s*\["admin",\s*"boss",\s*"leader"\]/.test(src), "角色白名单 = admin/boss/leader");
    assert.ok(src.includes("report.createdById === user.id"), "创建者本人可编辑");
    assert.ok(src.includes("REPORT_EDITOR_ROLES.includes(user.role)"), "角色白名单判定");
    assert.ok(src.includes('error: "forbidden"'), "无权限返回 forbidden");
    assert.ok(src.includes("只有报告创建者或管理员可以编辑"), "403 文案");
    assert.ok(/\{\s*status:\s*403\s*\}/.test(src), "forbidden 状态码 403");
  });

  test("3) 校验 sections: 对象/basicInfo.name/selfEvaluation/数组段/aiRecommendation 字段", () => {
    assert.ok(src.includes("normalizeSections"), "应有 sections 规范化函数");
    assert.ok(src.includes("isPlainObject(raw)"), "sections 必须是对象");
    assert.ok(src.includes("basicInfo.name 必须是非空字符串"), "basicInfo.name 必填");
    assert.ok(src.includes("selfEvaluation 必须是字符串"), "selfEvaluation 类型校验");
    for (const k of ["education", "workExperience", "projects"]) {
      assert.ok(src.includes(`Array.isArray(raw.${k})`), `${k} 必须是数组`);
    }
    assert.ok(src.includes("aiRecommendation 必须是对象"), "aiRecommendation 对象校验");
    assert.ok(src.includes("VALID_RECOMMENDATIONS"), "recommendation 走 VALID_RECOMMENDATIONS 白名单");
    assert.ok(src.includes("aiRecommendation.recommendation 必须是"), "recommendation 非法文案");
    assert.ok(src.includes("aiRecommendation.overallScore 必须是 0-100 的数字"), "overallScore 0-100 校验");
    assert.ok(src.includes("aiRecommendation.confidence 必须是 0-1 的数字"), "confidence 0-1 校验");
    assert.ok(src.includes("normalizeStringArray"), "字符串数组规范化 (trim + 过滤空串)");
    for (const k of ["strengths", "concerns", "keyPoints"]) {
      assert.ok(src.includes(`aiRecommendation.${k} 必须是字符串数组`), `${k} 字符串数组校验`);
    }
    assert.ok(src.includes('error: "invalid_sections"'), "校验失败返回 invalid_sections");
    assert.ok(/\{\s*status:\s*400\s*\}/.test(src), "校验失败状态码 400");
  });

  test("4) 写回同时同步顶层评估字段与 matchScore 规则", () => {
    assert.ok(src.includes("sections: JSON.stringify(normalized)"), "sections 整体替换为规范化 JSON");
    assert.ok(src.includes("overallScore: Math.round(ai.overallScore)"), "overallScore 同步取整");
    assert.ok(src.includes("recommendation: ai.recommendation"), "recommendation 同步");
    assert.ok(src.includes("confidence: ai.confidence"), "confidence 同步");
    assert.ok(src.includes("strengths: JSON.stringify(ai.strengths)"), "strengths JSON 同步");
    assert.ok(src.includes("concerns: JSON.stringify(ai.concerns)"), "concerns JSON 同步");
    assert.ok(src.includes("typeof ai.matchScore === \"number\""), "ai.matchScore 为数字才取整");
    assert.ok(src.includes("report.matchScore != null"), "原 matchScore 非空时保留, 不凭空虚构");
    assert.ok(!/matchScore:\s*Math\.round\(ai\.matchScore\s*\?\?\s*0\)/.test(src), "不得对缺失 matchScore 虚构 0");
  });

  test("5) 支持 title/clientName/jobTitle 可选更新 + 404/400/500 错误口径", () => {
    assert.ok(/for \(const key of \["title", "clientName", "jobTitle"\]/.test(src), "标题/客户/岗位可一并更新");
    assert.ok(src.includes('error: "not_found"'), "找不到报告 404 not_found");
    assert.ok(src.includes('error: "invalid_json"'), "非法 JSON 400");
    assert.ok(src.includes("update_failed"), "DB 异常返回 update_failed");
    assert.ok(!src.includes("new Date("), "updatedAt 由 Prisma @updatedAt 自动处理");
    const getBlock = between(src, "export async function GET", "// ============== PATCH");
    assert.ok(getBlock.includes("parseSections(report.sections)"), "GET 行为保持不变");
    assert.ok(!getBlock.includes("fcgRecommendReport.update"), "GET 块未被改动");
  });
});

describe("Prisma ReportTemplate model 与迁移", () => {
  const schema = readRoot(SCHEMA);

  test("1) schema 含 ReportTemplate model 与全部约定字段", () => {
    assert.ok(/model ReportTemplate\s*\{/.test(schema), "schema 应有 model ReportTemplate");
    const block = between(schema, "model ReportTemplate {", "\n}");
    for (const field of [
      "id", "workspaceId", "name", "description", "docxBase64", "docxText",
      "filenamePattern", "parsedFields", "contentSections", "placeholders",
      "ownerId", "status", "createdAt", "updatedAt",
    ]) {
      assert.ok(new RegExp(`\\b${field}\\s+(String|DateTime)`).test(block), `ReportTemplate 应含字段 ${field}`);
    }
    assert.ok(block.includes('@default("active")'), "status 默认 active");
    assert.ok(/createdAt\s+DateTime\s+@default\(now\(\)\)/.test(block), "createdAt 默认 now()");
    assert.ok(/updatedAt\s+DateTime\s+@default\(now\(\)\)\s+@updatedAt/.test(block), "updatedAt @updatedAt");
    assert.ok(block.includes("@@index([workspaceId])"), "workspaceId 索引");
    assert.ok(block.includes("@@index([status])"), "status 索引");
  });

  test("2) 迁移文件存在, 含 CREATE TABLE ReportTemplate + 2 个索引, 不改已有表", () => {
    assert.ok(existsRoot(MIGRATION), "迁移文件应存在");
    const sql = readRoot(MIGRATION);
    assert.ok(/CREATE TABLE (IF NOT EXISTS )?"ReportTemplate"/.test(sql), "应创建 ReportTemplate 表");
    assert.ok(/CREATE INDEX (IF NOT EXISTS )?"ReportTemplate_workspaceId_idx"/.test(sql), "workspaceId 索引");
    assert.ok(/CREATE INDEX (IF NOT EXISTS )?"ReportTemplate_status_idx"/.test(sql), "status 索引");
    for (const col of ["docxBase64", "docxText", "parsedFields", "contentSections", "placeholders", "ownerId"]) {
      assert.ok(sql.includes(`"${col}"`), `迁移应含列 ${col}`);
    }
    assert.ok(sql.includes("'active'"), "status 默认 active");
    assert.ok(!/ALTER TABLE/i.test(sql), "不应修改已有表");
    assert.ok(!/DROP /i.test(sql), "不应 DROP");
  });
});

describe("/api/report-templates 列表与上传", () => {
  const src = readRoot(LIST_ROUTE);

  test("1) 路由存在, 导出 GET/POST, maxDuration 120, nodejs runtime", () => {
    assert.ok(existsRoot(LIST_ROUTE), "report-templates route 应存在");
    assert.ok(/export async function GET\s*\(/.test(src), "应导出 GET");
    assert.ok(/export async function POST\s*\(/.test(src), "应导出 POST");
    assert.ok(src.includes('export const maxDuration = 120'), "LLM 解析设置 maxDuration = 120");
    assert.ok(src.includes('export const runtime = "nodejs"'), "runtime nodejs");
    assert.ok(!/^await\s/m.test(src), "route 无模块级顶层 await");
  });

  test("2) GET: requireUser + 默认工作区 + active + createdAt desc, 不返回 docxBase64/docxText", () => {
    const getBlock = between(src, "export async function GET", "export async function POST");
    assert.ok(getBlock.includes("requireUser(req)"), "GET 需鉴权");
    assert.ok(getBlock.includes("resolveDefaultWorkspaceId()"), "按默认工作区过滤");
    assert.ok(getBlock.includes('status: "active"'), "只返回 active 模板");
    assert.ok(getBlock.includes('orderBy: { createdAt: "desc" }'), "按 createdAt 倒序");
    assert.ok(getBlock.includes("map(summarizeTemplate)"), "GET 用摘要对象返回");
    assert.ok(!getBlock.includes("docxBase64"), "GET 不应读取/返回 docxBase64");
    assert.ok(!getBlock.includes("docxText"), "GET 不应读取/返回 docxText");
    const summary = between(src, "function summarizeTemplate", "\n}");
    assert.ok(summary.includes("fields: parseJsonArray(t.parsedFields)"), "fields 从 JSON 解析为数组");
    assert.ok(summary.includes("contentSections: parseJsonArray(t.contentSections)"), "contentSections 解析为数组");
    assert.ok(summary.includes("placeholders: parseJsonArray(t.placeholders)"), "placeholders 解析为数组");
    assert.ok(!summary.includes("docxBase64"), "摘要对象不含 docxBase64");
    assert.ok(!summary.includes("docxText"), "摘要对象不含 docxText");
  });

  test("3) POST: docx 校验 (UEsDB + 3MB) + mammoth 抽取 + 占位符 + parseReportTemplate + 落库", () => {
    const postBlock = between(src, "export async function POST");
    assert.ok(src.includes('import mammoth from "mammoth"'), "应导入 mammoth");
    assert.ok(postBlock.includes("mammoth.extractRawText("), "mammoth 抽取纯文本");
    assert.ok(postBlock.includes('Buffer.from(docxBase64, "base64")'), "base64 解码");
    assert.ok(postBlock.includes("listPlaceholdersFromDocxBase64(docxBase64)"), "占位符从 docx-export 解析");
    assert.ok(/from "@\/lib\/docx-export"/.test(src), "应 import docx-export");
    assert.ok(postBlock.includes("parseReportTemplate(docxText)"), "调用报告模板解析器");
    assert.ok(postBlock.includes("body.parse !== false"), "支持 parse=false 跳过 LLM");
    assert.ok(postBlock.includes('startsWith("UEsDB")'), "校验 zip 魔数 UEsDB");
    assert.ok(postBlock.includes("MAX_DOCX_BYTES"), "docx 大小上限常量");
    assert.ok(src.includes("3 * 1024 * 1024"), "上限 3MB");
    assert.ok(postBlock.includes('error: "invalid_docx"'), "非法 docx 返回 invalid_docx");
    assert.ok(postBlock.includes('error: "invalid_name"'), "空名称返回 invalid_name");
    assert.ok(postBlock.includes("reportTemplate.create("), "落库 ReportTemplate");
    assert.ok(postBlock.includes("docxBase64,") && postBlock.includes("docxText,"), "保存原始包与抽取文本");
    assert.ok(postBlock.includes("parsedFields: parsedFields != null ? JSON.stringify(parsedFields) : null"), "parsedFields JSON 存储");
    assert.ok(postBlock.includes("contentSections: contentSections != null ? JSON.stringify(contentSections) : null"), "contentSections JSON 存储");
    assert.ok(postBlock.includes("placeholders: JSON.stringify(placeholders)"), "placeholders JSON 存储");
    assert.ok(postBlock.includes("ownerId: user.id"), "记录 ownerId");
    assert.ok(postBlock.includes("parseError"), "解析失败不抛错, parseError 可返回");
  });
});

describe("/api/report-templates/[id] 改名改描述归档", () => {
  const src = readRoot(ITEM_ROUTE);

  test("1) 路由存在, 导出 PATCH/DELETE, 均 requireUser", () => {
    assert.ok(existsRoot(ITEM_ROUTE), "report-templates/[id] route 应存在");
    assert.ok(/export async function PATCH\s*\(/.test(src), "应导出 PATCH");
    assert.ok(/export async function DELETE\s*\(/.test(src), "应导出 DELETE");
    assert.ok(src.includes("const params = await props.params;"), "动态路由先 await props.params");
    assert.ok((src.match(/requireUser\(req\)/g) || []).length >= 2, "PATCH/DELETE 都需鉴权");
    assert.ok(!/^await\s/m.test(src), "route 无模块级顶层 await");
  });

  test("2) PATCH: name/description/status 校验, status 仅 active|archived, 404 not_found", () => {
    assert.ok(/VALID_STATUS = \["active", "archived"\]/.test(src), "status 白名单 active|archived");
    assert.ok(src.includes('error: "invalid_status"'), "非法 status 返回 invalid_status");
    assert.ok(src.includes('error: "invalid_name"'), "空 name 返回 invalid_name");
    assert.ok(src.includes('error: "not_found"') && src.includes("模板不存在"), "404 not_found");
    assert.ok(src.includes("data.name = name"), "支持改名");
    assert.ok(src.includes("data.description"), "支持改描述");
    assert.ok(src.includes("data.status = body.status"), "支持改状态");
    assert.ok(src.includes("summarizeTemplate(updated)"), "返回模板摘要");
  });

  test("3) DELETE: 软归档 status=archived, 404 not_found", () => {
    const delBlock = between(src, "export async function DELETE");
    assert.ok(delBlock.includes('status: "archived"'), "DELETE 软归档");
    assert.ok(delBlock.includes('error: "not_found"'), "不存在返回 404");
    assert.ok(delBlock.includes("return NextResponse.json({ ok: true })"), "归档成功返回 { ok: true }");
    assert.ok(!delBlock.includes("delete("), "不做物理删除");
  });
});

describe("项目规则", () => {
  const EMOJI_RE = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{2B00}-\u{2BFF}]/u;
  const HEX_RE = /["'`]#[0-9a-fA-F]{3,8}\b/;
  const files = [FCG_ROUTE, LIST_ROUTE, ITEM_ROUTE, MIGRATION];
  const schemaBlock = between(readRoot(SCHEMA), "model ReportTemplate {", "\n}");

  test("1) 改动/新建文件无 emoji (schema 仅校验新增 ReportTemplate 块)", () => {
    for (const f of files) {
      const src = readRoot(f);
      assert.ok(!EMOJI_RE.test(src), `${f} 不应含 emoji`);
    }
    assert.ok(!EMOJI_RE.test(schemaBlock), "新增 ReportTemplate model 不应含 emoji");
  });

  test("2) 新增代码无硬编码 hex 色值, 不新增 CSS", () => {
    for (const f of files) {
      const src = readRoot(f);
      assert.ok(!HEX_RE.test(src), `${f} 不应含硬编码 hex 色值`);
    }
    assert.ok(!HEX_RE.test(schemaBlock), "新增 ReportTemplate model 不应含 hex 色值");
  });
});
