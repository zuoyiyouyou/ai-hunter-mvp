// AI Hunter · M4 阶段三 M4-X 跨 4 Agent P1 卡片紧急度排序 e2e 测试 (2026-08-18)
//
// 跑法: node tests/feishu-notify/calc-p1-urgency.test.mjs
//   不依赖 Next dev 启动, 纯函数测试
//
// 覆盖 (10 个 case, 3 静态 + 7 单元):
//   1.  静态: lib feishu-notify.ts export function calcP1Urgency
//   2.  静态: lib feishu-notify.ts P1UrgencyInput + P1UrgencyResult interface
//   3.  静态: 0 emoji (维护者 7/30 拍板)
//   4.  单元: calcP1Urgency(null) → normal (失败降级)
//   5.  单元: urgent: A 档 + Offer ≥ 60% + 紧急指令 3 条件全满足 → status=block + prefix="[紧急] "
//   6.  单元: high: 2 条件命中 (A + Offer) / (A + urgent) / (Offer + urgent) → status=block + prefix="[高优] "
//   7.  单元: normal: 1 条件命中 (A 档) / (Offer) / (urgent) → status=done + prefix=""
//   8.  单元: low: 全部无 → status=done + reason 含 0 条件命中
//   9.  单元: offerProb 阈值 0.6 边界 (0.59 → 不命中, 0.6 → 命中)
//   10. 单元: grade=B/C/D 不算 A 档 (走 normal/low)
//
// D-101 实战铁律: node 22 ESM 不支持 tsconfig paths alias @/lib, jiti alias {"@/lib": "<root>/src/lib"}
//
// 维护者 8/18 16:50 拍板: 都做 + 串行一起做
// M4 阶段三 = 沿用 4 Agent 继续加新维度 (5 sub)
// 本测试 = M4-X 跨 4 Agent P1 卡片紧急度排序 (calcP1Urgency helper, 4 Agent 后续按需调用)

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { createRequire } from "node:module";
const __require = createRequire(import.meta.url);
const __jitiPath = join(process.cwd(), "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti/lib/index.js");
const jitiFactory = __require(__jitiPath);

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..", "..");

const jiti = jitiFactory(import.meta.url, {
  interopDefault: true,
  esmResolve: true,
  cache: false,
  alias: { "@/lib": join(ROOT, "src/lib") },
});

const notifyMod = jiti(join(ROOT, "src/lib/feishu-notify.ts"));

// ============== 1. 静态 - export calcP1Urgency ==============

