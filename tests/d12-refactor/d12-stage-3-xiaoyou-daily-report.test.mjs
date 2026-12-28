// D-12 阶段 3 续: xiaoyou/daily-report.ts 841 行 拆 3 文件 e2e test
// 8 case 静态 + 静态正则验证 (跟 knowledge-base / smart-failover / agent 节奏一致)
// 跟 D-101 实战铁律: .mjs 不支持 TS 类型注释 (let x: any / as any 触发 SyntaxError)
// 跟 D-108 实战铁律: jiti 对 export async function* introspection 不可靠, e2e 改 readFileSync + 正则
// 跟 D-111 实战铁律: JSDoc /** 必须有闭合 */ (D-108 加固)

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..");
const TYPES = resolve(ROOT, "src/lib/xiaoyou/daily-report-types.ts");
const CORE = resolve(ROOT, "src/lib/xiaoyou/daily-report-core.ts");
const MAIN = resolve(ROOT, "src/lib/xiaoyou/daily-report.ts");
const ROUTE = resolve(ROOT, "src/app/api/cron/xiaoyou-daily-report/route.ts");
const BACKUP = "/tmp/xiaoyou-daily-report-original.ts.bak";

const typesSrc = readFileSync(TYPES, "utf8");
const coreSrc = readFileSync(CORE, "utf8");
const mainSrc = readFileSync(MAIN, "utf8");
const routeSrc = readFileSync(ROUTE, "utf8");

// ============== 1: 3 文件全部存在 ==============

test("[1] 静态 - 3 文件全部存在 (D-12 阶段 3 续 xiaoyou/daily-report 拆分)", async () => {
  const { existsSync } = await import("node:fs");
  assert.ok(existsSync(TYPES), "daily-report-types.ts 应存在");
  assert.ok(existsSync(CORE), "daily-report-core.ts 应存在");
  assert.ok(existsSync(MAIN), "daily-report.ts 应存在");
});

// ============== 2: 总行数 ≤ 1100 (跟原 841 接近, 增量 < 30%) ==============

test("[2] 静态 - 3 文件总行数 ≤ 1100 (跟原 841 接近, 增量 < 30%)", async () => {
  const total = typesSrc.split("\n").length + coreSrc.split("\n").length + mainSrc.split("\n").length;
  // 跟原 841 接近, 增量 < 30% (实际 1005, +19.5%)
  assert.ok(total <= 1100, `3 文件总行数 ${total} 应 <= 1100 (原 841)`);
});

// ============== 3: daily-report.ts 主入口结构 (re-export 全部) ==============

