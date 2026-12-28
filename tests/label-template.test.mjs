// AI Hunter · 标签模板 ([ xxx ] 空位) 回归测试 (2026-12-16)
//
// 覆盖:
//   1) 标签空位识别: 跨 <w:t>/run 的 [ xxx ] 正确合并识别, 标签/提示/章节正确
//   2) 标签空位替换: 只替换空位文本, 保留其余 run 文本与 rPr 格式, 多行值生成 <w:br/>, XML 转义
//   3) 真实 FCG 模板: 62 个空位 / 5 个标题; 全部填充后 mammoth 可读且无残留 [ ... ], document.xml 合法
//   4) 确定性字段映射: 推荐企业/职位/姓名/年龄/学历/专业/工作年限/地点/薪酬来自报告, 出生年份不误填
//   5) LLM 填充 prompt: 含全部 slotId 与报告数据
//   6) 静态: 导出/上传路由/页面/导出条接入标签模板
//
// 运行: node --test tests/label-template.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { inflateRawSync } from "node:zlib";
import { PROJECT_ROOT, getJiti } from "./_jiti-helper.mjs";
import mammoth from "mammoth";

const jiti = getJiti();
const docxLib = jiti(path.join(PROJECT_ROOT, "src/lib/docx-export.ts"));
const fillLib = jiti(path.join(PROJECT_ROOT, "src/lib/label-template-fill.ts"));

const {
  extractLabelTemplateInfoFromDocumentXml,
  extractLabelSlotsFromDocumentXml,
  replaceLabelSlotsInDocumentXml,
  inspectLabelTemplateFromDocxBase64,
  buildDocxFromLabelTemplate,
} = docxLib;
const { buildDeterministicLabelValues, buildFillUserPrompt, buildProseFallbackValues } = fillLib;

const FIXTURE = path.join(PROJECT_ROOT, "tests/fixtures/fcg-label-template.docx");
const fixtureBase64 = () => readFileSync(FIXTURE).toString("base64");

const S = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");

function concatParagraphText(xml, index) {
  const paras = [...xml.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)].map((m) => m[0]);
  const p = paras[index] || "";
  return [...p.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map((m) => m[1]).join("");
}

function readDocXmlFromDocx(buf) {
  let off = 0;
  while (off < buf.length - 4 && buf.readUInt32LE(off) === 0x04034b50) {
    const method = buf.readUInt16LE(off + 8);
    const csize = buf.readUInt32LE(off + 18);
    const nlen = buf.readUInt16LE(off + 26);
    const elen = buf.readUInt16LE(off + 28);
    const name = buf.slice(off + 30, off + 30 + nlen).toString("utf8");
    const ds = off + 30 + nlen + elen;
    if (name === "word/document.xml") {
      const raw = buf.slice(ds, ds + csize);
      return (method === 0 ? raw : inflateRawSync(raw)).toString("utf8");
    }
    off = ds + csize;
  }
  return "";
}

