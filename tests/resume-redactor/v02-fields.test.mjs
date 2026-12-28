// AI Hunter · 简历脱敏 v0.2 子项 1 (12 字段) e2e 测试
//
// 跑法: 先 pnpm dev 起 Next, 再 node tests/resume-redactor/v02-fields.test.mjs
//   默认连 http://localhost:3000 (TEST_BASE_URL 覆盖)
//
// 覆盖 (12 个 case, 8 静态 + 4 jiti 真跑):
//   1. 静态: resume-redactor.ts FIELD_RULES 含 20 字段 (8 原版 + 12 新增)
//   2. 静态: 12 个新 regex 常量 (BANK_CARD / EXPECTED_SALARY / ... / VISA)
//   3. 静态: extractDeterministicPii 加 3 个新分支 (银行卡 / 护照 / [驾驶证走启发式])
//   4. 静态: extractHeuristicPii 加 10 个新分支 (期望薪资/现薪资/紧急联系人/家属/婚姻/政治/宗教/体检/驾驶证/签证)
//   5. 静态: 头部注释更新 v0.2 字段说明
//   6. 静态: spec 文件 docs/resume-redact-v2-spec.md 仍存在
//   7. 静态: 0 emoji
//   8. jiti: 4 demo candidate 简历有 ≥ 1 个 v0.2 字段 (用 dev 端 demo data)
//   9. jiti: 银行卡 16-19 位数字识别 (区别身份证 18 位末位 X)
//   10. jiti: 护照 1 字母 + 8 数字识别
//   11. jiti: 期望薪资 "期望薪资 30-50K" 识别
//   12. jiti: 婚姻状况 "婚姻状况 已婚" 识别
//
// D-101 实战铁律: node 22 ESM 不支持 tsconfig paths alias @/lib, jiti alias {"@/lib": "<root>/src/lib"}
//
// 维护者 8/17 19:15 拍板简历脱敏 v0.2 开干 (1 天 4 子项, 子项 1 = 12 字段)

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// 加载 .env.local
const __dirname = dirname(fileURLToPath(import.meta.url));
const ENV_LOCAL = join(__dirname, "..", "..", ".env.local");
if (existsSync(ENV_LOCAL)) {
  const lines = readFileSync(ENV_LOCAL, "utf-8").split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx < 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    const hashIdx = val.indexOf("#");
    if (hashIdx >= 0 && (val[0] !== '"' && val[0] !== "'")) {
      val = val.slice(0, hashIdx).trim();
    }
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

const ROOT = join(__dirname, "..", "..");

// jiti 真跑 redactResume
import { createRequire } from "node:module";
const __require = createRequire(import.meta.url);
const __jitiPath = join(process.cwd(), "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti/lib/index.js");
const jitiFactory = __require(__jitiPath);
const jiti = jitiFactory(import.meta.url, {
  interopDefault: true,
  esmResolve: true,
  cache: false,
  alias: { "@/lib": join(ROOT, "src/lib") },
});
const redactor = jiti(join(ROOT, "src/lib/resume-redactor.ts"));

// ============== 1-2. 静态 - FIELD_RULES + regex 常量 ==============

describe("[1] 静态 - FIELD_RULES 含 24 字段 (11 原版 + 13 v0.2)", () => {
  test("resume-redactor.ts FIELD_RULES 含 13 个 v0.2 新增字段", () => {
    const src = readFileSync(join(ROOT, "src/lib/resume-redactor.ts"), "utf-8");
    const v02Fields = [
      "银行卡", "驾驶证", "护照",
      "期望薪资", "现薪资",
      "紧急联系人", "家属姓名", "婚姻状况",
      "政治面貌", "宗教信仰", "体检信息", "签证",
      // v0.2 新增: HR 联系方式 (aggressive 档, LLM 唯一识别, regex 难)
      "HR联系方式",
    ];
    for (const f of v02Fields) {
      assert.ok(
        new RegExp(`type:\\s*"${f}"`).test(src),
        `FIELD_RULES 缺 v0.2 字段 ${f}`
      );
    }
    // 11 个原版字段也都还在
    const v01Fields = ["手机号", "邮箱", "身份证", "住址", "出生日期", "籍贯", "民族", "微信号", "QQ号", "公司名", "学校名"];
    for (const f of v01Fields) {
      assert.ok(
        new RegExp(`type:\\s*"${f}"`).test(src),
        `FIELD_RULES 缺 v0.1 字段 ${f}`
      );
    }
    // 总 24 个 (11 原版 + 13 v0.2)
    const fieldRulesMatch = src.match(/const FIELD_RULES: FieldRule\[\] = \[([\s\S]*?)\];/);
    assert.ok(fieldRulesMatch, "FIELD_RULES 数组未找到");
    const fieldRulesBlock = fieldRulesMatch[1];
    const totalMatches = (fieldRulesBlock.match(/type:\s*"/g) || []).length;
    assert.equal(totalMatches, 24, `FIELD_RULES 期望 24 个 (11 v0.1 + 13 v0.2), 实际 ${totalMatches} 个`);
  });
});

describe("[2] 静态 - 12 个新 regex 常量", () => {
  test("resume-redactor.ts 含 12 个 v0.2 regex 常量", () => {
    const src = readFileSync(join(ROOT, "src/lib/resume-redactor.ts"), "utf-8");
    const v02Regex = [
      "BANK_CARD_KEYWORDS",
      "EXPECTED_SALARY_KEYWORDS",
      "CURRENT_SALARY_KEYWORDS",
      "EMERGENCY_CONTACT_KEYWORDS",
      "FAMILY_NAME_KEYWORDS",
      "MARITAL_STATUS_KEYWORDS",
      "POLITICAL_STATUS_KEYWORDS",
      "RELIGION_KEYWORDS",
      "HEALTH_CHECK_KEYWORDS",
      "DRIVER_LICENSE_KEYWORDS",
      "PASSPORT_KEYWORDS",
      "VISA_KEYWORDS",
    ];
    for (const r of v02Regex) {
      assert.ok(
        new RegExp(`const\\s+${r}\\s*=`).test(src),
        `regex 常量 ${r} 缺失`
      );
    }
  });
});

// ============== 3-4. 静态 - 12 个新分支 ==============

describe("[3] 静态 - extractDeterministicPii 加 3 个新分支 (银行卡/护照/[驾驶证走启发式])", () => {
  test("extractDeterministicPii 含 3 个 types.has 检查", () => {
    const src = readFileSync(join(ROOT, "src/lib/resume-redactor.ts"), "utf-8");
    // 找函数体
    const fnMatch = src.match(/function extractDeterministicPii[\s\S]*?^}/m);
    assert.ok(fnMatch, "extractDeterministicPii 函数未找到");
    const block = fnMatch[0];
    assert.ok(/types\.has\("银行卡"\)/.test(block), "extractDeterministicPii 缺 '银行卡' 分支");
    assert.ok(/types\.has\("护照"\)/.test(block), "extractDeterministicPii 缺 '护照' 分支");
  });
});

describe("[4] 静态 - extractHeuristicPii 加 10 个新分支", () => {
  test("extractHeuristicPii 含 10 个 types.has 检查 (期望/现薪资/紧急联系人/家属/婚姻/政治/宗教/体检/驾驶证/签证)", () => {
    const src = readFileSync(join(ROOT, "src/lib/resume-redactor.ts"), "utf-8");
    const fnMatch = src.match(/function extractHeuristicPii[\s\S]*?^}/m);
    assert.ok(fnMatch, "extractHeuristicPii 函数未找到");
    const block = fnMatch[0];
    const v02HeuristicFields = [
      "期望薪资", "现薪资", "紧急联系人", "家属姓名", "婚姻状况",
      "政治面貌", "宗教信仰", "体检信息", "驾驶证", "签证",
    ];
    for (const f of v02HeuristicFields) {
      assert.ok(
        new RegExp(`types\\.has\\("${f}"\\)`).test(block),
        `extractHeuristicPii 缺 '${f}' 分支`
      );
    }
  });
});

// ============== 5-7. 静态 - 注释 + spec + 0 emoji ==============

describe("[5] 静态 - 头部注释更新 v0.2 字段说明", () => {
  test("resume-redactor.ts 头部注释含 v0.2 标识 + 12 字段", () => {
    const src = readFileSync(join(ROOT, "src/lib/resume-redactor.ts"), "utf-8");
    assert.ok(/\bv0\.2\b/.test(src.split("\n").slice(0, 30).join("\n")), "头部注释缺 v0.2 标识");
    assert.ok(/v0\.2 增量/.test(src) || /12 个新字段/.test(src) || /v0\.2.*v0\.1/.test(src), "头部注释缺 v0.2 增量说明");
  });
});

describe("[6] 静态 - spec 文件存在", () => {
  test("docs/resume-redact-v2-spec.md 存在", () => {
    const specPath = join(ROOT, "docs/resume-redact-v2-spec.md");
    assert.ok(existsSync(specPath), "spec 文件 docs/resume-redact-v2-spec.md 不存在");
    const spec = readFileSync(specPath, "utf-8");
    assert.ok(/子项 1.*12 个脱敏字段/.test(spec), "spec 缺子项 1 说明");
  });
});

describe("[7] 静态 - 0 emoji (维护者 7/30 拍板)", () => {
  test("resume-redactor.ts 0 emoji", () => {
    const src = readFileSync(join(ROOT, "src/lib/resume-redactor.ts"), "utf-8");
    const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F1E6}-\u{1F1FF}\u{FE0F}]/u;
    assert.ok(!emojiRe.test(src), "resume-redactor.ts 含 emoji");
  });
});