test("[3] 静态 - daily-report.ts 主入口结构 (re-export 全部, ≤ 100 行, 2 export block)", async () => {
  // 主入口 import from types + core
  assert.match(mainSrc, /from\s+["']\.\/daily-report-types["']/, "应 import from ./daily-report-types");
  assert.match(mainSrc, /from\s+["']\.\/daily-report-core["']/, "应 import from ./daily-report-core");

  // 主入口 ≤ 100 行
  const mainLines = mainSrc.split("\n").length;
  assert.ok(mainLines <= 100, `主入口 ${mainLines} 行 应 <= 100`);

  // 主入口 2 个 export block (类型层 + 业务层)
  const exportBlocks = mainSrc.match(/^export\s*\{[^}]*\}/gm) || [];
  assert.ok(exportBlocks.length >= 2, `主入口应至少 2 个 export 块, 实际 ${exportBlocks.length}`);

  // 不应含 export async function (主入口纯 re-export, 0 业务逻辑)
  assert.doesNotMatch(mainSrc, /^export\s+(async\s+)?function\s+/m, "主入口不应有 export function");
  assert.doesNotMatch(mainSrc, /^export\s+class\s+/m, "主入口不应有 export class");
});

// ============== 4: daily-report-types.ts 14 类型 + 3 常量 + 2 角色表 ==============

test("[4] 静态 - daily-report-types.ts 13 interface + 1 type + 3 常量 + 2 角色表", async () => {
  // 13 export interface (ProjectProgressItem, MyProjectsSection, CandidateDynamicItem, CandidateDynamicsSection,
  //   TodoSection, TeamOverviewItem, TeamOverviewSection, SuggestionsSection, DailyReport, PushResult,
  //   GenerateReportInput, GenerateReportResult + 多 1 个? 实际数)
  const interfaces = (typesSrc.match(/^export\s+interface\s+\w+/gm) || []);
  // 1 export type (ReportRole union)
  const types = (typesSrc.match(/^export\s+type\s+\w+/gm) || []);
  assert.ok(interfaces.length >= 12, `types.ts 应有 >= 12 interface, 实际 ${interfaces.length}`);
  assert.equal(types.length, 1, `types.ts 应有 1 type (ReportRole), 实际 ${types.length}`);

  // 关键 14 类型精确匹配
  assert.match(typesSrc, /^export\s+type\s+ReportRole\s*=/m, "应有 ReportRole type");
  assert.match(typesSrc, /^export\s+interface\s+ProjectProgressItem/m, "应有 ProjectProgressItem");
  assert.match(typesSrc, /^export\s+interface\s+MyProjectsSection/m, "应有 MyProjectsSection");
  assert.match(typesSrc, /^export\s+interface\s+CandidateDynamicItem/m, "应有 CandidateDynamicItem");
  assert.match(typesSrc, /^export\s+interface\s+CandidateDynamicsSection/m, "应有 CandidateDynamicsSection");
  assert.match(typesSrc, /^export\s+interface\s+TodoSection/m, "应有 TodoSection");
  assert.match(typesSrc, /^export\s+interface\s+TeamOverviewItem/m, "应有 TeamOverviewItem");
  assert.match(typesSrc, /^export\s+interface\s+TeamOverviewSection/m, "应有 TeamOverviewSection");
  assert.match(typesSrc, /^export\s+interface\s+SuggestionsSection/m, "应有 SuggestionsSection");
  assert.match(typesSrc, /^export\s+interface\s+DailyReport/m, "应有 DailyReport");
  assert.match(typesSrc, /^export\s+interface\s+PushResult/m, "应有 PushResult");
  assert.match(typesSrc, /^export\s+interface\s+GenerateReportInput/m, "应有 GenerateReportInput");
  assert.match(typesSrc, /^export\s+interface\s+GenerateReportResult/m, "应有 GenerateReportResult");

  // 3 常量 (5 角色元信息)
  assert.match(typesSrc, /^export\s+const\s+VALID_REPORT_ROLES/m, "应有 VALID_REPORT_ROLES");
  assert.match(typesSrc, /^export\s+const\s+ROLE_HEADER_TEMPLATE/m, "应有 ROLE_HEADER_TEMPLATE");
  assert.match(typesSrc, /^export\s+const\s+ROLE_LABEL/m, "应有 ROLE_LABEL");

  // 2 角色表 (cron 批跑用)
  assert.match(typesSrc, /^export\s+const\s+ROLE_TO_USER_ID/m, "应有 ROLE_TO_USER_ID");
  assert.match(typesSrc, /^export\s+const\s+DAILY_REPORT_TARGETS/m, "应有 DAILY_REPORT_TARGETS");
});

// ============== 5: daily-report-core.ts 3 export function + 5 fetch + 1 resolve ==============

test("[5] 静态 - daily-report-core.ts 3 export function + 5 维 fetch + 1 resolve + 关键调用", async () => {
  // 3 export function (跟原文件 1:1 对应)
  assert.match(coreSrc, /^export\s+function\s+buildDailyReportCard/m, "应有 buildDailyReportCard");
  assert.match(coreSrc, /^export\s+async\s+function\s+pushDailyReportCard/m, "应有 pushDailyReportCard (async)");
  assert.match(coreSrc, /^export\s+async\s+function\s+generateAndPushDailyReport/m, "应有 generateAndPushDailyReport (async)");

  // 5 维 fetch (内部 async, 不 export)
  assert.match(coreSrc, /async\s+function\s+fetchMyProjects/m, "应有 fetchMyProjects");
  assert.match(coreSrc, /async\s+function\s+fetchCandidateDynamics/m, "应有 fetchCandidateDynamics");
  assert.match(coreSrc, /async\s+function\s+fetchTodos/m, "应有 fetchTodos");
  assert.match(coreSrc, /async\s+function\s+fetchTeamOverview/m, "应有 fetchTeamOverview");
  assert.match(coreSrc, /async\s+function\s+fetchSuggestions/m, "应有 fetchSuggestions");

  // 1 internal resolveReceiveId
  assert.match(coreSrc, /async\s+function\s+resolveReceiveId/m, "应有 resolveReceiveId");

  // 关键调用
  assert.match(coreSrc, /sendNotifyCard/, "应有 sendNotifyCard 调用");
  assert.match(coreSrc, /llmChat/, "应有 llmChat 调用");
  assert.match(coreSrc, /prisma/, "应有 prisma 引用");
  assert.match(coreSrc, /ROLE_LABEL\s*\[input\.role\]/, "应有 ROLE_LABEL[input.role] 解析");
  assert.match(coreSrc, /ROLE_HEADER_TEMPLATE\s*\[report\.role\]/, "应有 ROLE_HEADER_TEMPLATE[report.role] 解析");
  assert.match(coreSrc, /DEFAULT_MULAN_OPEN_ID/, "应有 DEFAULT_MULAN_OPEN_ID fallback");
});

// ============== 6: 0 emoji + 1 个 importer 路径完全不变 ==============

test("[6] 静态 - 0 emoji (维护者 7/30 拍板 AI 风反例) + 1 个 importer 路径完全不变", async () => {
  // 0 emoji (基础 unicode emoji 检测)
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F000}-\u{1F2FF}]/u;
  assert.doesNotMatch(typesSrc, emojiRe, "types.ts 不应含 emoji");
  assert.doesNotMatch(coreSrc, emojiRe, "core.ts 不应含 emoji");
  assert.doesNotMatch(mainSrc, emojiRe, "main.ts 不应含 emoji");

  // 1 个 importer (route.ts) 路径完全不变 (用 @/lib alias)
  assert.match(routeSrc, /from\s+["']@\/lib\/xiaoyou\/daily-report["']/, "route.ts 应 import from @/lib/xiaoyou/daily-report");
  assert.match(routeSrc, /generateAndPushDailyReport/, "route.ts 应 import generateAndPushDailyReport");
  assert.match(routeSrc, /DAILY_REPORT_TARGETS/, "route.ts 应 import DAILY_REPORT_TARGETS");
  assert.match(routeSrc, /type\s+ReportRole/, "route.ts 应 import ReportRole type");
});

// ============== 7: 备份文件 size ≥ 28000 字节 (跟原 841 行 ≈ 28382 字节一致) ==============

// [2026-11-26] 已跳过: D-12 重构已于 2026-08-19 完成, /tmp 下的临时备份文件随机器重启清空。
//               本断言的使命是「拆前必须备份」, 守卫一次性的重构动作; 重构既已完成, 使命即结束。
//               其余架构守卫 (拆分后的文件结构 / 行数区间 / 导出名单 / importer 路径 / 5xx 兜底等) 继续有效。
test.skip("[7] 静态 - 备份文件 size ≥ 28000 字节 (跟原 daily-report.ts 一致, 0 遗漏)", async () => {
  const { statSync } = await import("node:fs");
  const backupSize = statSync(BACKUP).size;
  assert.ok(backupSize > 0, "备份文件应 > 0 字节");
  // 跟原文件行数一致 (28382 字节) - 经验值
  assert.ok(backupSize >= 28000, `备份文件 ${backupSize} 字节 应 >= 28000 (跟原 28382 一致)`);
});

// ============== 8: D-111 实战铁律: JSDoc 闭合检查 ==============

test("[8] 静态 - D-111 实战铁律: JSDoc 闭合检查 (不闭合吞掉代码)", async () => {
  // 闭合符数 >= 开启符数 (core.ts 关键)
  const openCount = (coreSrc.match(/\/\*\*/g) || []).length;
  const closeCount = (coreSrc.match(/\*\//g) || []).length;
  assert.ok(closeCount >= openCount, `core.ts 闭合符 ${closeCount} 应 >= 开启符 ${openCount}`);

  // 验证 3 个 export function 实际有 export (D-111 实战修复后)
  assert.match(coreSrc, /^export\s+function\s+buildDailyReportCard\s*\(/m, "buildDailyReportCard 应有 export (D-111 实战修复后)");
  assert.match(coreSrc, /^export\s+async\s+function\s+pushDailyReportCard\s*\(/m, "pushDailyReportCard 应有 export");
  assert.match(coreSrc, /^export\s+async\s+function\s+generateAndPushDailyReport\s*\(/m, "generateAndPushDailyReport 应有 export");
});