const SAMPLE_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>推荐企业：</w:t></w:r><w:r><w:t>[ xx</w:t></w:r><w:r><w:t>x ]</w:t></w:r></w:p>
<w:p><w:r><w:t>推荐理由：</w:t></w:r></w:p>
<w:p><w:r><w:t>优势：[ xxx ]</w:t></w:r><w:r><w:t>（保留）</w:t></w:r></w:p>
</w:body></w:document>`;

describe("标签空位识别 (纯函数)", () => {
  test("1) 跨 <w:t>/run 的空位正确合并, 标签/提示/章节提取正确", () => {
    const info = extractLabelTemplateInfoFromDocumentXml(SAMPLE_XML);
    assert.equal(info.slots.length, 2);
    const s0 = info.slots[0];
    assert.equal(s0.id, "p0_0");
    assert.equal(s0.paragraphIndex, 0);
    assert.equal(s0.label, "推荐企业");
    assert.equal(s0.hint, "xxx");
    assert.equal(s0.paragraph, "推荐企业：[ xxx ]");

    const s1 = info.slots[1];
    assert.equal(s1.id, "p2_0");
    assert.equal(s1.label, "优势");
    assert.equal(s1.hint, "xxx");
    assert.equal(s1.section, "推荐理由：");
    assert.deepEqual(info.headings, ["推荐理由："]);
  });

  test("2) 无空位/非 zip 输入安全返回空", () => {
    assert.deepEqual(extractLabelSlotsFromDocumentXml("<w:document><w:body><w:p><w:r><w:t>纯文本</w:t></w:r></w:p></w:body></w:document>"), []);
    assert.deepEqual(inspectLabelTemplateFromDocxBase64(""), { slots: [], headings: [] });
    assert.deepEqual(inspectLabelTemplateFromDocxBase64("bm90LWEtZG9jeA=="), { slots: [], headings: [] });
  });
});

describe("标签空位替换 (纯函数)", () => {
  test("3) 只替换空位文本, 保留其余 run/格式, 多行值与 XML 转义正确", () => {
    const out = replaceLabelSlotsInDocumentXml(SAMPLE_XML, {
      p0_0: "某科技有限公司",
      p2_0: "A&B <C>\n第二行",
    });
    assert.equal(concatParagraphText(out, 0), "推荐企业：某科技有限公司");
    assert.ok(!out.includes("[ xx"), "跨 run 的原始空位不应残留");
    assert.ok(out.includes("<w:b/>"), "首个 run 的 rPr 应保留");
    assert.equal(concatParagraphText(out, 1), "推荐理由：");
    const p2 = concatParagraphText(out, 2);
    assert.ok(p2.includes("优势：A&amp;B &lt;C&gt;"), "XML 需转义");
    assert.ok(p2.includes("（保留）"), "空位后的原文本应保留");
    assert.ok(out.includes("<w:br/>"), "多行值应生成 <w:br/>");
    assert.ok(out.includes('xml:space="preserve"'), "w:t 应补 xml:space=preserve");
  });

  test("4) 未提供值或空串的空位保持原样", () => {
    const out = replaceLabelSlotsInDocumentXml(SAMPLE_XML, { p0_0: "X", p2_0: "   " });
    assert.equal(concatParagraphText(out, 0), "推荐企业：X");
    assert.equal(concatParagraphText(out, 2), "优势：[ xxx ]（保留）");
  });

  test("4.5) 值末尾已含紧跟空位的固定后缀时去重", () => {
    const xml = `<w:document><w:body>
