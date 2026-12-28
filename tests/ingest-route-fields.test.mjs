// 入库路由 · 路由级字段完整性验证 (2026-11-29 第九轮)
//
// 前两轮的教训: 字段丢失发生在**接口里的最后一步**, 单元测试测不到。
// 第八轮修 `/api/extension/ingest` 时只能起 dev server 做一次性手工验证, 环境一换就没人再跑。
//
// 这里换个办法: 直接用 jiti 加载 route.ts 拿到 POST, 喂一个只实现 json() 的假 request,
// 真的走一遍创建逻辑, 再从数据库读回来核对。不需要 dev server, 可以进 CI。
// (Next 只对 route.ts 的导出做静态校验, 测试里加载模块不受影响。)
//
// 运行: node --test tests/ingest-route-fields.test.mjs

import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const jiti = getJiti();
const route = await jiti.import(path.join(PROJECT_ROOT, "src/app/api/extension/ingest/route.ts"));
const prisma = jiti(path.join(PROJECT_ROOT, "src/lib/prisma.ts")).prisma;

/** 只实现 json() —— route 里也只用到这一个方法 */
function fakeReq(body) {
  return { json: async () => body };
}

const createdIds = [];

async function cleanup() {
  // 子表先删 (外键), 再删候选人
  for (const id of createdIds) {
    await prisma.workExperience.deleteMany({ where: { candidateId: id } });
    await prisma.projectExperience.deleteMany({ where: { candidateId: id } });
    await prisma.education.deleteMany({ where: { candidateId: id } });
    await prisma.communication.deleteMany({ where: { candidateId: id } });
    await prisma.candidate.deleteMany({ where: { id } });
  }
  createdIds.length = 0;
}

after(async () => {
  await cleanup();
  await prisma.$disconnect();
});

const STAMP = Date.now();

describe("1. 完整解析产物入库: 一个字段都不许丢", () => {
  // 字段名与 /api/resume/parse 的输出 / ImportResumeCard 的透传体一致
  const FULL = {
    name: `__第九轮验证A_${STAMP}__`,
    email: `r9a-${STAMP}@example.invalid`,
    phone: `1390000${String(STAMP).slice(-4)}`,
    gender: "男",
    age: 34,
    location: "深圳",
    currentCompany: "某 PCB 厂",
    currentPosition: "C++ 几何内核工程师",
    currentLevel: "P7",
    expectedSalary: 55,
    years: 9,
    skills: ["C++", "OpenCASCADE", "Qt"],
    techStack: "C++,OpenCASCADE,Qt",
    languages: ["英语"],
    certifications: ["PMP"],
    workExperiences: [{ company: "某厂", title: "几何内核工程师", startDate: "2019-03" }],
    projectExperiences: [
      { name: "三维内核重构", role: "负责人", tech_stack: ["C++"], team_size: 10 },
    ],
    education: [{ school: "某大学", degree: "本科", major: "机械工程" }],
    careerTimeline: [{ date: "2019-03", event: "入职某厂", type: "join" }],
    careerGaps: [],
    managementExp: { total_years: 3, max_team_size: 12, currently_managing: true },
    industryExp: { 工业软件: 8 },
    companyTierHistory: ["上市公司"],
    businessFocus: ["toB"],
    softSkillsSignals: ["跨部门推动"],
    potentialSignals: ["两年升两级"],
    redFlagSignals: [],
    rawResumeText: "张三 简历原文 ……",
    rawUrl: "https://example.invalid/resume/1",
  };

  test("POST 返回 created", async () => {
    const res = await route.POST(fakeReq({ candidate: FULL, mode: "create" }));
    const data = await res.json();
    assert.equal(data.ok, true, JSON.stringify(data));
    assert.equal(data.action, "created");
    assert.ok(data.id);
    createdIds.push(data.id);
  });

  test("主表 12 个富字段全部落库", async () => {
    assert.equal(createdIds.length, 1, "上一条用例没建成候选人");
    const c = await prisma.candidate.findUnique({ where: { id: createdIds[0] } });
    const expectNonEmpty = [
      "techStack", "projectExperiences", "managementExp",
      "careerTimeline", "careerGaps", "education", "workExperiences",
      "industryExp", "companyTierHistory", "businessFocus",
      "softSkillsSignals", "potentialSignals",
    ];
    const empty = expectNonEmpty.filter((f) => c[f] === null || c[f] === undefined || c[f] === "");
    assert.deepEqual(empty, [], `这些字段被丢掉了: ${empty.join(", ")}`);
  });

  test("基础信息与数值列没被吞 (years → totalWorkYears)", async () => {
    const c = await prisma.candidate.findUnique({ where: { id: createdIds[0] } });
    assert.equal(c.gender, "男");
    assert.equal(c.age, 34);
    assert.equal(c.location, "深圳");
    assert.equal(c.currentPosition, "C++ 几何内核工程师");
    assert.equal(c.totalWorkYears, 9, "years 别名没映射到 totalWorkYears");
    assert.equal(c.expectedSalary, 55);
    assert.equal(c.status, "active");
  });

  test("技能写成逗号串, 读侧能解回 3 项", async () => {
    const c = await prisma.candidate.findUnique({ where: { id: createdIds[0] } });
    assert.equal(c.skills, "C++,OpenCASCADE,Qt");
    const { parseStringList } = jiti(path.join(PROJECT_ROOT, "src/lib/ingest-fields.ts"));
    assert.deepEqual(parseStringList(c.skills), ["C++", "OpenCASCADE", "Qt"]);
  });

  test("三张子表同步建立 (画像读的是子表, 不是 JSON 列)", async () => {
    const id = createdIds[0];
    const works = await prisma.workExperience.count({ where: { candidateId: id } });
    const projects = await prisma.projectExperience.count({ where: { candidateId: id } });
    const edus = await prisma.education.count({ where: { candidateId: id } });
    assert.equal(works, 1);
    assert.equal(projects, 1);
    assert.equal(edus, 1);
  });

  test("项目经历落到子表时保留了团队规模 (团队管理子指标要用)", async () => {
    const p = await prisma.projectExperience.findFirst({ where: { candidateId: createdIds[0] } });
    assert.equal(p.name, "三维内核重构");
    assert.equal(p.teamSize, 10);
  });
});

describe("2. 最简入参入库: 必填列不许炸", () => {
  test("只给 name + phone 也能建成 (必填 String 列自动空串)", async () => {
    const res = await route.POST(
      fakeReq({
        candidate: {
          name: `__第九轮验证B_${STAMP}__`,
          phone: `1380000${String(STAMP).slice(-4)}`,
        },
        mode: "create",
      })
    );
    const data = await res.json();
    assert.equal(data.ok, true, JSON.stringify(data));
    createdIds.push(data.id);
  });

  test("没给的富字段是 null 而不是空串 (可空列口径)", async () => {
    const c = await prisma.candidate.findUnique({ where: { id: createdIds[1] } });
    for (const f of ["techStack", "projectExperiences", "managementExp", "careerTimeline"]) {
      assert.equal(c[f], null, `${f} 应为 null`);
    }
    // 必填列必须是空串, 否则 prisma 早就报错了; 这里再确认一次没写成 "undefined"
    for (const f of ["skills", "languages", "industryExp", "redFlagSignals"]) {
      assert.equal(c[f], "", `${f} 应为空串`);
    }
  });
});
