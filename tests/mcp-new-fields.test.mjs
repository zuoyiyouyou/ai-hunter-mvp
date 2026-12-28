// AI Hunter · MCP 工具补齐新字段 (2026-12-22)
//   create_project 支持 dateNeeded；ingest_candidate 支持 candidateType
// 运行: node --test tests/mcp-new-fields.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

describe("MCP 工具补齐新字段 (2026-12-22)", () => {
  test("create_project 接受 dateNeeded 并落库/返回", () => {
    const code = stripComments(read("src/lib/mcp-server.ts"));
    assert.ok(code.includes("dateNeeded: z"), "create_project 应有 dateNeeded 入参");
    assert.ok(code.includes("dateNeeded 不是合法日期"), "非法日期应抛错");
    assert.ok(code.includes("dateNeeded,"), "应写入 project data");
    assert.ok(code.includes("dateNeeded: created.dateNeeded"), "返回带 dateNeeded");
  });

  test("ingest_candidate 接受 candidateType 并落库/返回", () => {
    const code = stripComments(read("src/lib/mcp-server.ts"));
    assert.ok(code.includes('.enum(["resume", "cc", "talent"])'), "candidateType 枚举");
    assert.ok(code.includes('candidateType: args.candidateType || "resume"'), "缺省 resume");
    assert.ok(code.includes("candidateType: created.candidateType"), "返回带 candidateType");
  });
});