<w:p><w:r><w:t>[ xxx ]-至今   [ xxx ]大学   [ xxx ]专业</w:t></w:r></w:p>
</w:body></w:document>`;
    const out = replaceLabelSlotsInDocumentXml(xml, {
      p0_0: "2023-至今",
      p0_1: "清华大学",
      p0_2: "软件工程",
    });
    assert.equal(concatParagraphText(out, 0), "2023-至今   清华大学   软件工程专业");
  });
});

describe("真实 FCG 标签模板", () => {
  const info = inspectLabelTemplateFromDocxBase64(fixtureBase64());

  test("5) 识别 62 个空位与 5 个章节标题", () => {
    assert.equal(info.slots.length, 62);
    assert.deepEqual(info.headings, ["推荐理由：", "薪酬情况：", "工作经历：", "项目经历：", "教育经历"]);
    assert.equal(info.slots[0].id, "p0_0");
    assert.equal(info.slots[0].label, "推荐企业");
    assert.equal(info.slots[1].label, "推荐职位");
    assert.equal(info.slots.find((x) => x.paragraphIndex === 3).label, "候选人");
    assert.equal(info.slots.find((x) => x.paragraphIndex === 5).label, "姓名");
    assert.equal(info.slots.find((x) => x.paragraphIndex === 7).label, "籍贯");
    const p8 = info.slots.filter((s) => s.paragraphIndex === 8);
    assert.equal(p8.length, 2);
    assert.equal(p8[0].label, "年龄");
    assert.equal(p8[1].hint, "xxx 年份");
    assert.equal(
      buildDeterministicLabelValues({ clientName: "X" }, { basicInfo: { age: 29 } }, p8)["p8_1"],
      "—",
      "出生年份无数据源, 应填 —, 不能按年龄推算",
    );
  });

  test("6) 全部空位填充后 docx 可读, 无残留 [ ... ], XML 合法", async () => {
    const values = {};
    for (const s of info.slots) values[s.id] = `值_${s.id}`;
    values["p19_0"] = "第一行\n第二行";
    const out = buildDocxFromLabelTemplate(fixtureBase64(), values);
    const text = (await mammoth.extractRawText({ buffer: out })).value;
    assert.ok(!/\[[^\[\]]*\]/.test(text), "填充后不应再有 [ ... ] 空位");
    assert.ok(text.includes("推荐企业：值_p0_0"));
    assert.ok(text.includes("姓      名： 值_p5_0"));
    assert.ok(text.includes("第一行"));
    assert.ok(text.includes("第二行"));

    const docXml = readDocXmlFromDocx(out);
    assert.ok(docXml.includes("值_p19_0") || (docXml.includes("第一行") && docXml.includes("第二行")));
    const dir = mkdtempSync(path.join(tmpdir(), "label-tpl-"));
    try {
      const file = path.join(dir, "document.xml");
      writeFileSync(file, docXml);
      const hasXmllint = spawnSync("xmllint", ["--version"], { encoding: "utf8" }).status === 0;
      if (hasXmllint) {
        const r = spawnSync("xmllint", ["--noout", file], { encoding: "utf8" });
        assert.equal(r.status, 0, `document.xml 应合法: ${r.stderr}`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("标签填充: 确定性映射与 LLM prompt", () => {
  const report = {
    clientName: "字节跳动",
    jobTitle: "高级后端工程师",
    recommendation: "strong_recommend",
    overallScore: 91,
    createdAt: "2026-12-16T08:00:00.000Z",
    candidate: { name: "张三" },
  };
  const sections = {
    basicInfo: {
      name: "张三",
      gender: "男",
      age: 29,
      education: "硕士",
      workYears: 5,
      major: "软件工程",
      school: "清华大学",
      location: "北京",
    },
    salary: { current: "税前 30K/月 * 15月", expected: "税前 40K/月" },
    selfEvaluation: "自我评价内容",
    education: [{ period: "2018-2020", school: "清华大学", major: "软件工程", degree: "硕士" }],
    workExperience: [
      { period: "2023-至今", company: "蚂蚁集团", position: "技术专家", responsibilities: ["职责一"], achievements: ["业绩一"], reason: "看新机会" },
      { period: "2020-2023", company: "字节跳动", position: "高级后端工程师", responsibilities: ["职责A"], achievements: ["业绩B"], reason: "寻求发展" },
    ],
    projects: [{ name: "抖音电商后端架构重构", period: "2021-2022", role: "后端主程", description: "描述" }],
    aiRecommendation: { strengths: ["优势一"], concerns: ["顾虑一"], keyPoints: ["关键点一"] },
  };

  test("7) 确定性映射: 关键事实字段与报告一致, 不误填未知字段", () => {
    const slots = inspectLabelTemplateFromDocxBase64(fixtureBase64()).slots;
    const det = buildDeterministicLabelValues(report, sections, slots);
    const byPara = (idx) => slots.find((s) => s.paragraphIndex === idx);
    assert.equal(det[byPara(0).id], "字节跳动");
    assert.equal(det[byPara(1).id], "高级后端工程师");
    assert.equal(det[byPara(3).id], "张三");
    assert.equal(det[byPara(5).id], "张三");
    assert.equal(det[byPara(8).id], "29");
    assert.equal(det["p8_1"], "—", "出生年份无数据源填 —");
    assert.equal(det[byPara(9).id], "硕士");
    assert.equal(det[byPara(10).id], "软件工程");
    assert.equal(det[byPara(13).id], "5");
    assert.equal(det[byPara(14).id], "北京");
    assert.ok(det[byPara(26).id].includes("30K"));
    assert.equal(det[byPara(27).id], "税前 40K/月");
    assert.equal(det[byPara(7).id], "—", "籍贯无数据源填 —");
    assert.equal(det[byPara(11).id], "—", "婚育无数据源填 —");
    // 工作经历分块: 第 2 段经历与职责编号
    assert.equal(det["p30_0"], "2023-至今");
    assert.equal(det["p30_1"], "蚂蚁集团");
    assert.equal(det["p30_2"], "技术专家");
    assert.equal(det["p37_0"], "1、职责一");
    assert.equal(det["p39_0"], "看新机会");
    assert.equal(det["p50_0"], "寻求发展");
    // 项目经历分块
    assert.equal(det["p53_0"], "抖音电商后端架构重构");
    assert.equal(det["p54_0"], "后端主程");
    assert.equal(det["p56_0"], "描述");
    // 教育经历按行映射为 学校/专业
    assert.equal(det["p71_0"], "清华大学");
    assert.equal(det["p71_1"], "软件工程");
    // 只留 7 个需撰写的空位给 LLM: 推荐理由 5 项 + 公司介绍 2 处
    const remainingIds = slots.filter((s) => !det[s.id]).map((s) => s.id);
    assert.deepEqual(remainingIds, ["p19_0", "p20_0", "p21_0", "p22_0", "p23_0", "p31_0", "p42_0"]);
  });

  test("7.5) LLM 兜底: 优势/经验用报告要点, 其余填 —", () => {
    const slots = inspectLabelTemplateFromDocxBase64(fixtureBase64()).slots;
    const fb = buildProseFallbackValues(report, sections, slots);
    assert.equal(fb["p21_0"], "1、优势一");
    assert.equal(fb["p19_0"], "1、关键点一");
    assert.equal(fb["p31_0"], "—");
    assert.equal(fb["p20_0"], "—");
  });

  test("8) LLM prompt 含每个 slotId 与报告数据", () => {
    const slots = inspectLabelTemplateFromDocxBase64(fixtureBase64()).slots;
    const prompt = buildFillUserPrompt(report, sections, slots);
    assert.ok(prompt.includes("字节跳动"));
    assert.ok(prompt.includes("高级后端工程师"));
    for (const s of slots) {
      assert.ok(prompt.includes(`{{${s.id}}}`), `prompt 应包含空位 ${s.id}`);
    }
  });
});

describe("接入静态断言", () => {
  test("9) 导出路由支持标签模板填充", () => {
    const src = S("src/app/api/fcg-recommend/[id]/export/route.ts");
    assert.ok(src.includes('from "@/lib/label-template-fill"'));
    assert.ok(src.includes("fillLabelTemplate("));
    assert.ok(src.includes("listLabelSlotsFromDocxBase64("));
    assert.ok(src.includes("buildDocxFromLabelTemplate("));
    assert.ok(src.includes("export const maxDuration = 180"));
  });

  test("10) 上传路由识别标签空位并跳过 LLM 解析", () => {
    const src = S("src/app/api/report-templates/route.ts");
    assert.ok(src.includes("inspectLabelTemplateFromDocxBase64(docxBase64)"));
    assert.ok(src.includes("isLabelTemplate"));
    assert.ok(src.includes('kind: "label_slot"'));
    assert.ok(src.includes("!isLabelTemplate && body.parse !== false"));
  });

  test("11) 设置页与导出条展示标签模板", () => {
    const page = S("src/app/settings/report-templates/page.tsx");
    assert.ok(page.includes('f.kind === "label_slot"'));
    assert.ok(page.includes("标签空位模板：检测到"));
    assert.ok(page.includes("也支持中文标签空位模板"));
    const bar = S("src/components/ReportExportBar.tsx");
    assert.ok(bar.includes("自动填充模板占位符/标签空位"));
  });
});
