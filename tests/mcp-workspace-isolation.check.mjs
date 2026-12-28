// MCP workspace 隔离 · 验证 (2026-11-29, 修交接说明 §11 P0-2)
//
// P0-2 的问题是「MCP 工具直连 prisma, 绕过了 HTTP 路由那层的 workspace 隔离」:
// 只要知道 candidateId / projectId, 就能读到别的 workspace 的简历与 JD。
//
// 这条验证做两件事:
//   1. 静态: mcp-server.ts 里不允许再出现按 id 直接查、不带 workspace 的写法
//   2. 动态: 拿本地库里两个不同 workspace 的真实记录, 验证跨 ws 查不到、同 ws 查得到
//
// 用法: node --experimental-sqlite tests/mcp-workspace-isolation.check.mjs
//   (需要 DATABASE_URL 指向本地库; 连不上库时只跑静态部分并明确说明)
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const jiti = require(path.join(ROOT, "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti"))(ROOT, {
  interopDefault: true,
  esmResolve: true,
  cache: false,
  alias: { "@": path.join(ROOT, "src") },
});

let fails = 0;
const ok = (cond, msg) => {
  if (cond) console.log(`  ok    ${msg}`);
  else {
    console.log(`  FAIL  ${msg}`);
    fails++;
  }
};

console.log("[1] 静态检查: 不允许按 id 裸查候选人/项目");
const src = fs.readFileSync(path.join(ROOT, "src/lib/mcp-server.ts"), "utf8");
const bare = [
  /prisma\.candidate\.findUnique\(\s*\{\s*where:\s*\{\s*id:/g,
  /prisma\.project\.findUnique\(\s*\{\s*where:\s*\{\s*id:/g,
  /prisma\.candidate\.findMany\(\s*\{\s*where:\s*\{\s*id:/g,
];
for (const re of bare) {
  const hits = src.match(re) || [];
  ok(hits.length === 0, `没有匹配 ${re.source.slice(0, 40)}… 的裸查询 (命中 ${hits.length} 处)`);
}
ok(/findCandidateInWorkspace/.test(src), "候选人查询走 findCandidateInWorkspace");
ok(/findProjectInWorkspace/.test(src), "项目查询走 findProjectInWorkspace");
ok(/MCP_WORKSPACE_ID/.test(src), "workspace 可由环境变量配置");

// 2026-12-04 (第二批-b) 补充断言 —— 覆盖原检查的盲区:
//   原版只扫「按 id 裸查」, 不覆盖「不传 workspaceId ⇒ 条件展开失效 ⇒ 全库扫」这条真实泄露路径。
console.log("\n[1b] 2026-12-04 补充: workspace 由服务端按调用方身份裁定");
// 剥掉注释再做调用形态匹配 —— 注释里会引用 "dedupCandidate(input)" 这类旧写法, 会造成误判
const codeOnly = src
  .split("\n")
  .map((l) => l.replace(/\/\/.*$/, "").replace(/\/\*.*?\*\//g, ""))
  .join("\n");
ok(
  /resolveCallerWorkspace/.test(codeOnly),
  "使用了 resolveCallerWorkspace (按调用方身份查 prisma 真实 workspaceId)",
);
ok(
  /dedupCandidate\(input,\s*\{\s*workspaceId/.test(codeOnly),
  "dedupCandidate 必须带 workspaceId (不能全库扫)",
);
ok(
  !/dedupCandidate\(input\)/.test(codeOnly),
  "没有裸调 dedupCandidate(input) (会退化成全库扫)",
);
// 6 个工具的 lib 调用都要带 sessionUser, 否则 workspace-guard 会因 sessionUser 为空而直接放行
for (const fn of [
  "generateRecommendations",
  "scoreByProfile5D",
  "adviseOffer",
  "parseInterviewFromText",
  "generateFollowupPlan",
]) {
  // 多行形态 `}, sessionUser)` 与单行形态 `, sessionUser)` 都要认
  const re = new RegExp(`await ${fn}\\([\\s\\S]{0,400}?\\}?,?\\s*sessionUser\\s*\\)`);
  ok(re.test(codeOnly), `${fn} 调用带 sessionUser (触发 workspace-guard)`);
}
ok(/getOrCreateMcpTransport/.test(codeOnly), "transport 创建时绑定调用方身份");
ok(
  /registerAllTools\(server,\s*sessionUser\)/.test(codeOnly),
  "registerAllTools 收到 sessionUser",
);

console.log("\n[2] 动态检查: 跨 workspace 不可见");
const M = jiti(path.join(ROOT, "src/lib/mcp-server.ts"));

// resolveWorkspace 优先级: 入参 > 环境变量 > 默认
const prevEnv = process.env.MCP_WORKSPACE_ID;
process.env.MCP_WORKSPACE_ID = "ws-from-env";
ok(M.resolveWorkspace("ws-arg") === "ws-arg", "入参优先");
ok(M.resolveWorkspace(undefined) === "ws-from-env", "无入参时取环境变量");
ok(M.resolveWorkspace("") === "ws-from-env", "空字符串视为未填");
process.env.MCP_WORKSPACE_ID = "";
ok(M.resolveWorkspace(undefined) === "ws-default-001", "环境变量为空时回落默认值");
if (prevEnv === undefined) delete process.env.MCP_WORKSPACE_ID;
else process.env.MCP_WORKSPACE_ID = prevEnv;

if (!process.env.DATABASE_URL) {
  console.log("  (跳过真实库检查: 未设置 DATABASE_URL)");
} else {
  const { prisma } = jiti(path.join(ROOT, "src/lib/prisma.ts"));
  try {
    const c = await prisma.candidate.findFirst({ where: { workspaceId: { not: "" } } });
    if (!c) {
      console.log("  (跳过真实库检查: 库里没有候选人)");
    } else {
      const same = await M.findCandidateInWorkspace(c.id, c.workspaceId);
      ok(same?.id === c.id, `同 workspace 能查到 (${c.name} @ ${c.workspaceId})`);
      const cross = await M.findCandidateInWorkspace(c.id, "__other_workspace__");
      ok(cross === null, "换一个 workspace 查同一个 id 查不到");
      const other = await prisma.candidate.findFirst({ where: { workspaceId: { not: c.workspaceId } } });
      if (other) {
        const crossReal = await M.findCandidateInWorkspace(other.id, c.workspaceId);
        ok(crossReal === null, `真实跨 ws 场景: 用 ${c.workspaceId} 查 ${other.name}(@${other.workspaceId}) 查不到`);
      } else {
        console.log("  (库里只有一个 workspace, 跳过真实跨 ws 用例)");
      }
    }
    const p = await prisma.project.findFirst({ where: { workspaceId: { not: "" } } });
    if (p) {
      const ps = await M.findProjectInWorkspace(p.id, p.workspaceId);
      ok(ps?.id === p.id, `项目同 workspace 能查到 (${p.title})`);
      const pc = await M.findProjectInWorkspace(p.id, "__other_workspace__");
      ok(pc === null, "项目换 workspace 查不到");
    }
  } catch (e) {
    console.log(`  (真实库检查跳过: ${e.message})`);
  } finally {
    await prisma.$disconnect().catch(() => {});
  }
}

console.log(fails === 0 ? "\n全部通过" : `\n${fails} 项失败`);
process.exit(fails === 0 ? 0 : 1);
