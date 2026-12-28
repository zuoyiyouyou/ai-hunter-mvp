// tests/hotfix-v07302-bugs.test.mjs
// AI Hunter · v0.7.30.2 hotfix 4 bug 验证测试
//   Bug 1: 简历 workExperiences 不再是 "[]"
//   Bug 2: 5 个 STAGE 字典都含 recommended
//   Bug 3+4: DetailSections.tsx 用 createPortal 修 modal 错位
//
// 运行: node --env-file=.env.local --test tests/hotfix-v07302-bugs.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);

// 加载 .env.local
try {
  for (const line of readFileSync(path.join(PROJECT_ROOT, ".env.local"), "utf-8").split("\n")) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
} catch {}

// jiti 加载 TS
const jiti = require(path.join(PROJECT_ROOT, "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti"))(PROJECT_ROOT, {
  interopDefault: true,
  esmResolve: true,
  cache: false,
  alias: { "@": path.join(PROJECT_ROOT, "src") },
});

// ============== Bug 1: parseWorkExperiencesFromSection ==============

describe("Bug 1: parseWorkExperiencesFromSection 解析工作经历", () => {
  // jiti 1.21.7 是个 require 函数, 直接传路径即可
  const regexModule = jiti(path.join(PROJECT_ROOT, "src/lib/resume-regex.ts"));
  const { parseWorkExperiencesFromSection } = regexModule;

  test("样本 1: 中兴 + 华为 + 阿里 三段", () => {
    const text = `张伟
13900000006
北京

【工作经历】
2018.06 - 至今 中兴通讯 销售数智化变革架构师
主导销售数智化变革
2015.03 - 2018.05 华为 技术经理
负责 5G 解决方案
2012.07 - 2015.02 阿里巴巴 Java 工程师
电商后端

【教育背景】
本科 北京邮电大学
`;
    const result = parseWorkExperiencesFromSection(text);
    assert.equal(result.length, 3, "应解析 3 条工作经历");
    assert.equal(result[0].startDate, "2018.06");
    assert.equal(result[0].endDate, "至今");
    assert.equal(result[0].company, "中兴通讯");
    assert.equal(result[0].position, "销售数智化变革架构师");
    assert.equal(result[1].startDate, "2015.03");
    assert.equal(result[1].endDate, "2018.05");
    assert.equal(result[1].company, "华为");
    assert.equal(result[1].position, "技术经理");
    assert.equal(result[2].startDate, "2012.07");
    assert.equal(result[2].endDate, "2015.02");
    assert.equal(result[2].company, "阿里巴巴");
  });

  test("样本 2: 1 段 + present 英文", () => {
    const text = `【工作经历】
2019.03 - present Tencent 高级工程师
后端架构
`;
    const result = parseWorkExperiencesFromSection(text);
    assert.equal(result.length, 1);
    assert.equal(result[0].startDate, "2019.03");
    assert.match(result[0].endDate, /present|Present/i);
    // Tencent → 腾讯, 词典里是 Tencent, 识别为 Tencent 也 OK
    assert.ok(["腾讯", "Tencent"].includes(result[0].company), `company 应为 腾讯/Tencent, 实际 ${result[0].company}`);
    assert.ok(result[0].position.length > 0);
  });

  test("样本 3: 无工作经历段 → 返回空数组", () => {
    const text = `【基本信息】
张三
13900000006
`;
    const result = parseWorkExperiencesFromSection(text);
    assert.equal(result.length, 0, "无工作经历段应返空数组");
  });

  test("样本 4: 2 段 + 任 X 模式", () => {
    const text = `【工作经历】
2020.01 - 至今 字节跳动 担任高级产品经理
2017.06 - 2019.12 美团 产品经理
`;
    const result = parseWorkExperiencesFromSection(text);
    assert.equal(result.length, 2);
    assert.equal(result[0].company, "字节跳动");
    assert.ok(result[0].position.includes("产品经理"));
  });

  test("样本 5: 兜底 - 整段当一条", () => {
    const text = `【工作经历】
早年在北京从事销售工作,后转入互联网行业。
曾在多家公司担任技术负责人。
`;
    const result = parseWorkExperiencesFromSection(text);
    // 没时间段 → 整段当一条 (description 字段)
    assert.equal(result.length, 1);
    assert.equal(result[0].startDate, "");
    assert.equal(result[0].endDate, "");
    assert.ok(result[0].description.length > 0);
  });
});

// ============== Bug 2: 5 个 STAGE 字典都含 recommended ==============

describe("Bug 2: 5 个 STAGE 字典都含 recommended", () => {
  const files = [
    "src/app/advisor/candidates/[id]/DetailSections.tsx",
    "src/app/advisor/candidates/[id]/CandidateDetailPanel.tsx",
    "src/app/advisor/candidates/[id]/page.tsx",
    "src/app/advisor/projects/[id]/page.tsx",
    "src/app/admin/projects/[id]/page.tsx",
  ];
  for (const f of files) {
    test(`${f} 含 recommended`, () => {
      const content = readFileSync(path.join(PROJECT_ROOT, f), "utf-8");
      assert.match(
        content,
        /已推荐|recommended/,
        `${f} 必须含 '已推荐' 或 'recommended' 字段`
      );
    });
  }
});

// ============== Bug 3+4: DetailSections.tsx 用 createPortal ==============

describe("Bug 3+4: DetailSections.tsx 用 createPortal 修 modal 错位", () => {
  const file = "src/app/advisor/candidates/[id]/DetailSections.tsx";
  const content = readFileSync(path.join(PROJECT_ROOT, file), "utf-8");

  test("import createPortal from react-dom", () => {
    assert.match(content, /import\s*\{[^}]*createPortal[^}]*\}\s*from\s*["']react-dom["']/, "应从 react-dom 导入 createPortal");
  });

  test("修改简历 modal 用 createPortal", () => {
    // 应出现两次 createPortal(  (简历 + 推进 stage)
    const matches = content.match(/createPortal\s*\(/g);
    assert.ok(matches && matches.length >= 2, `应至少 2 次 createPortal( 调用, 实际 ${matches ? matches.length : 0} 次`);
  });

  test("2 个 modal 都收尾到 document.body", () => {
    // 出现 2 次 document.body 在 createPortal 调用里
    const portalBlocks = content.split(/createPortal\s*\(/);
    assert.ok(portalBlocks.length >= 3, `应至少 split 出 3 段 (含 2 个 createPortal), 实际 ${portalBlocks.length} 段`);
    // 第二个和第三个 block 末尾应有 document.body
    for (let i = 1; i < portalBlocks.length; i++) {
      const block = portalBlocks[i];
      assert.match(
        block,
        /document\.body/,
        `第 ${i} 个 createPortal 调用应收尾到 document.body`
      );
    }
  });
});