describe("[1] 静态 - lib feishu-notify.ts export function calcP1Urgency", () => {
  test("feishu-notify.ts 含 export function calcP1Urgency", () => {
    const content = readFileSync(join(ROOT, "src/lib/feishu-notify.ts"), "utf-8");
    assert.ok(
      /export\s+function\s+calcP1Urgency\s*\(/.test(content),
      "export function calcP1Urgency 缺失"
    );
  });
});

// ============== 2. 静态 - P1UrgencyInput + P1UrgencyResult ==============

describe("[2] 静态 - P1UrgencyInput + P1UrgencyResult interface", () => {
  test("feishu-notify.ts 含 P1UrgencyInput { grade/offerProbability/isUrgent } interface", () => {
    const content = readFileSync(join(ROOT, "src/lib/feishu-notify.ts"), "utf-8");
    const inputMatch = content.match(/export interface P1UrgencyInput \{([\s\S]*?)\n\}/);
    assert.ok(inputMatch, "P1UrgencyInput interface 未找到");
    const block = inputMatch[1];
    assert.ok(/grade\?:\s*"A"\s*\|\s*"B"\s*\|\s*"C"\s*\|\s*"D"\s*\|\s*null/.test(block), "grade 字段缺失");
    assert.ok(/offerProbability\?:\s*number\s*\|\s*null/.test(block), "offerProbability 字段缺失");
    assert.ok(/isUrgent\?:\s*boolean\s*\|\s*null/.test(block), "isUrgent 字段缺失");
  });

  test("feishu-notify.ts 含 P1UrgencyResult { status/priority/prefix/reason } interface", () => {
    const content = readFileSync(join(ROOT, "src/lib/feishu-notify.ts"), "utf-8");
    const resultMatch = content.match(/export interface P1UrgencyResult \{([\s\S]*?)\n\}/);
    assert.ok(resultMatch, "P1UrgencyResult interface 未找到");
    const block = resultMatch[1];
    assert.ok(/status:\s*ProgressStatus/.test(block), "status 字段缺失");
    assert.ok(/priority:\s*"low"\s*\|\s*"normal"\s*\|\s*"high"\s*\|\s*"urgent"/.test(block), "priority 字段缺失");
    assert.ok(/prefix:\s*string/.test(block), "prefix 字段缺失");
    assert.ok(/reason:\s*string/.test(block), "reason 字段缺失");
  });
});

// ============== 3. 静态 - 0 emoji ==============

describe("[3] 静态 - 0 emoji (维护者 7/30 拍板, 新加 calcP1Urgency 函数 0 emoji)", () => {
  test("calcP1Urgency 函数体内 0 emoji (历史 P1-2/P1-7 卡片 emoji 已知遗留, 不在本次范围)", () => {
    const content = readFileSync(join(ROOT, "src/lib/feishu-notify.ts"), "utf-8");
    // 找 calcP1Urgency 函数体
    const fnStart = content.indexOf("export function calcP1Urgency(");
    assert.ok(fnStart >= 0, "calcP1Urgency 函数未找到");
    // 找下一个 export function 或文件结尾
    const nextFn = content.indexOf("\nexport function ", fnStart + 1);
    const fnEnd = nextFn > 0 ? nextFn : content.length;
    const fnBody = content.slice(fnStart, fnEnd);
    const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F1E6}-\u{1F1FF}\u{FE0F}]/u;
    assert.ok(!emojiRe.test(fnBody), "calcP1Urgency 函数体含 emoji");
  });
});

// ============== 4. 单元 - 失败降级 ==============

describe("[4] 单元 - calcP1Urgency(null) → normal (失败降级)", () => {
  test("input = null → status=done + priority=normal + prefix=''", () => {
    const got = notifyMod.calcP1Urgency(null);
    assert.equal(got.status, "done");
    assert.equal(got.priority, "normal");
    assert.equal(got.prefix, "");
  });

  test("input = undefined → normal", () => {
    const got = notifyMod.calcP1Urgency(undefined);
    assert.equal(got.status, "done");
    assert.equal(got.priority, "normal");
  });

  test("input = {} (空对象, 全部 undefined) → low (0 条件命中)", () => {
    const got = notifyMod.calcP1Urgency({});
    // grade=undefined + offer=undefined + urgent=undefined → 0 条件
    assert.equal(got.status, "done");
    assert.equal(got.priority, "low");
  });
});

// ============== 5. 单元 - urgent 3 条件全满足 ==============

describe("[5] 单元 - urgent: A 档 + Offer ≥ 60% + 紧急指令 3 条件全满足", () => {
  test("A 档 + Offer 0.7 + isUrgent=true → status=block + priority=urgent + prefix='[紧急] '", () => {
    const got = notifyMod.calcP1Urgency({ grade: "A", offerProbability: 0.7, isUrgent: true });
    assert.equal(got.status, "block", "应=block (红卡)");
    assert.equal(got.priority, "urgent");
    assert.equal(got.prefix, "[紧急] ");
    assert.ok(/3 条件全满足/.test(got.reason), "reason 应含 '3 条件全满足'");
  });

  test("A 档 + Offer 0.6 (临界值) + isUrgent=true → urgent (含等号)", () => {
    const got = notifyMod.calcP1Urgency({ grade: "A", offerProbability: 0.6, isUrgent: true });
    assert.equal(got.priority, "urgent");
  });
});

// ============== 6. 单元 - high 2 条件命中 ==============

describe("[6] 单元 - high: 2 条件命中 (status=block + prefix='[高优] ')", () => {
  test("A 档 + Offer 0.7 (无 urgent) → high", () => {
    const got = notifyMod.calcP1Urgency({ grade: "A", offerProbability: 0.7 });
    assert.equal(got.status, "block", "应=block (红卡)");
    assert.equal(got.priority, "high");
    assert.equal(got.prefix, "[高优] ");
  });

  test("A 档 + isUrgent=true (无 offer) → high", () => {
    const got = notifyMod.calcP1Urgency({ grade: "A", isUrgent: true });
    assert.equal(got.priority, "high");
    assert.equal(got.prefix, "[高优] ");
  });

  test("Offer 0.7 + isUrgent=true (无 grade) → high", () => {
    const got = notifyMod.calcP1Urgency({ offerProbability: 0.7, isUrgent: true });
    assert.equal(got.priority, "high");
    assert.equal(got.prefix, "[高优] ");
  });
});

