// AI Hunter · 推荐报告 docx 导出回归测试 (2026-12-15)
//
// 静态断言:
//   1) export route 允许 docx + templateId 读取 reportTemplate + docx MIME + filename* + 补充维度 + 404 template_not_found
//   2) docx-export 纯库只依赖 node 内置模块
// 运行时断言:
//   3) buildReportDocx 生成合法 zip(docx), document.xml 含候选人姓名 / 标准 7 段 / 补充维度
//   4) buildPlaceholderValues 产出完整 21 个占位符键与口径
//   5) replacePlaceholdersInDocumentXml: 跨 <w:t> 匹配、保留其余文本与格式、多行值生成 <w:br/>、无占位符段落不动、XML 转义
//   6) listPlaceholdersFromDocxBase64: 无占位符返回 []，手工模板能找到 candidate_name 且过滤未知键
//   7) buildDocxFromTemplate: 替换模板占位符并保留其余 zip 条目
//
// 运行: node --test tests/recommend-export-docx.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import { PROJECT_ROOT, getJiti } from "./_jiti-helper.mjs";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");

const routeSrc = read("app/api/fcg-recommend/[id]/export/route.ts");
const libSrc = read("lib/docx-export.ts");

const jiti = getJiti();
const docxLib = jiti(path.join(PROJECT_ROOT, "src/lib/docx-export.ts"));
const {
  buildReportDocx,
  buildPlaceholderValues,
  buildDocxFromTemplate,
  listPlaceholdersFromDocxBase64,
  replacePlaceholdersInDocumentXml,
} = docxLib;

// ---------- 极简 zip 工具 (测试自用, 不依赖 lib 内部) ----------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function readZipEntries(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  assert.ok(eocd >= 0, "zip 应包含 EOCD");
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  let pos = cdOffset;
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(pos), 0x02014b50, "central directory 签名");
    const method = buf.readUInt16LE(pos + 10);
    const compressedSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.toString("utf8", pos + 46, pos + 46 + nameLen);
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compressedSize);
    const data = method === 0 ? Buffer.from(raw) : Buffer.from(inflateRawSync(raw));
    out.set(name, data);
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function makeStoreZip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const nameBuf = Buffer.from(f.name, "utf8");
    const data = Buffer.from(f.data, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    parts.push(local, nameBuf, data);

    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(0, 10);
    c.writeUInt32LE(crc32(data), 16);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(nameBuf.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0xffff & files.length, 8);
  eocd.writeUInt16LE(0xffff & files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, centralBuf, eocd]);
}

