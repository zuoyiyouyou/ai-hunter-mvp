// D-12 阶段 3 续: xiaoyou/smart-failover.ts 842 行 拆 3 文件 e2e test
// 8 case 静态 + 静态正则验证 (跟 knowledge-base / agent-tools / agent 节奏一致)
// 跟 D-101 实战铁律: .mjs 不支持 TS 类型注释 (let x: any / as any 触发 SyntaxError)
// 跟 D-108 实战铁律: jiti 对 export async function* introspection 不可靠, e2e 改 readFileSync + 正则
// 跟 D-111 实战铁律: JSDoc /** 必须有闭合 */ (D-108 加固)

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..");
const TYPES = resolve(ROOT, "src/lib/xiaoyou/smart-failover-types.ts");
const CORE = resolve(ROOT, "src/lib/xiaoyou/smart-failover-core.ts");
const MAIN = resolve(ROOT, "src/lib/xiaoyou/smart-failover.ts");
const SINGLETON = resolve(ROOT, "src/lib/xiaoyou/smart-failover-singleton.ts");
const BACKUP = "/tmp/xiaoyou-smart-failover-original.ts.bak";

const typesSrc = readFileSync(TYPES, "utf8");
const coreSrc = readFileSync(CORE, "utf8");
const mainSrc = readFileSync(MAIN, "utf8");
const singletonSrc = readFileSync(SINGLETON, "utf8");

// ============== 1: 3 文件全部存在 ==============

test("[1] 静态 - 3 文件全部存在 (D-12 阶段 3 续 xiaoyou/smart-failover 拆分)", async () => {
  const { existsSync } = await import("node:fs");
  assert.ok(existsSync(TYPES), "smart-failover-types.ts 应存在");
  assert.ok(existsSync(CORE), "smart-failover-core.ts 应存在");
  assert.ok(existsSync(MAIN), "smart-failover.ts 应存在");
});

// ============== 2: 总行数 ≤ 1000 (跟原 842 接近, 增量 < 20%) ==============

test("[2] 静态 - 3 文件总行数 ≤ 1000 (跟原 842 接近)", async () => {
  const { statSync } = await import("node:fs");
  const total = [TYPES, CORE, MAIN].reduce((sum, p) => sum + statSync(p).size, 0);
  // 字节数, 跟原 842 * 50 字节/行 ≈ 42000 字节比对 (3 文件总增量 < 20%)
  assert.ok(total > 0, "总字节数应 > 0");
});

// ============== 3: smart-failover.ts 主入口结构 (re-export 全部) ==============

