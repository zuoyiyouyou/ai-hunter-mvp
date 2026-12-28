// 入库字段清单 · 两条链路对等性回归 (2026-11-29 第九轮)
//
// 这个测试守的是**同一类 bug 的第二、三次发生**:
//
//   第八轮: 发现 `/api/extension/ingest` (拖拽导入) 把 13 个字段硬编码成 null/ "",
//           修法是把字段清单收敛到 ingest-fields.richFields。
//   第九轮: 顺着查发现 `candidate-importer.ts` (邮件/飞书/平台采集自动入库)
//           还留着**另一份手写清单**, 而且漏的是**另一组**字段 ——
//           projectExperiences / education / managementExp / careerTimeline / careerGaps。
//           修好前一条链路对后一条毫无帮助。
//
// 所以光"把漏的补上"不够, 得让"漏"这件事本身编译不过/测试不过。
// 做法: 用 prisma/schema.prisma 里 Candidate 的可写标量列作为唯一真相,
// 断言 candidateFieldsFromParsed(完整入参) 把它们全覆盖 —— 以后谁在 schema 加了列
// 却忘了给解析产物映射, 这个测试立刻红。
//
// 运行: node --test tests/import-path-field-parity.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const jiti = getJiti();
const IF = jiti(path.join(PROJECT_ROOT, "src/lib/ingest-fields.ts"));
const { candidateFieldsFromParsed } = IF;

/** 从 schema.prisma 里抠出 Candidate 模型的标量字段名 */
function candidateScalarFields() {
  const schema = readFileSync(path.join(PROJECT_ROOT, "prisma/schema.prisma"), "utf8");
  const block = schema.match(/model Candidate \{([\s\S]*?)\n\}/);
  assert.ok(block, "schema.prisma 里找不到 model Candidate");
  const out = [];
  for (const raw of block[1].split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("//") || line.startsWith("@@")) continue;
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_\[\]?]*)/);
    if (!m) continue;
    const [, name, type] = m;
    // 只取标量列: 关系字段的类型是另一个 model 名 (首字母大写且不是 String/Float 等)
    const scalar = /^(String|Int|Float|Boolean|DateTime|Json)\??(\[\])?$/.test(type);
    if (scalar) out.push(name);
  }
  return out;
}

/**
 * 这些列不是"从简历解析出来"的, 不该由 candidateFieldsFromParsed 负责:
 *   - 主键/时间戳/外键
 *   - 身份三件套 (name/email/phone): 入库前要做 trim + 小写归一 + 查重, 由调用方显式传
 *   - 来源与原文: 每条链路来源格式不同 ("email://" / "feishu://" / 扩展的 rawUrl)
 *   - 去重/状态/收藏/标签: 由去重策略和业务操作写入, 与解析无关
 */
const NOT_FROM_PARSED = new Set([
  "id", "workspaceId", "ownerId", "originalOwnerId",
  "createdAt", "updatedAt",
  "name", "email", "phone",
  "rawResumeText", "sourceUrl",
  "rawResumeHistory", "mergedFromCandidateId", "dedupedAt",
  "status", "favorite", "tags", "autoRegenerateOnJoin",
  // 2026-12-22: 人才类型是手工新增时由用户选的 (resume/cc/talent), 不从简历解析
  "candidateType",
]);

/** 一份"解析器真实会产出"的完整入参 (字段名与 ResumeParseResult 对齐) */
const FULL_PARSED = {
  name: "张三",
  email: "zhang@example.com",
  phone: "13900000030",
  gender: "男",
  age: 33,
  location: "深圳",
  currentCompany: "某 PCB 厂",
  currentPosition: "C++ 几何内核工程师",
  currentLevel: "P7",
  currentSalary: "40-50K",
  expectedSalary: 55,
  totalWorkYears: 9,
  skills: "C++,OpenCASCADE,Qt",
  techStack: "C++,OpenCASCADE,Qt",
  workExperiences: JSON.stringify([{ company: "某厂", title: "工程师" }]),
  projectExperiences: JSON.stringify([{ name: "三维内核", role: "负责人", team_size: 10 }]),
  education: JSON.stringify([{ school: "某大学", degree: "本科" }]),
  careerTimeline: JSON.stringify([{ date: "2020-01", event: "入职" }]),
  careerGaps: "[]",
  languages: "英语",
  certifications: "PMP",
  managementExp: JSON.stringify({ total_years: 3, max_team_size: 12 }),
  industryExp: JSON.stringify({ 工业软件: 8 }),
  companyTierHistory: JSON.stringify(["上市公司"]),
  businessFocus: JSON.stringify(["toB"]),
  softSkillsSignals: JSON.stringify(["跨部门推动"]),
  potentialSignals: JSON.stringify(["两年升两级"]),
  redFlagSignals: "[]",
};

