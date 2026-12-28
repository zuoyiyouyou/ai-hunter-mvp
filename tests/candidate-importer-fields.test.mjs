// 自动入库 (candidate-importer) · 字段完整性验证 (2026-11-29 第九轮)
//
// 这一条链路服务三条入口: 邮件附件 (email-importer)、飞书 IM (feishu webhook)、
// 平台采集 (sourcing-agent)。它是**第二个**手写字段清单的地方 ——
// 第八轮修好了拖拽导入那条, 这条仍在丢 projectExperiences / managementExp /
// careerTimeline / careerGaps / education。
//
// 直接调 importCandidate (不经过 HTTP), 从库里读回来核对。
//
// 运行: node --test tests/candidate-importer-fields.test.mjs

import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const jiti = getJiti();
const { importCandidate } = jiti(path.join(PROJECT_ROOT, "src/lib/candidate-importer.ts"));
const prisma = jiti(path.join(PROJECT_ROOT, "src/lib/prisma.ts")).prisma;

const createdIds = [];
const STAMP = Date.now();

after(async () => {
  for (const id of createdIds) {
    await prisma.workExperience.deleteMany({ where: { candidateId: id } });
    await prisma.projectExperience.deleteMany({ where: { candidateId: id } });
    await prisma.education.deleteMany({ where: { candidateId: id } });
    await prisma.communication.deleteMany({ where: { candidateId: id } });
    await prisma.candidate.deleteMany({ where: { id } });
  }
  await prisma.$disconnect();
});

/** 解析器 (parseResume) 真实产出的形状: 结构化字段都是 JSON 字符串 */
const PARSED = {
  name: `__第九轮自动入库_${STAMP}__`,
  email: `r9-import-${STAMP}@example.invalid`,
  phone: `1370000${String(STAMP).slice(-4)}`,
  gender: "男",
  age: 35,
  location: "深圳",
  currentCompany: "某 HDI 厂",
  currentPosition: "生产管理经理",
  currentLevel: "M2",
  expectedSalary: 45,
  totalWorkYears: 11,
  skills: "C++,MES,精益生产",
  techStack: "C++,MES",
  workExperiences: JSON.stringify([{ company: "某 HDI 厂", title: "生产经理" }]),
  projectExperiences: JSON.stringify([
    { name: "产线良率提升", role: "负责人", tech_stack: ["MES"], team_size: 30 },
  ]),
  education: JSON.stringify([{ school: "某大学", degree: "本科" }]),
  careerTimeline: JSON.stringify([{ date: "2015-07", event: "入职", type: "join" }]),
  careerGaps: "[]",
  languages: "英语",
  certifications: "PMP",
  managementExp: JSON.stringify({ total_years: 6, max_team_size: 30, currently_managing: true }),
  industryExp: JSON.stringify({ PCB: 11 }),
  companyTierHistory: JSON.stringify(["上市公司"]),
  businessFocus: JSON.stringify(["toB"]),
  softSkillsSignals: JSON.stringify(["跨部门推动"]),
  potentialSignals: JSON.stringify(["两年升两级"]),
  redFlagSignals: "[]",
  rawResumeText: "某某 简历原文 …… 这是真原文, 不是 JSON 序列化",
  sourceUrl: "email://msg-1",
};

describe("1. 第九轮补的五个字段必须进库", () => {
  test("importCandidate 建成候选人", async () => {
    const r = await importCandidate({
      parsed: PARSED,
      source: "email",
      workspaceId: "ws-demo-001",
      ownerId: "u-9",
      sourceRef: `test-${STAMP}`,
    });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(r.candidateId, "没建出 candidateId");
    createdIds.push(r.candidateId);
  });

  test("projectExperiences / education / managementExp / careerTimeline / careerGaps 都有值", async () => {
    const c = await prisma.candidate.findUnique({ where: { id: createdIds[0] } });
    const must = ["projectExperiences", "education", "managementExp", "careerTimeline", "careerGaps"];
    const lost = must.filter((f) => !c[f]);
    assert.deepEqual(lost, [], `这些字段被丢掉了: ${lost.join(", ")}`);
  });

  test("内容也没被写成空壳 (careerGaps 允许是 [] )", async () => {
    const c = await prisma.candidate.findUnique({ where: { id: createdIds[0] } });
    assert.equal(JSON.parse(c.projectExperiences)[0].name, "产线良率提升");
    assert.equal(JSON.parse(c.managementExp).max_team_size, 30);
    assert.equal(JSON.parse(c.education)[0].school, "某大学");
    assert.equal(JSON.parse(c.careerTimeline)[0].event, "入职");
  });

  test("其余富字段同样完好", async () => {
    const c = await prisma.candidate.findUnique({ where: { id: createdIds[0] } });
    for (const f of ["techStack", "industryExp", "companyTierHistory", "businessFocus", "softSkillsSignals", "potentialSignals", "redFlagSignals"]) {
      assert.ok(c[f], `${f} 为空`);
    }
  });

  test("三张子表也建了 (画像从子表读数)", async () => {
    const id = createdIds[0];
    assert.equal(await prisma.workExperience.count({ where: { candidateId: id } }), 1);
    assert.equal(await prisma.projectExperience.count({ where: { candidateId: id } }), 1);
    assert.equal(await prisma.education.count({ where: { candidateId: id } }), 1);
    const p = await prisma.projectExperience.findFirst({ where: { candidateId: id } });
    assert.equal(p.teamSize, 30, "team_size 没映射进子表");
  });
});

describe("2. 飞书那条路不传 rawText, 原文也不能丢", () => {
  test("rawText 缺失时退回 parsed.rawResumeText", async () => {
    // feishu webhook 调 importCandidate 时**没有** rawText 参数,
    // 而人才画像的"可溯源项目"要拿原文核对项目名 —— 原文为空这项校验恒失败。
    const parsed = {
      ...PARSED,
      name: `__第九轮飞书_${STAMP}__`,
      email: `r9-feishu-${STAMP}@example.invalid`,
      phone: `1360000${String(STAMP).slice(-4)}`,
    };
    const r = await importCandidate({
      parsed,
      source: "feishu-im",
      workspaceId: "ws-demo-001",
      ownerId: "u-9",
      sourceRef: `msg-${STAMP}`,
      // 故意不传 rawText
    });
    assert.equal(r.ok, true, JSON.stringify(r));
    createdIds.push(r.candidateId);

    const c = await prisma.candidate.findUnique({ where: { id: r.candidateId } });
    assert.equal(c.rawResumeText, PARSED.rawResumeText, "发回去了 JSON 序列化而不是原文");
    assert.match(c.sourceUrl, /^feishu-im:\/\//);
  });
});

describe("3. 查重仍然生效 (改字段不能把去重改坏)", () => {
  test("同 email 再导一次 → 返 duplicateId, 不新建", async () => {
    const before = await prisma.candidate.count({ where: { email: PARSED.email } });
    const r = await importCandidate({
      parsed: PARSED,
      source: "email",
      workspaceId: "ws-demo-001",
      ownerId: "u-9",
      sourceRef: `dup-${STAMP}`,
    });
    const afterCount = await prisma.candidate.count({ where: { email: PARSED.email } });
    assert.equal(r.duplicateId, createdIds[0]);
    assert.equal(r.candidateId, undefined);
    assert.equal(afterCount, before, "重复导入却新建了候选人");
  });
});