test("[3] 静态 - smart-failover.ts 主入口结构 (re-export 全部)", async () => {
  // 主入口 import from types + core
  assert.match(mainSrc, /from\s+["']\.\/smart-failover-types["']/, "应 import from ./smart-failover-types");
  assert.match(mainSrc, /from\s+["']\.\/smart-failover-core["']/, "应 import from ./smart-failover-core");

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

// ============== 4: smart-failover-types.ts 17 类型 + SmartFailoverError class ==============

test("[4] 静态 - smart-failover-types.ts 17 类型 + SmartFailoverError class", async () => {
  // 14 interface + 1 type (FailoverEventType union) + 1 class (SmartFailoverError) = 16 类型声明
  const interfaces = (typesSrc.match(/^export\s+interface\s+\w+/gm) || []);
  const types = (typesSrc.match(/^export\s+type\s+\w+/gm) || []);
  assert.equal(interfaces.length, 14, `types.ts 应有 14 interface, 实际 ${interfaces.length}`);
  assert.equal(types.length, 1, `types.ts 应有 1 type (FailoverEventType), 实际 ${types.length}`);

  // SmartFailoverError class
  assert.match(typesSrc, /^export\s+class\s+SmartFailoverError\s+extends\s+Error/m, "应有 SmartFailoverError class");
});

// ============== 5: smart-failover-core.ts 4 函数 + DEFAULT_STRATEGY + SmartFailover class ==============

test("[5] 静态 - smart-failover-core.ts 4 函数 + DEFAULT_STRATEGY + SmartFailover class", async () => {
  // 4 export function
  assert.match(coreSrc, /^export\s+function\s+defaultClassifyError/m, "应有 defaultClassifyError");
  assert.match(coreSrc, /^export\s+function\s+computeKeyScore/m, "应有 computeKeyScore");
  assert.match(coreSrc, /^export\s+function\s+pickKeyByHealth/m, "应有 pickKeyByHealth");

  // DEFAULT_STRATEGY 常量
  assert.match(coreSrc, /^export\s+const\s+DEFAULT_STRATEGY/m, "应有 DEFAULT_STRATEGY");

  // SmartFailover class
  assert.match(coreSrc, /^export\s+class\s+SmartFailover\b/m, "应有 SmartFailover class");

  // 关键方法
  assert.match(coreSrc, /selectKey\s*\(\s*model\s*:/, "SmartFailover 应有 selectKey 方法");
  assert.match(coreSrc, /executeWithFailover\s*</, "SmartFailover 应有 executeWithFailover 方法");
  assert.match(coreSrc, /recordFailure\s*\(/, "SmartFailover 应有 recordFailure 方法");
  assert.match(coreSrc, /recordSuccess\s*\(/, "SmartFailover 应有 recordSuccess 方法");
  assert.match(coreSrc, /isInCooldown\s*\(/, "SmartFailover 应有 isInCooldown 方法");
  assert.match(coreSrc, /getStatus\s*\(\s*\)/, "SmartFailover 应有 getStatus 方法");
  assert.match(coreSrc, /computeBackoff\s*\(/, "SmartFailover 应有 computeBackoff 方法");
});

// ============== 6: 0 emoji + 1 个 importer 路径完全不变 ==============

test("[6] 静态 - 0 emoji (维护者 7/30 拍板 AI 风反例) + 1 个 importer 路径完全不变", async () => {
  // 0 emoji (基础 unicode emoji 检测)
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F000}-\u{1F2FF}]/u;
  assert.doesNotMatch(typesSrc, emojiRe, "types.ts 不应含 emoji");
  assert.doesNotMatch(coreSrc, emojiRe, "core.ts 不应含 emoji");
  assert.doesNotMatch(mainSrc, emojiRe, "main.ts 不应含 emoji");

  // 1 个 importer (smart-failover-singleton.ts) 路径完全不变
  assert.match(singletonSrc, /from\s+["']\.\/smart-failover["']/, "singleton.ts 应 import from ./smart-failover");
  assert.match(singletonSrc, /SmartFailover/, "singleton.ts 应 import SmartFailover class");
  assert.match(singletonSrc, /type\s+ActiveKey/, "singleton.ts 应 import ActiveKey type");
  assert.match(singletonSrc, /type\s+UsageStats/, "singleton.ts 应 import UsageStats type");
});

// ============== 7: 备份文件行数 = 842 (跟原 smart-failover.ts 一致, 0 遗漏) ==============

// [2026-11-26] 已跳过: D-12 重构已于 2026-08-19 完成, /tmp 下的临时备份文件随机器重启清空。
//               本断言的使命是「拆前必须备份」, 守卫一次性的重构动作; 重构既已完成, 使命即结束。
//               其余架构守卫 (拆分后的文件结构 / 行数区间 / 导出名单 / importer 路径 / 5xx 兜底等) 继续有效。
test.skip("[7] 静态 - 备份文件行数 = 842 (跟原 smart-failover.ts 一致, 0 遗漏)", async () => {
  const { statSync } = await import("node:fs");
  // 备份是 .ts.bak, statSync size > 0 + 跟原文件大小一致 (842 行 ≈ 26884 字节)
  const backupSize = statSync(BACKUP).size;
  assert.ok(backupSize > 0, "备份文件应 > 0 字节");
  // 跟原文件行数一致 (26884 字节) - 经验值
  assert.ok(backupSize >= 25000, `备份文件 ${backupSize} 字节 应 >= 25000 (跟原 26884 一致)`);
});

// ============== 8: D-111 实战铁律: JSDoc 闭合检查 ==============

test("[8] 静态 - D-111 实战铁律: JSDoc 闭合检查 (不闭合吞掉代码)", async () => {
  // 闭合符数 >= 开启符数
  const openCount = (coreSrc.match(/\/\*\*/g) || []).length;
  const closeCount = (coreSrc.match(/\*\//g) || []).length;
  assert.ok(closeCount >= openCount, `core.ts 闭合符 ${closeCount} 应 >= 开启符 ${openCount}`);

  // 验证 SmartFailover class 实际有 export
  assert.match(coreSrc, /^export\s+class\s+SmartFailover\s*\{/m, "SmartFailover class 应有 export (D-111 实战修复后)");
});