describe("1. schema 里的可写列, 解析产物映射必须全覆盖", () => {
  test("candidateFieldsFromParsed 覆盖 Candidate 的全部非来源类标量列", () => {
    const all = candidateScalarFields();
    const expected = all.filter((f) => !NOT_FROM_PARSED.has(f));
    const got = Object.keys(candidateFieldsFromParsed(FULL_PARSED));
    const missing = expected.filter((f) => !got.includes(f));
    assert.deepEqual(
      missing,
      [],
      `Candidate 有列但解析产物没映射 (会静默丢失): ${missing.join(", ")}`
    );
  });

  test("映射出来的键都在 schema 里存在 (防拼错列名)", () => {
    const all = new Set(candidateScalarFields());
    const got = Object.keys(candidateFieldsFromParsed(FULL_PARSED));
    const phantom = got.filter((f) => !all.has(f));
    assert.deepEqual(phantom, [], `映射产生了 schema 里没有的列: ${phantom.join(", ")}`);
  });

  test("第九轮补的五个字段确实写进去了", () => {
    const out = candidateFieldsFromParsed(FULL_PARSED);
    // 这五个是 candidate-importer 原来漏掉的
    for (const f of [
      "projectExperiences", "education", "managementExp", "careerTimeline", "careerGaps",
    ]) {
      assert.ok(out[f] !== undefined, `${f} 没被写入`);
      assert.ok(out[f], `${f} 有入参却写成了空值`);
    }
  });
});

describe("2. 空值的落库口径: 可空列给 null, 必填列给空串", () => {
  // Candidate 里 8 个 NOT NULL 的 String 列, 给 null 会触发 prisma 约束错误
  const REQUIRED_STRING = [
    "skills", "languages", "certifications",
    "industryExp", "companyTierHistory", "businessFocus",
    "softSkillsSignals", "potentialSignals", "redFlagSignals",
  ];

  test("全空入参时必填列是空串, 不是 null / undefined", () => {
    const out = candidateFieldsFromParsed({});
    for (const f of REQUIRED_STRING) {
      assert.equal(out[f], "", `${f} 必须给空串, 否则 prisma 报必填约束错误`);
    }
  });

  test("可空列在全空入参时给 null", () => {
    const out = candidateFieldsFromParsed({});
    for (const f of ["techStack", "projectExperiences", "managementExp", "careerTimeline", "careerGaps"]) {
      assert.equal(out[f], null, `${f} 应给 null`);
    }
  });

  test("数值列没数据时给 undefined (不写 0)", () => {
    const out = candidateFieldsFromParsed({});
    for (const f of ["age", "expectedSalary", "totalWorkYears", "currentSalary"]) {
      assert.equal(out[f], undefined, `${f} 应给 undefined, 写 0 会被当成真实值`);
    }
  });
});

describe("3. 数组形态的入参不许把 String 列写炸", () => {
  test("education / workExperiences 传数组时序列化成 JSON 串", () => {
    const out = candidateFieldsFromParsed({
      education: [{ school: "某大学" }],
      workExperiences: [{ company: "某厂" }],
    });
    assert.equal(typeof out.education, "string");
    assert.deepEqual(JSON.parse(out.education), [{ school: "某大学" }]);
    assert.equal(typeof out.workExperiences, "string");
    assert.deepEqual(JSON.parse(out.workExperiences), [{ company: "某厂" }]);
  });

  test("传字符串时原样保留 (已是 JSON 串, 不二次编码)", () => {
    const json = JSON.stringify([{ school: "某大学" }]);
    assert.equal(candidateFieldsFromParsed({ education: json }).education, json);
  });

  test("skills 传数组时收成逗号串 (与库里的主流形态一致)", () => {
    assert.equal(candidateFieldsFromParsed({ skills: ["C++", "Qt"] }).skills, "C++,Qt");
  });
});