// ============== 7. 单元 - normal 1 条件命中 ==============

describe("[7] 单元 - normal: 1 条件命中 (status=done + prefix='')", () => {
  test("A 档 (无 offer 无 urgent) → normal", () => {
    const got = notifyMod.calcP1Urgency({ grade: "A" });
    assert.equal(got.status, "done");
    assert.equal(got.priority, "normal");
    assert.equal(got.prefix, "");
  });

  test("Offer 0.7 (无 grade 无 urgent) → normal", () => {
    const got = notifyMod.calcP1Urgency({ offerProbability: 0.7 });
    assert.equal(got.priority, "normal");
  });

  test("isUrgent=true (无 grade 无 offer) → normal", () => {
    const got = notifyMod.calcP1Urgency({ isUrgent: true });
    assert.equal(got.priority, "normal");
  });
});

// ============== 8. 单元 - low 全部无 ==============

describe("[8] 单元 - low: 全部无 (status=done + reason 含 0 条件命中)", () => {
  test("B 档 + Offer 0.2 → low (B 不算 A, Offer < 60%)", () => {
    const got = notifyMod.calcP1Urgency({ grade: "B", offerProbability: 0.2 });
    assert.equal(got.status, "done");
    assert.equal(got.priority, "low");
    assert.ok(/0 条件命中/.test(got.reason), "reason 应含 '0 条件命中'");
  });

  test("D 档 → low (D 不算 A)", () => {
    const got = notifyMod.calcP1Urgency({ grade: "D" });
    assert.equal(got.priority, "low");
  });

  test("grade=C + offer=0.5 + isUrgent=false → low", () => {
    const got = notifyMod.calcP1Urgency({ grade: "C", offerProbability: 0.5, isUrgent: false });
    assert.equal(got.priority, "low");
  });
});

// ============== 9. 单元 - offerProb 阈值 0.6 边界 ==============

describe("[9] 单元 - offerProb 阈值 0.6 边界 (0.59 → 不命中, 0.6 → 命中)", () => {
  test("offer=0.59 < 0.6 → 不命中 (跟 A 档组合走 normal, 1 条件)", () => {
    const got = notifyMod.calcP1Urgency({ grade: "A", offerProbability: 0.59 });
    // A 档命中, 但 Offer < 0.6 → 只有 1 条件 → normal
    assert.equal(got.priority, "normal");
  });

  test("offer=0.6 = 0.6 → 命中 (含等号, 跟 A 档组合走 high, 2 条件)", () => {
    const got = notifyMod.calcP1Urgency({ grade: "A", offerProbability: 0.6 });
    assert.equal(got.priority, "high");
  });
});

// ============== 10. 单元 - grade B/C/D 不算 A 档 ==============

describe("[10] 单元 - grade=B/C/D 不算 A 档 (走 normal/low)", () => {
  test("B + Offer 0.7 + isUrgent=true → high (B 不是 A, 但 Offer + urgent 2 条件)", () => {
    const got = notifyMod.calcP1Urgency({ grade: "B", offerProbability: 0.7, isUrgent: true });
    // B 不算 A, 所以 A+Offer+urgent 3 条件不满足 → 退到 2 条件 (Offer + urgent)
    assert.equal(got.priority, "high");
  });

  test("C + Offer 0.7 → normal (C 不是 A, 只有 Offer 1 条件)", () => {
    const got = notifyMod.calcP1Urgency({ grade: "C", offerProbability: 0.7 });
    assert.equal(got.priority, "normal");
  });

  test("D + isUrgent=true → normal (D 不是 A, 只有 urgent 1 条件)", () => {
    const got = notifyMod.calcP1Urgency({ grade: "D", isUrgent: true });
    assert.equal(got.priority, "normal");
  });
});
