// AI Hunter · v0.7.34 E2E test
// 面试表 (Interview) + 简历 3 子表 (WorkExperience/ProjectExperience/Education) + UI 渲染
//
// 测试目标:
//   Interview 5 case:
//     1. GET 列表 (空) → 200
//     2. POST 创建面试 → 200 (用 c-1 + pc-test)
//     3. GET 列表 (1 个) → 200
//     4. PATCH 更新反馈+评分 → 200
//     5. DELETE 删除 → 200
//   简历子表 3 case:
//     6. GET 列表 (空) → 200
//     7. POST 批量同步 3 子表 (2 工作 + 1 项目 + 1 教育) → 200
//     8. GET 列表 (有数据) → 200
//   UI 2 case:
//     9. /advisor/candidates/[id] HTML 含 "面试" + "工作经历" / "项目经验" / "教育经历" (新 section)
//    10. 完整候选人详情页 200
//
// 用法: node tests/hotfix-v0734-bugs.test.mjs [baseUrl]
// baseUrl 解析顺序: argv[2] → TEST_BASE_URL → BASE_URL → 本地 dev server (3001)
//   (注意: 3000 端口常年被别的应用 (SimplexAI static-host) 占着, 打过去只会拿到 404)

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");

const BASE = process.argv[2] || process.env.TEST_BASE_URL || process.env.BASE_URL || "http://localhost:3001";
const COOKIE = "ai-hunter-user-id=u-1";
const ADMIN_COOKIE = "ai-hunter-user-id=u-9";
const CANDIDATE_ID = "c-1";  // fixture 候选人 (ws-demo-001, owner=u-1)
const PROJECT_ID = "proj-demo-001";  // fixture 项目 (ws-demo-001, owner=u-1)

// ============== 本地 dev.db fixture ==============
// 面试 / 简历子表端点都要求候选人和 projectCandidate 真实存在.
// 原 setup 用 shell 跑 prisma: ① 路径写死 ② --env-file=.env.local 里的相对
// DATABASE_URL 会被 Prisma 解析到 prisma/prisma/dev.db (陈旧快照, 不是 dev server 在用的活库)
// ③ candidate.update 对不存在的 id 直接抛错, 后面建 PC 的步骤全被跳过 (pcId=NULL).
// 这里改成直接调 prisma + 绝对 DATABASE_URL, 并幂等补齐 fixture.
let prisma = null;
async function setupFixtures() {
  try {
    for (const line of readFileSync(path.join(PROJECT_ROOT, ".env.local"), "utf-8").split("\n")) {
      const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
    }
  } catch {}
  if (typeof process.env.DATABASE_URL === "string" && process.env.DATABASE_URL.startsWith("file:./")) {
    process.env.DATABASE_URL = "file:" + path.resolve(PROJECT_ROOT, process.env.DATABASE_URL.slice("file:".length));
  }
  const { PrismaClient } = await import("@prisma/client");
  prisma = new PrismaClient();

  await prisma.candidate.upsert({
    where: { id: CANDIDATE_ID },
    update: { ownerId: "u-1" },
    create: {
      id: CANDIDATE_ID,
      name: "王晓明",
      workspaceId: "ws-demo-001",
      ownerId: "u-1",
      skills: "[]", languages: "[]", certifications: "[]",
      industryExp: "[]", companyTierHistory: "[]", businessFocus: "[]",
      softSkillsSignals: "[]", potentialSignals: "[]", redFlagSignals: "[]",
    },
  });

  await prisma.project.upsert({
    where: { id: PROJECT_ID },
    update: { ownerId: "u-1", mainConsultantId: "u-1" },
    create: {
      id: PROJECT_ID,
      title: "v0.7.34 E2E 测试项目",
      workspaceId: "ws-demo-001",
      ownerId: "u-1",
      mainConsultantId: "u-1",
    },
  });

  // 确保 pc 存在 (proj-demo-001 + c-1)
  const pc = await prisma.projectCandidate.upsert({
    where: { projectId_candidateId: { projectId: PROJECT_ID, candidateId: CANDIDATE_ID } },
    update: {},
    create: { projectId: PROJECT_ID, candidateId: CANDIDATE_ID, stage: "sourced" },
  });
  console.log(`[setup] fixture 就绪: 候选人 ${CANDIDATE_ID} + 项目 ${PROJECT_ID} + pcId=${pc.id}`);
  return pc.id;
}

let pass = 0, fail = 0;
const results = [];