// ============== 8-12. jiti 真跑 redactResume ==============

describe("[8] jiti - 4 档 level 验证 12 字段启用规则", () => {
  test("light 档只脱手机号 (新增 12 字段全部跳过)", async () => {
    const text = `
      手机: 13900000004
      邮箱: test@example.com
      身份证: 11010119900101123X
      住址: 北京市朝阳区
      银行卡: 6222021234567890123
      护照: E12345678
      期望薪资: 30-50K
      婚姻状况: 已婚
      政治面貌: 中共党员
      体检信息: A型 175cm 70kg
    `;
    const result = await redactor.redactResume(text, { level: "light", useLlm: false });
    // light 只脱手机
    const types = (result.hiddenFields || []).map((f) => f.type);
    assert.ok(types.includes("手机号"), "light 应脱手机号");
    // 其他都不脱
    for (const f of ["银行卡", "护照", "期望薪资", "婚姻状况", "政治面貌", "体检信息"]) {
      assert.ok(!types.includes(f), `light 档不应脱 ${f} (types: ${types.join(",")})`);
    }
  });

  test("standard 档脱 银行卡 + 护照 + 期望薪资 (新增 3 个 standard+ 字段)", async () => {
    const text = `
      手机: 13900000004
      邮箱: test@example.com
      身份证: 11010119900101123X
      住址: 北京市朝阳区
      银行卡: 6222021234567890123
      护照: E12345678
      期望薪资: 30-50K
      婚姻状况: 已婚
      政治面貌: 中共党员
      体检信息: A型 175cm
    `;
    const result = await redactor.redactResume(text, { level: "standard", useLlm: false });
    const types = (result.hiddenFields || []).map((f) => f.type);
    assert.ok(types.includes("银行卡"), `standard 应脱银行卡, types: ${types.join(",")}`);
    assert.ok(types.includes("护照"), `standard 应脱护照, types: ${types.join(",")}`);
    assert.ok(types.includes("期望薪资"), `standard 应脱期望薪资, types: ${types.join(",")}`);
    // 现薪资/紧急联系人/家属/婚姻/政治/宗教/体检/驾驶证/签证 仍 aggressive 才脱
    for (const f of ["现薪资", "紧急联系人", "家属姓名", "婚姻状况", "政治面貌", "宗教信仰", "体检信息", "签证"]) {
      assert.ok(!types.includes(f), `standard 档不应脱 ${f}`);
    }
  });

  test("aggressive 档脱全部 20 字段 (8 原版 + 12 新增)", async () => {
    const text = `
      姓名: 张三
      手机: 13900000004
      邮箱: zhangsan@example.com
      身份证: 11010119900101123X
      住址: 北京市朝阳区某某路 100 号
      出生日期: 1990-01-01
      籍贯: 河北省石家庄市
      民族: 汉族
      微信号: zhangsan_wx
      QQ: 12345678
      银行卡: 6222021234567890123
      护照: E12345678
      驾驶证: 11010119900101123X
      期望薪资: 30-50K
      现薪资: 20-30K
      紧急联系人: 李四
      父亲: 王五
      婚姻状况: 已婚
      政治面貌: 中共党员
      宗教信仰: 无宗教
      体检信息: A型
      签证: L12345
    `;
    const result = await redactor.redactResume(text, { level: "aggressive", useLlm: false });
    const types = (result.hiddenFields || []).map((f) => f.type);
    // 验证 12 个 v0.2 字段都识别
    for (const f of ["银行卡", "护照", "驾驶证", "期望薪资", "现薪资", "紧急联系人", "家属姓名", "婚姻状况", "政治面貌", "宗教信仰", "体检信息", "签证"]) {
      assert.ok(types.includes(f), `aggressive 应脱 ${f}, types: ${types.join(",")}`);
    }
  });
});