function makeMinimalDocx(documentXml, extraFiles = []) {
  const buf = makeStoreZip([
    {
      name: "[Content_Types].xml",
      data: '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    },
    {
      name: "_rels/.rels",
      data: '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    },
    {
      name: "word/document.xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${documentXml}</w:body></w:document>`,
    },
    ...extraFiles,
  ]);
  return buf.toString("base64");
}

// ---------- 样例数据 ----------

const report = {
  id: "rep_test_1",
  clientName: "某客户",
  jobTitle: "高级后端工程师",
  title: "某客户 · 张三 推荐报告",
  createdAt: new Date("2026-12-15T04:00:00.000Z"),
  model: "test-model",
  overallScore: 88,
  matchScore: 90,
  recommendation: "strong_recommend",
  confidence: 0.85,
  candidate: { name: "张三" },
  profileMatch: 86,
  interviewStage: "interview",
  offerProbability: 0.72,
  offerProbabilityReason: "画像匹配度较高，进入面试阶段",
};

const sections = {
  basicInfo: {
    name: "张三",
    gender: "男",
    age: 32,
    education: "本科",
    workYears: 9,
    major: "计算机科学",
    school: "某大学",
    location: "上海",
  },
  selfEvaluation: "9 年后端研发经验\n熟悉分布式系统",
  education: [{ period: "2010-2014", school: "某大学", major: "计算机科学", degree: "本科" }],
  salary: { current: "40K/月", expected: "60K/月" },
  workExperience: [
    {
      period: "2019-至今",
      company: "某科技",
      position: "高级工程师",
      reportTo: "CTO",
      subordinates: "5 人",
      responsibilities: ["负责平台架构", "带团队交付"],
      achievements: ["QPS 提升 3 倍"],
      reason: "个人发展",
    },
  ],
  projects: [{ name: "推荐系统重构", period: "2022", role: "负责人", description: "主导架构升级" }],
  aiRecommendation: {
    strengths: ["技术扎实", "沟通好"],
    concerns: ["薪资偏高"],
    keyPoints: ["近期可到岗"],
    overallScore: 88,
    matchScore: 90,
    recommendation: "strong_recommend",
    confidence: 0.85,
  },
};

describe("export route 静态契约", () => {
  test("允许 md | txt | docx, 非法 format 返回 400", () => {
    assert.ok(routeSrc.includes('["md", "txt", "docx"].includes(format)'), "应允许 docx");
    assert.ok(routeSrc.includes("invalid_format"), "非法 format 应返回 invalid_format");
  });

  test("md/txt 导出含品牌页眉与含品牌文末 footer", () => {
    const brandIdx = routeSrc.indexOf("**左宜右有**");
    const mdTitleIdx = routeSrc.indexOf("lines.push(`# ${report.title}`)");
    assert.ok(brandIdx >= 0, "md 应在正文开头输出 左宜右有 品牌行");
    assert.ok(brandIdx < mdTitleIdx, "品牌页眉应位于 md 标题之前");
    assert.ok(routeSrc.includes("AI Hunter · 智能猎头系统"), "应输出产品副标");
    assert.ok(
      routeSrc.includes("本报告由 左宜右有 · AI Hunter 自动生成 · 仅供内部推荐使用 · 转发客户前请二次审核"),
      "md 文末 footer 应含品牌",
    );
  });

  test("docx 分支读取 reportTemplate 并处理 template_not_found 404", () => {
    assert.ok(routeSrc.includes("reportTemplate.findUnique"), "应查询 reportTemplate");
    assert.ok(routeSrc.includes("templateId"), "应读取 templateId query");
    assert.ok(routeSrc.includes('error: "template_not_found"'), "应返回 template_not_found");
    assert.ok(routeSrc.includes("模板不存在"), "应带模板不存在提示");
    assert.ok(/status:\s*404/.test(routeSrc), "模板不存在应返回 404");
    assert.ok(routeSrc.includes("buildDocxFromTemplate"), "应调用 buildDocxFromTemplate");
    assert.ok(routeSrc.includes("listPlaceholdersFromDocxBase64"), "应调用 listPlaceholdersFromDocxBase64");
    assert.ok(routeSrc.includes("buildReportDocx"), "应支持回退 buildReportDocx");
    assert.ok(routeSrc.includes("buildPlaceholderValues"), "应调用 buildPlaceholderValues");
  });

  test("docx MIME / filename* / 鉴权保持", () => {
    assert.ok(
      routeSrc.includes("application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
      "docx MIME 应正确",
    );
    assert.ok(routeSrc.includes("filename*=UTF-8''"), "应使用 RFC 5987 filename*");
    assert.ok(routeSrc.includes('attachment; filename="${asciiFilename}"'), "应带 ASCII 兜底文件名");
    assert.ok(routeSrc.includes("report-${String(id)"), "ASCII 兜底文件名应为 report-<id>.<ext>");
    assert.ok(routeSrc.includes("requireUser(req)"), "鉴权应保持 requireUser");
    assert.ok(routeSrc.includes("authErrorResponse"), "鉴权错误应保持 authErrorResponse");
  });

  test("md/txt 补充维度输出四个字段", () => {
    for (const field of ["profileMatch", "interviewStage", "offerProbability", "offerProbabilityReason"]) {
      assert.ok(routeSrc.includes(field), `route 应处理 ${field}`);
    }
    assert.ok(routeSrc.includes("八、补充维度"), "应输出补充维度段");
  });

  test("docx-export 纯库只 import node 内置模块", () => {
    const imports = [...libSrc.matchAll(/^import\s+.*?from\s+["']([^"']+)["']/gm)].map((m) => m[1]);
    assert.ok(imports.length > 0, "应有 import");
    for (const mod of imports) {
      assert.ok(mod.startsWith("node:"), `docx-export 只能 import node: 内置模块, 发现 ${mod}`);
    }
  });
});

describe("buildReportDocx", () => {
  test("返回 PK 开头的合法 zip, 含标准 OOXML 部件", () => {
    const buf = buildReportDocx(report, sections);
    assert.ok(Buffer.isBuffer(buf), "应返回 Buffer");
    assert.equal(buf[0], 0x50);
    assert.equal(buf[1], 0x4b);
    const entries = readZipEntries(buf);
    for (const name of ["[Content_Types].xml", "_rels/.rels", "word/document.xml", "word/styles.xml", "word/_rels/document.xml.rels"]) {
      assert.ok(entries.has(name), `应包含 ${name}`);
    }
    assert.ok(entries.get("word/styles.xml").toString("utf8").includes("微软雅黑"), "styles 应设置中文默认字体");
  });

  test("document.xml 含标题 / 7 段 / 补充维度 / 尾注", () => {
    const docXml = readZipEntries(buildReportDocx(report, sections))
      .get("word/document.xml")
      .toString("utf8");
    for (const needle of [
      "某客户 · 张三 推荐报告",
      "一、基本信息",
      "二、自我评价",
      "三、教育背景",
      "四、薪资状况",
      "五、工作经历",
      "六、主要项目",
      "七、AI 推荐评估",
      "八、补充维度",
      "张三",
      "某科技",
      "推荐系统重构",
      "技术扎实",
      "本报告由 左宜右有 · AI Hunter 自动生成 · 转发客户前请二次审核",
      "左宜右有",
      "AI Hunter · 智能猎头系统",
    ]) {
      assert.ok(docXml.includes(needle), `document.xml 应含 ${needle}`);
    }
    const brandIdx = docXml.indexOf("左宜右有");
    const titleIdx = docXml.indexOf("某客户 · 张三 推荐报告");
    assert.ok(brandIdx >= 0 && titleIdx >= 0 && brandIdx < titleIdx, "品牌页眉应位于报告标题之前");
    assert.ok(!docXml.includes("{{"), "标准版式不应残留占位符");
  });

  test("无补充维度字段时不输出第八段", () => {
    const minimalReport = { ...report, profileMatch: null, interviewStage: null, offerProbability: null, offerProbabilityReason: null };
    const docXml = readZipEntries(buildReportDocx(minimalReport, sections))
      .get("word/document.xml")
      .toString("utf8");
    assert.ok(!docXml.includes("八、补充维度"), "无补充维度时不输出第八段");
  });
});

describe("buildPlaceholderValues", () => {
  test("产出全部 21 个已知键且口径正确", () => {
    const values = buildPlaceholderValues(report, sections);
    const expectedKeys = [
      "candidate_name", "client_name", "job_title", "report_title", "date",
      "overall_score", "match_score", "recommendation", "recommendation_label", "confidence",
      "strengths", "concerns", "key_points", "self_evaluation", "basic_info",
      "education", "salary_current", "salary_expected", "work_experience", "projects",
      "ai_recommendation",
    ];
    assert.deepEqual(Object.keys(values).sort(), [...expectedKeys].sort());
    for (const k of expectedKeys) {
      assert.equal(typeof values[k], "string", `${k} 应为字符串`);
    }
    assert.equal(values.candidate_name, "张三");
    assert.equal(values.client_name, "某客户");
    assert.equal(values.job_title, "高级后端工程师");
    assert.equal(values.report_title, "某客户 · 张三 推荐报告");
    assert.equal(values.date, "2026-12-15");
    assert.equal(values.overall_score, "88");
    assert.equal(values.match_score, "90");
    assert.equal(values.recommendation, "strong_recommend");
    assert.equal(values.recommendation_label, "强烈推荐");
    assert.equal(values.confidence, "85%");
    assert.equal(values.strengths, "• 技术扎实\n• 沟通好");
    assert.equal(values.concerns, "• 薪资偏高");
    assert.equal(values.key_points, "• 近期可到岗");
    assert.equal(values.salary_current, "40K/月");
    assert.equal(values.salary_expected, "60K/月");
    assert.ok(values.basic_info.includes("姓名：张三"), "basic_info 应含姓名");
    assert.ok(values.basic_info.includes("性别：男"), "basic_info 应含性别");
    assert.ok(values.education.includes("2010-2014") && values.education.includes("某大学"), "education 应含时间与学校");
    assert.ok(values.work_experience.includes("某科技") && values.work_experience.includes("离职原因：个人发展"), "work_experience 应含公司与离职原因");
    assert.ok(values.projects.includes("推荐系统重构") && values.projects.includes("角色：负责人"), "projects 应含项目名与角色");
    assert.ok(values.ai_recommendation.includes("强烈推荐") && values.ai_recommendation.includes("• 技术扎实"), "ai_recommendation 应含结论与优势");
  });

  test("空值字段回落 — / 空串", () => {
    const values = buildPlaceholderValues({}, { basicInfo: {} });
    assert.equal(values.candidate_name, "—");
    assert.equal(values.date, "");
    assert.equal(values.overall_score, "");
    assert.equal(values.confidence, "");
    assert.equal(values.basic_info.includes("姓名：—"), true);
    assert.equal(values.education, "—");
    assert.equal(values.work_experience, "—");
    assert.equal(values.projects, "—");
  });
});

describe("replacePlaceholdersInDocumentXml", () => {
  test("跨多个 <w:t> 的占位符替换并保留其余文本与格式", () => {
    const xml =
      '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>{{cand</w:t></w:r><w:r><w:t>idate_name}} 您好</w:t></w:r></w:p>';
    const out = replacePlaceholdersInDocumentXml(xml, { candidate_name: "张三" });
    assert.ok(out.includes("张三 您好"), "应拼出替换后文本");
    assert.ok(!out.includes("{{"), "不应残留占位符");
    assert.ok(!out.includes("idate_name}}"), "其余 <w:t> 应被清空");
    assert.ok(out.includes("<w:b/>"), "应保留原 run 格式");
    assert.ok(out.includes("<w:r>"), "应保持 run 结构");
  });

  test("多行值生成 <w:br/> 并拆成多个 run", () => {
    const xml = '<w:p><w:r><w:t>姓名：{{candidate_name}}</w:t></w:r></w:p>';
    const out = replacePlaceholdersInDocumentXml(xml, { candidate_name: "张三\n李四" });
    assert.ok(out.includes("<w:br/>"), "多行值应生成 <w:br/>");
    assert.ok(out.includes("姓名：张三"), "第一行应保留前缀文本");
    assert.ok(out.includes("李四"), "第二行应输出");
    const runCount = (out.match(/<w:r>/g) || []).length;
    assert.ok(runCount >= 2, `多行值应拆成多个 run, 实际 ${runCount}`);
  });

  test("无占位符段落原样不动", () => {
    const untouched = '<w:p><w:r><w:t>普通文本</w:t></w:r></w:p>';
    const xml = `<w:body>${untouched}<w:p><w:r><w:t>{{job_title}}</w:t></w:r></w:p></w:body>`;
    const out = replacePlaceholdersInDocumentXml(xml, { job_title: "架构师" });
    assert.ok(out.includes(untouched), "无占位符段落应原样保留");
    assert.ok(out.includes("架构师"), "占位符段落应替换");
  });

  test("替换值做 XML 转义", () => {
    const xml = '<w:p><w:r><w:t>{{candidate_name}}</w:t></w:r></w:p>';
    const out = replacePlaceholdersInDocumentXml(xml, { candidate_name: "A & B <C>" });
    assert.ok(out.includes("A &amp; B &lt;C&gt;"), "替换值应做 XML 转义");
  });

  test("未知占位符保留原样", () => {
    const xml = '<w:p><w:r><w:t>{{unknown_key}}</w:t></w:r></w:p>';
    const out = replacePlaceholdersInDocumentXml(xml, { candidate_name: "张三" });
    assert.equal(out, xml);
  });
});

describe("listPlaceholdersFromDocxBase64 / buildDocxFromTemplate", () => {
  test("标准 buildReportDocx 产物无占位符 → []", () => {
    const b64 = buildReportDocx(report, sections).toString("base64");
    assert.deepEqual(listPlaceholdersFromDocxBase64(b64), []);
  });

  test("手工构造模板: 识别跨 <w:t> 占位符, 过滤未知键, 去重排序", () => {
    const docBody =
      '<w:p><w:r><w:t>{{cand</w:t></w:r><w:r><w:t>idate_name}}</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>{{job_title}} {{candidate_name}} {{unknown_key}} {{client_name}}</w:t></w:r></w:p>';
    const b64 = makeMinimalDocx(docBody);
    assert.deepEqual(listPlaceholdersFromDocxBase64(b64), ["candidate_name", "client_name", "job_title"]);
  });

  test("buildDocxFromTemplate 替换占位符并保留其余 zip 条目", () => {
    const stylesContent = "<w:styles>原始样式内容</w:styles>";
    const docBody =
      '<w:p><w:r><w:t>{{cand</w:t></w:r><w:r><w:t>idate_name}}</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>{{job_title}} / {{date}}</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>固定段落不要改</w:t></w:r></w:p>';
    const b64 = makeMinimalDocx(docBody, [{ name: "word/styles.xml", data: stylesContent }]);

    const out = buildDocxFromTemplate(b64, {
      candidate_name: "张三",
      job_title: "高级后端工程师",
      date: "2026-12-15",
    });
    assert.ok(Buffer.isBuffer(out), "应返回 Buffer");
    assert.equal(out[0], 0x50);

    const entries = readZipEntries(out);
    const docXml = entries.get("word/document.xml").toString("utf8");
    assert.ok(docXml.includes("张三"), "应替换 candidate_name");
    assert.ok(docXml.includes("高级后端工程师 / 2026-12-15"), "应替换 job_title/date");
    assert.ok(docXml.includes("固定段落不要改"), "固定文本应保留");
    assert.ok(!docXml.includes("{{"), "不应残留占位符");
    assert.equal(entries.get("word/styles.xml").toString("utf8"), stylesContent, "其余条目应原样保留");
    assert.ok(entries.has("[Content_Types].xml") && entries.has("_rels/.rels"), "包结构条目应保留");
  });
});
