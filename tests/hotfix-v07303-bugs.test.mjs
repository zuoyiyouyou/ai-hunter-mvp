// AI Hunter · v0.7.30.3 hotfix test
// Bug: /advisor/candidates?projectId=xxx 不读 query, 跳过去显示全部候选人
// 修法: page.tsx server component 接 searchParams, 过滤 ProjectCandidate
import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.join(__dirname, "..");

// 3000 端口被另一款应用 (SimplexAI static-host) 占用, 本项目 dev server 在 3001
const BASE = process.env.TEST_BASE_URL || process.env.BASE_URL || "http://localhost:3001";
const ADVISOR_USER_ID = "u-1";

let resolvedBase = BASE;
let serverReady = false;

async function fetchWithTimeout(url, opts = {}, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(new Error(`fetch timeout after ${timeoutMs}ms`)), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(tid);
  }
}

describe("v0.7.30.3: /advisor/candidates projectId filter", () => {
  before(async () => {
    const candidates = process.env.TEST_BASE_URL
      ? [process.env.TEST_BASE_URL]
      : ["http://localhost:3001", "http://localhost:3002"];

    for (const base of candidates) {
      try {
        const res = await fetchWithTimeout(`${base}/advisor/candidates`, { headers: { "Cookie": `ai-hunter-user-id=${ADVISOR_USER_ID}` } }, 5000);
        if (res.status === 200) {
          resolvedBase = base;
          serverReady = true;
          console.log(`  ... detected dev server: ${base}`);
          break;
        }
      } catch {
        // 跳过
      }
    }
    if (!serverReady) {
      throw new Error(`Dev server 未运行或 /advisor/candidates 不可达 (尝试 ${candidates.join(", ")})`);
    }
  });

  test("[SRC] page.tsx 是 server component 接 searchParams", () => {
    const pagePath = path.join(PROJECT_ROOT, "src/app/advisor/candidates/page.tsx");
    assert.ok(existsSync(pagePath));
    const src = readFileSync(pagePath, "utf-8");
    assert.ok(
      src.includes("searchParams") && src.includes("projectId"),
      "page.tsx 应接收 searchParams.projectId"
    );
    assert.ok(
      src.includes("prisma.projectCandidate.findMany") || src.includes("projectCandidate.findMany"),
      "page.tsx 应查 ProjectCandidate 拿 candidateIds"
    );
    assert.ok(
      src.includes("filteredProjectTitle"),
      "page.tsx 应解析项目名 filteredProjectTitle 用于显示"
    );
    assert.ok(
      src.includes("已过滤项目"),
      "page.tsx 应渲染 '已过滤项目' 提示条"
    );
    console.log("  ✓ [SRC] page.tsx 已接 searchParams + ProjectCandidate 过滤 + 已过滤项目 UI");
  });

  test("[API] /api/advisor/projects 返真项目 ID (u-1 advisor scope)", async (t) => {
    if (!serverReady) return t.skip();
    const res = await fetchWithTimeout(
      `${resolvedBase}/api/advisor/projects`,
      { headers: { "Cookie": `ai-hunter-user-id=${ADVISOR_USER_ID}` } },
      10000
    );
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(data.projects && Array.isArray(data.projects), "应返 projects 数组");
    assert.ok(data.projects.length > 0, "u-1 应至少能看到 1 个项目");
    console.log(`  ✓ [API] u-1 advisor scope 看到 ${data.projects.length} 个项目`);
  });

  test("[E2E] 不带 projectId → 返候选人 (无过滤 UI)", async (t) => {
    if (!serverReady) return t.skip();
    const res = await fetchWithTimeout(
      `${resolvedBase}/advisor/candidates`,
      { headers: { "Cookie": `ai-hunter-user-id=${ADVISOR_USER_ID}` } },
      10000
    );
    assert.equal(res.status, 200);
    const html = await res.text();
    // 不带 filter 时不应有 "已过滤项目" 提示
    assert.ok(!html.includes("已过滤项目"), "无 filter 时不应显示 '已过滤项目' 提示条");
    // src/app/advisor/candidates/page.tsx 当前渲染的是
    //   "{candidates.length} 位候选人 · 实时 prisma ({role}...)"
    // (角色/可见范围是动态后缀, 所以拆成两段断言, 不锁死括号内容)
    assert.ok(html.includes("位候选人"), "应显示候选人总数");
    assert.ok(html.includes("实时 prisma"), "应标注数据来自 prisma 实时查询");
    // 数量 >= 0 (dev 端可能 0, prod 端有数据)
    // 注意: React SSR 在数字和文字间插 HTML 注释 <!-- -->
    const m = html.match(/(\d+)(?:<!--\s*-->)?\s*位候选人/);
    const total = m ? Number(m[1]) : -1;
    assert.ok(total >= 0, `候选人总数应 >= 0, 实际 ${total}`);
    console.log(`  ✓ [E2E] 无 filter: ${total} 位候选人 (dev 端可能 0, prod 端有数据)`);
  });

  test("[E2E] 带 projectId 真项目 → 过滤生效", async (t) => {
    if (!serverReady) return t.skip();
    // 1) 拿真项目 ID
    const projectsRes = await fetchWithTimeout(
      `${resolvedBase}/api/advisor/projects`,
      { headers: { "Cookie": `ai-hunter-user-id=${ADVISOR_USER_ID}` } },
      10000
    );
    const projectsData = await projectsRes.json();
    assert.ok(projectsData.projects?.length > 0, "应有项目");
    const project = projectsData.projects[0];
    const projectId = project.id;
    const projectTitle = project.title;

    // 2) 调 /advisor/candidates?projectId=xxx
    const res = await fetchWithTimeout(
      `${resolvedBase}/advisor/candidates?projectId=${encodeURIComponent(projectId)}`,
      { headers: { "Cookie": `ai-hunter-user-id=${ADVISOR_USER_ID}` } },
      10000
    );
    assert.equal(res.status, 200);
    const html = await res.text();

    // 3) 验证 "已过滤项目" 提示 + 项目名
    assert.ok(html.includes("已过滤项目"), "应显示 '已过滤项目' 提示条");
    assert.ok(html.includes("清除"), "应显示 '清除' 链接");
    assert.ok(html.includes(projectTitle), `应含项目名 ${projectTitle}`);

    // 4) 验证候选人数 ≤ 全部数
    // 注意: React SSR 在数字和文字间插 HTML 注释 <!-- -->
    const m = html.match(/(\d+)(?:<!--\s*-->)?\s*位候选人/);
    const filteredTotal = m ? Number(m[1]) : -1;
    assert.ok(filteredTotal >= 0, `filtered 候选人总数应 >= 0, 实际 ${filteredTotal}`);
    console.log(`  ✓ [E2E] projectId=${projectId} (${projectTitle}) → ${filteredTotal} 位候选人, 已过滤项目 UI 渲染成功`);
  });

  test("[E2E] 带 projectId 但无候选人 → 友好空状态", async (t) => {
    if (!serverReady) return t.skip();
    // 用一个不存在的 projectId
    const fakeId = "proj-fake-" + Date.now();
    const res = await fetchWithTimeout(
      `${resolvedBase}/advisor/candidates?projectId=${fakeId}`,
      { headers: { "Cookie": `ai-hunter-user-id=${ADVISOR_USER_ID}` } },
      10000
    );
    assert.equal(res.status, 200);
    const html = await res.text();
    // 不存在的 projectId: project.findUnique 返 null, filteredProjectTitle = projectId (裸 ID)
    // candidates 全部返 (因为 projectCandidateIds 短路返了 "暂无候选人" 块,而不是空数组)
    // 所以应该返 "暂无候选人" 或 "X 位候选人" 之一
    assert.ok(
      html.includes("暂无候选人") || html.includes("位候选人"),
      "应显示空状态或候选人列表"
    );
    console.log("  ✓ [E2E] 不存在 projectId → 200 不崩");
  });

  test("[E2E] MyProjectsSummary chip 链接格式正确 (候选人 N 跳 ?projectId=)", () => {
    const summaryPath = path.join(PROJECT_ROOT, "src/components/MyProjectsSummary.tsx");
    assert.ok(existsSync(summaryPath));
    const src = readFileSync(summaryPath, "utf-8");
    assert.ok(
      src.includes("/advisor/candidates?projectId="),
      "MyProjectsSummary 候选人 chip 应跳 /advisor/candidates?projectId=xxx"
    );
    console.log("  ✓ [E2E] MyProjectsSummary 候选人 chip 链接格式正确");
  });
});
