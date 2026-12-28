// AI Hunter · P2 #7 5 列看板 e2e 测试 (v0.8.43 新增)
//
// 测试目标:
//   1. kanban-stages.ts: 5 个 stage 常量 + 老 stage 映射
//   2. /api/projects/[id]/kanban: GET 返 5 列分组
//   3. /api/project-candidate/[id]/stage-5: PATCH 改 stage + 写审计
//   4. /projects/[id]/kanban 页面渲染 (5 列布局)
//
// 跑法: node tests/kanban/board.test.mjs
//       需先启动 dev server: cd ai-hunter-mvp && pnpm dev

import { strict as assert } from "node:assert";
import { setTimeout as sleep } from "node:timers/promises";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
// 看板 5 态 ↔ 主 Pipeline 11 态 的映射在 src/lib/kanban-stages.ts (TS, node 不能直接 import,
// 用仓库现成的 jiti helper 加载, 带 @ → src 别名)
import { loadTsModule } from "../_jiti-helper.mjs";
import { ADMIN_PHONE, ADMIN_PASSWORD } from "../../scripts/load-admin-cred.mjs";

const { mapLegacyToKanban, kanbanStageToPipelineStage } = await loadTsModule(
  "src/lib/kanban-stages.ts"
);

// 3000 端口被另一款应用 (SimplexAI static-host) 占用, 本项目 dev server 在 3001
const BASE = process.env.TEST_BASE_URL || process.env.BASE_URL || "http://localhost:3001";
const ROOT = resolve(import.meta.dirname, "../..");

let pass = 0, fail = 0;
const results = [];

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  if (ok) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n    ${detail}`); }
}

async function login() {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: ADMIN_PHONE, password: ADMIN_PASSWORD }),
  });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new Error(`login 失败: HTTP ${res.status} ${JSON.stringify(j)}`);
  }
  const cookie = res.headers.get("set-cookie");
  if (!cookie) throw new Error("login 没返 set-cookie");
  return cookie.split(";")[0];
}

// ============== 1. kanban-stages.ts 静态 ==============
console.log("\n[1] kanban-stages.ts 常量 + 映射");
try {
  const src = readFileSync(join(ROOT, "src/lib/kanban-stages.ts"), "utf-8");
  record("KANBAN_STAGES 包含 5 个", /KANBAN_STAGES\s*=\s*\[\s*[\s\S]*?sourced[\s\S]*?contacted[\s\S]*?interviewing[\s\S]*?offered[\s\S]*?placed/.test(src), "5 个 stage 缺失");
  record("KANBAN_STAGE_LABEL 5 个中文", /已寻访[\s\S]*已沟通[\s\S]*面试中[\s\S]*Offer\s*阶段[\s\S]*已入职/.test(src), "中文 label 缺失");
  record("KANBAN_STAGE_COLOR 5 个色值", src.match(/:\s*["']#[0-9a-fA-F]{3,8}["']/g)?.length >= 5 ? true : false, "色值不足 5 个");
  record("LEGACY_STAGE_TO_KANBAN 老 stage 映射", /recommended.*contacted|screened.*contacted|hired.*placed/.test(src), "老 stage 映射缺失");
  record("mapLegacyToKanban 导出", /export function mapLegacyToKanban/.test(src), "mapLegacyToKanban 函数缺失");
  record("isKanbanStage 导出", /export function isKanbanStage/.test(src), "isKanbanStage 函数缺失");
} catch (e) {
  record("kanban-stages.ts 读文件", false, e.message);
}

// ============== 2. API 路由存在性 ==============
console.log("\n[2] API 路由存在性");
try {
  const stage5 = readFileSync(join(ROOT, "src/app/api/project-candidate/[id]/stage-5/route.ts"), "utf-8");
  record("stage-5 API 存在", /export async function PATCH/.test(stage5), "PATCH 缺失");
  record("stage-5 VALID_STAGES sourced", /isKanbanStage/.test(stage5), "isKanbanStage 校验缺失");
  record("stage-5 写 stageEvent 审计", /projectCandidateStageEvent\.create/.test(stage5), "stageEvent 写入缺失");
  record("stage-5 项目级权限校验", /checkProjectMemberOrEditor/.test(stage5), "项目级权限校验缺失");

  const kanbanApi = readFileSync(join(ROOT, "src/app/api/projects/[id]/kanban/route.ts"), "utf-8");
  record("kanban API 存在", /export async function GET/.test(kanbanApi), "GET 缺失");
  record("kanban API 5 列分组", /KANBAN_STAGES/.test(kanbanApi), "5 列分组缺失");
  record("kanban API 返 grouped + counts", /grouped[\s\S]*counts/.test(kanbanApi), "grouped+counts 缺失");
} catch (e) {
  record("API 路由读文件", false, e.message);
}

// ============== 3. UI 页面 ==============
console.log("\n[3] UI 页面");
try {
  // 2026-12-15 多角色优化: 5 列看板并入 10 列 Pipeline, /projects/<id>/kanban 只做 307 跳转
  const page = readFileSync(join(ROOT, "src/app/projects/[id]/kanban/page.tsx"), "utf-8");
  record("kanban 页并入 Pipeline (307 跳转)", /redirect\(`\/advisor\/projects\/\$\{encodeURIComponent\(id\)\}\/pipeline`\)/.test(page), "跳转缺失");

  const board = readFileSync(join(ROOT, "src/app/projects/[id]/kanban/KanbanBoard.tsx"), "utf-8");
  record("KanbanBoard 组件存在", /export function KanbanBoard/.test(board), "组件缺失");
  record("KanbanBoard HTML5 拖拽", /onDragStart[\s\S]*onDrop/.test(board), "拖拽逻辑缺失");
  record("KanbanBoard PATCH stage-5", /\/api\/project-candidate\/.*stage-5/.test(board), "PATCH endpoint 缺失");
  record("KanbanBoard 乐观更新 + 回滚", /setGrouped[\s\S]*setGrouped\(prev\)/.test(board), "乐观更新 + 回滚缺失");
  record("KanbanBoard 5 列", /KANBAN_STAGES\.map/.test(board), "5 列渲染缺失");

  // 2026-12-15: admin 项目详情已并入顾问详情 (307 跳转), 不再单独断言 5 列看板入口
  const adminProjects = readFileSync(join(ROOT, "src/app/admin/projects/[id]/page.tsx"), "utf-8");
  record("admin 项目详情页已并入顾问详情 (307 跳转)", /redirect\(`\/advisor\/projects\//.test(adminProjects), "详情页未合并");
} catch (e) {
  record("UI 页面读文件", false, e.message);
}