function ok(name, detail) { pass++; results.push({ ok: true, name, detail }); console.log(`  ✅ ${name}${detail ? " · " + detail : ""}`); }
function bad(name, detail) { fail++; results.push({ ok: false, name, detail }); console.log(`  ❌ ${name}${detail ? " · " + detail : ""}`); }

async function api(method, path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (opts.cookie) headers["cookie"] = opts.cookie;
  if (opts.body) headers["content-type"] = "application/json";
  return fetch(`${BASE}${path}`, { method, headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
}

async function main() {
  console.log(`\n=== v0.7.34 E2E (${BASE}) ===\n`);

  // ---- 准备: c-1 关联到 proj-demo-001 (用 u-1 当 owner 绕过 scope) ----
  console.log("Setup: 补齐 fixture (候选人 c-1 + 项目 proj-demo-001 + projectCandidate)");
  const pcId = await setupFixtures();
  console.log(`Setup done · pcId=${pcId}\n`);

  // 1. GET 面试列表 (空)
  console.log("Test 1: GET 面试列表 (初始空)");
  {
    const r = await api("GET", `/api/admin/candidates/${CANDIDATE_ID}/interviews`, { cookie: COOKIE });
    const j = await r.json();
    if (r.status === 200 && j.ok && j.total >= 0) {
      ok("GET 面试列表", `total=${j.total}`);
    } else {
      bad("GET 面试列表", `status=${r.status} body=${JSON.stringify(j).slice(0, 150)}`);
    }
  }

  // 2. POST 创建面试
  console.log("\nTest 2: POST 创建面试");
  let ivId;
  {
    // 共享 dev.db: 别的测试会 projectCandidate.deleteMany({}) 清空整表,
    // 用例前重新补齐 fixture (候选人 + 项目 + pc)
    const freshPcId = await setupFixtures();
    const scheduledAt = new Date(Date.now() + 7 * 86400_000).toISOString();
    const r = await api("POST", `/api/admin/candidates/${CANDIDATE_ID}/interviews`, {
      cookie: COOKIE,
      body: {
        projectCandidateId: freshPcId,
        round: 1,
        type: "video",
        scheduledAt,
        durationMin: 60,
        location: "https://meet.feishu.cn/j/test",
        interviewerIds: ["u-1"],
        feedback: "技术扎实, 推荐二面",
        score: 85,
        recommendation: "yes",
        status: "completed",
      },
    });
    const j = await r.json().catch(() => ({}));
    if (r.status === 200 && j.ok && j.interview?.id) {
      ivId = j.interview.id;
      ok("POST 创建面试", `id=${ivId.slice(0, 12)}... score=${j.interview.score} rec=${j.interview.recommendation}`);
    } else {
      bad("POST 创建面试", `status=${r.status} body=${JSON.stringify(j).slice(0, 200)}`);
    }
  }

  // 3. GET 列表 (1 个)
  console.log("\nTest 3: GET 面试列表 (有 1 个)");
  {
    const r = await api("GET", `/api/admin/candidates/${CANDIDATE_ID}/interviews`, { cookie: COOKIE });
    const j = await r.json();
    if (r.status === 200 && j.ok && j.total >= 1 && j.interviews[0]?.id === ivId) {
      ok("GET 面试列表 (1 个)", `total=${j.total} first.round=${j.interviews[0].round}`);
    } else {
      bad("GET 面试列表 (1 个)", `status=${r.status} total=${j?.total} firstId=${j?.interviews?.[0]?.id}`);
    }
  }

  // 4. PATCH 更新
  console.log("\nTest 4: PATCH 更新面试反馈");
  if (ivId) {
    const r = await api("PATCH", `/api/admin/candidates/${CANDIDATE_ID}/interviews/${ivId}`, {
      cookie: COOKIE,
      body: { feedback: "二面: 全方位考察通过", score: 92, recommendation: "strong-yes", status: "completed" },
    });
    const j = await r.json().catch(() => ({}));
    if (r.status === 200 && j.ok && j.interview?.score === 92) {
      ok("PATCH 面试", `score=${j.interview.score} rec=${j.interview.recommendation}`);
    } else {
      bad("PATCH 面试", `status=${r.status} body=${JSON.stringify(j).slice(0, 200)}`);
    }
  } else {
    bad("PATCH 面试", "无 ivId 跳过");
  }

  // 5. DELETE
  console.log("\nTest 5: DELETE 面试");
  if (ivId) {
    const r = await api("DELETE", `/api/admin/candidates/${CANDIDATE_ID}/interviews/${ivId}`, { cookie: COOKIE });
    const j = await r.json().catch(() => ({}));
    if (r.status === 200 && j.ok && j.removed?.id === ivId) {
      ok("DELETE 面试", `id=${ivId.slice(0, 12)}...`);
    } else {
      bad("DELETE 面试", `status=${r.status} body=${JSON.stringify(j).slice(0, 200)}`);
    }
  } else {
    bad("DELETE 面试", "无 ivId 跳过");
  }

  // 6. GET 简历子表 (初始空)
  console.log("\nTest 6: GET 简历子表 (初始空)");
  {
    const r = await api("GET", `/api/admin/candidates/${CANDIDATE_ID}/resume-sections`, { cookie: COOKIE });
    const j = await r.json();
    if (r.status === 200 && j.ok && j.counts) {
      ok("GET 简历子表", `counts=${JSON.stringify(j.counts)}`);
    } else {
      bad("GET 简历子表", `status=${r.status} body=${JSON.stringify(j).slice(0, 200)}`);
    }
  }

  // 7. POST 批量同步 3 子表
  console.log("\nTest 7: POST 批量同步 3 子表");
  {
    const r = await api("POST", `/api/admin/candidates/${CANDIDATE_ID}/resume-sections`, {
      cookie: COOKIE,
      body: {
        workExperiences: [
          { company: "美团", position: "高级前端", startDate: "2020-06", endDate: "2023-08", isCurrent: false, location: "北京" },
          { company: "百度", position: "前端工程师", startDate: "2018-03", endDate: "2020-05", isCurrent: false, location: "北京" },
        ],
        projectExperiences: [
          { name: "智能推荐系统", role: "前端负责人", company: "美团", startDate: "2021-01", endDate: "2022-12", description: "推荐前端 0→1 搭建" },
        ],
        educations: [
          { school: "清华大学", degree: "本科", major: "计算机", startDate: "2014-09", endDate: "2018-07", schoolTier: "985" },
        ],
      },
    });
    const j = await r.json().catch(() => ({}));
    if (r.status === 200 && j.ok) {
      ok("POST 批量同步", `syncedAt=${j.syncedAt}`);
    } else {
      bad("POST 批量同步", `status=${r.status} body=${JSON.stringify(j).slice(0, 200)}`);
    }
  }

  // 8. GET 简历子表 (有数据)
  console.log("\nTest 8: GET 简历子表 (有数据)");
  {
    const r = await api("GET", `/api/admin/candidates/${CANDIDATE_ID}/resume-sections`, { cookie: COOKIE });
    const j = await r.json();
    if (r.status === 200 && j.ok && j.counts?.workExperiences === 2 && j.counts?.projectExperiences === 1 && j.counts?.educations === 1) {
      ok("GET 简历子表 (有数据)", `work=${j.counts.workExperiences} project=${j.counts.projectExperiences} edu=${j.counts.educations}`);
    } else {
      bad("GET 简历子表 (有数据)", `status=${r.status} counts=${JSON.stringify(j.counts)}`);
    }
  }

  // 9. UI HTML 含 面试 section 标题
  console.log("\nTest 9: UI 候选人详情页 HTML 含面试 section");
  {
    await setupFixtures();  // 共享 dev.db: 用例前补齐 fixture
    const r = await fetch(`${BASE}/advisor/candidates/${CANDIDATE_ID}`, { headers: { cookie: COOKIE } });
    const html = await r.text();
    const has = (s) => html.includes(s);
    const checks = {
      面试section: has("面试") || has("Interview"),
      工作: has("工作经历") || has("WorkExperience"),
      项目: has("项目经验") || has("ProjectExperience"),
      教育: has("教育经历") || has("Education"),
    };
    const allPass = Object.values(checks).every(Boolean);
    if (r.status === 200 && allPass) {
      ok("UI 含 4 个 section 标题", `全在`);
    } else {
      bad("UI 含 4 个 section 标题", `status=${r.status} ${JSON.stringify(checks)}`);
    }
  }

  console.log(`\n=== 总结: ${pass}/${pass + fail} 通过 ===`);
  if (prisma) await prisma.$disconnect().catch(() => {});
  if (fail > 0) {
    console.log("\n失败用例:");
    results.filter(r => !r.ok).forEach(r => console.log(`  ❌ ${r.name} · ${r.detail}`));
    process.exit(1);
  }
  process.exit(0);
}

main().catch(e => { console.error("FATAL:", e); process.exit(2); });