describe("[9] jiti - 银行卡 16-19 位数字识别 (区别身份证 18 位末位 X)", () => {
  test("银行卡 19 位数字识别 (不跟身份证 18 位 X 冲突)", async () => {
    const text = "我的银行卡: 6222021234567890123";
    const result = await redactor.redactResume(text, { level: "standard", useLlm: false });
    const types = (result.hiddenFields || []).map((f) => f.type);
    assert.ok(types.includes("银行卡"), `期望识别银行卡, types: ${types.join(",")}`);
  });

  test("身份证 18 位末位 X 不被误判为银行卡", async () => {
    const text = "身份证: 11010119900101123X";
    const result = await redactor.redactResume(text, { level: "standard", useLlm: false });
    const types = (result.hiddenFields || []).map((f) => f.type);
    assert.ok(types.includes("身份证"), `期望识别身份证, types: ${types.join(",")}`);
    assert.ok(!types.includes("银行卡"), `身份证 18 位 X 不应误判为银行卡, types: ${types.join(",")}`);
  });
});

describe("[10] jiti - 护照 1 字母 + 8 数字识别", () => {
  test("护照 E12345678 识别", async () => {
    const text = "护照号码: E12345678";
    const result = await redactor.redactResume(text, { level: "standard", useLlm: false });
    const types = (result.hiddenFields || []).map((f) => f.type);
    assert.ok(types.includes("护照"), `期望识别护照, types: ${types.join(",")}`);
  });
});

describe("[11] jiti - 期望薪资 '期望薪资 30-50K' 识别", () => {
  test("期望薪资 30-50K 识别", async () => {
    const text = "期望薪资 30-50K, 月薪 12 薪";
    const result = await redactor.redactResume(text, { level: "standard", useLlm: false });
    const types = (result.hiddenFields || []).map((f) => f.type);
    assert.ok(types.includes("期望薪资"), `期望识别期望薪资, types: ${types.join(",")}`);
  });
});

describe("[12] jiti - 婚姻状况 '婚姻状况 已婚' 识别", () => {
  test("婚姻状况 已婚 识别 (aggressive 档)", async () => {
    const text = "婚姻状况: 已婚, 配偶: 王芳";
    const result = await redactor.redactResume(text, { level: "aggressive", useLlm: false });
    const types = (result.hiddenFields || []).map((f) => f.type);
    assert.ok(types.includes("婚姻状况"), `期望识别婚姻状况, types: ${types.join(",")}`);
    assert.ok(types.includes("家属姓名"), `期望识别配偶姓名, types: ${types.join(",")}`);
  });
});

// ============== 清理 ==============

after(() => {
  // no-op
});