// ============== 4. 端到端 (需要 dev server) ==============
console.log("\n[4] 端到端 (需 dev server)");
if (process.env.SKIP_E2E === "1") {
  console.log("  SKIP_E2E=1 跳过");
} else {
  try {
    // 健康检查
    const health = await fetch(`${BASE}/api/health`).catch(() => null);
    if (!health || !health.ok) {
      console.log("  SKIP: dev server 未启动 (无 /api/health 响应)");
    } else {
      // 登录
      const cookie = await login();

      // 找一个真实项目 (走 prisma 直接查, 避免 search 走 ws-default-001 隔离)
      let projId = null;
      try {
        const { execSync } = await import("node:child_process");
        const out = execSync(
          `DATABASE_URL=file:${join(ROOT, "prisma", "dev.db")} node -e "const {PrismaClient}=require('@prisma/client');const p=new PrismaClient();p.project.findFirst({orderBy:{createdAt:'asc'}}).then(r=>{console.log(r?.id||'');process.exit(0)})"`,
          { cwd: ROOT, encoding: "utf-8" }
        ).trim();
        projId = out || null;
      } catch (e) { /* ignore */ }
      if (!projId) {
        record("找一个真实项目", false, "prisma 直查返空");
      } else {
        record("找一个真实项目", true, projId);

        // 注意 DATABASE_URL 必须给绝对路径: "file:./prisma/dev.db" 是相对
        //   **schema 所在目录** (prisma/) 解析的 → 会落到 prisma/prisma/dev.db,
        //   而 dev server 读的是顶层 prisma/dev.db, 两边不是同一个库。
        //
        // 保证该项目下有 ProjectCandidate 可用 (本地 dev.db 是共享库,
        // 别的测试的 cleanup (projectCandidate.deleteMany) 会把这类 fixture 清掉,
        // 所以这里现场 upsert 一个, 不依赖外部 DB 残留)
        try {
          const { execSync } = await import("node:child_process");
          const seedScript = `
const {PrismaClient}=require('@prisma/client');
const p=new PrismaClient();
(async()=>{
  const proj = await p.project.findUnique({ where: { id: '${projId}' } });
  if (!proj) { console.log(''); process.exit(0); }
  const cand = await p.candidate.upsert({
    where: { id: 'cand-kanban-board-test-001' },
    update: { workspaceId: proj.workspaceId, ownerId: proj.ownerId, name: '看板测试候选人' },
    create: {
      id: 'cand-kanban-board-test-001',
      workspaceId: proj.workspaceId,
      ownerId: proj.ownerId,
      name: '看板测试候选人',
      skills: '[]', languages: '[]', certifications: '[]', industryExp: '[]',
      companyTierHistory: '[]', businessFocus: '[]', softSkillsSignals: '[]',
      potentialSignals: '[]', redFlagSignals: '[]',
    },
  });
  const pc = await p.projectCandidate.upsert({
    where: { id: 'pc-kanban-board-test-001' },
    update: { projectId: proj.id, candidateId: cand.id, stage: 'sourced' },
    create: { id: 'pc-kanban-board-test-001', projectId: proj.id, candidateId: cand.id, stage: 'sourced' },
  });
  console.log(pc.id);
  process.exit(0);
})();
`;
          execSync(
            `DATABASE_URL=file:${join(ROOT, "prisma", "dev.db")} node -e "${seedScript.replace(/\$/g, "\\$")}"`,
            { cwd: ROOT, encoding: "utf-8" }
          );
        } catch (e) {
          record("准备 ProjectCandidate fixture", false, e.message);
        }

        // GET /api/projects/[id]/kanban
        const kRes = await fetch(`${BASE}/api/projects/${projId}/kanban`, {
          headers: { Cookie: cookie },
        });
        record("GET /api/projects/[id]/kanban 200", kRes.ok, `HTTP ${kRes.status}`);
        const kJson = await kRes.json();
        record("kanban 返 5 stages", Array.isArray(kJson.stages) && kJson.stages.length === 5, JSON.stringify(kJson.stages));
        record("kanban 返 grouped 5 列", kJson.grouped && ["sourced","contacted","interviewing","offered","placed"].every(c => Array.isArray(kJson.grouped[c])), "grouped 缺列");
        record("kanban 返 counts", kJson.counts && typeof kJson.counts.sourced === "number", "counts 缺失");

        // 找一个真实 ProjectCandidate
        const pcRes = await fetch(`${BASE}/api/projects/${projId}/candidates`, {
          headers: { Cookie: cookie },
        });
        const pcJson = await pcRes.json();
        const pcId = pcJson?.items?.[0]?.id;
        if (pcId) {
          // PATCH stage-5 - 读当前 stage, 选一个不同的目标 stage
          const pcDetailRes = await fetch(`${BASE}/api/projects/${projId}/candidates`, {
            headers: { Cookie: cookie },
          });
          const pcDetail = await pcDetailRes.json();
          const pcCurrent = pcDetail.items?.find((x) => x.id === pcId);
          // DB 里落的是主 Pipeline 11 态 (stage-5 PATCH 写时映射, 见 kanban-stages.ts),
          // 不是看板 5 态 —— 所以先映射回看板列, 再挑一个"落库后一定不等于当前值"的看板列,
          // 避免命中 route 里的 noop 分支 (existing.stage === pipelineStage 时只返 {ok,noop})
          const currentPipelineStage = pcCurrent?.stage;
          const currentKanbanStage = mapLegacyToKanban(currentPipelineStage);
          const allStages = ["sourced", "contacted", "interviewing", "offered", "placed"];
          const newStage = allStages.find(
            (s) => s !== currentKanbanStage && kanbanStageToPipelineStage(s) !== currentPipelineStage
          ) || "interviewing";
          const expectedPipelineStage = kanbanStageToPipelineStage(newStage);
          const patchRes = await fetch(`${BASE}/api/project-candidate/${pcId}/stage-5`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json", Cookie: cookie },
            body: JSON.stringify({ stage: newStage, note: "5 列看板 e2e 测试" }),
          });
          record("PATCH stage-5 200", patchRes.ok, `HTTP ${patchRes.status}`);
          const patchJson = await patchRes.json();
          record(
            "PATCH stage-5 改 stage",
            patchJson.ok && patchJson.projectCandidate?.stage === expectedPipelineStage,
            `看板 ${newStage} 应落库为 pipeline stage ${expectedPipelineStage}, 实际: ${JSON.stringify(patchJson).slice(0, 200)}`
          );
          record(
            "PATCH stage-5 写审计 event",
            patchJson.event?.toStage === expectedPipelineStage,
            `event.toStage 应为 ${expectedPipelineStage}, 实际: ${JSON.stringify(patchJson.event || {}).slice(0, 200)}`
          );

          // invalid stage
          const badRes = await fetch(`${BASE}/api/project-candidate/${pcId}/stage-5`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json", Cookie: cookie },
            body: JSON.stringify({ stage: "hired" }), // hired 不在 5 列合法值里
          });
          record("PATCH stage-5 invalid 400", badRes.status === 400, `HTTP ${badRes.status}`);
        } else {
          record("找一个 ProjectCandidate", false, "项目无候选人, 跳过 PATCH 测试");
        }

        // UI 页面 (HTML)
        const uiRes = await fetch(`${BASE}/projects/${projId}/kanban`, {
          headers: { Cookie: cookie },
        });
        record("GET /projects/[id]/kanban 200", uiRes.ok, `HTTP ${uiRes.status}`);
        const uiHtml = await uiRes.text();
        record("UI 含 5 列看板标题", uiHtml.includes("5 列看板"), "标题缺失");
        record("UI 含 KanbanBoard 组件", uiHtml.includes("拖拽") || uiHtml.includes("drag"), "KanbanBoard 渲染缺失");
      }

      // 鉴权 - 未登录返 401 / 302
      const noAuth = await fetch(`${BASE}/api/projects/proj-1/kanban`);
      record("未登录 GET 401/302/307", noAuth.status === 401 || [302, 307].includes(noAuth.status), `HTTP ${noAuth.status}`);
    }
  } catch (e) {
    record("e2e 流程", false, e.message);
  }
}

// ============== 总结 ==============
console.log(`\n=== ${pass} pass, ${fail} fail ===`);
if (fail > 0) {
  for (const r of results.filter((x) => !x.ok)) {
    console.log(`  [FAIL] ${r.name}: ${r.detail}`);
  }
  process.exit(1);
}
process.exit(0);
