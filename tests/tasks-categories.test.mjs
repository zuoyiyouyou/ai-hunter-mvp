// AI Hunter · 品聘借鉴 #8: 任务/便签分类视图 + 关注 (2026-12-28)
//
// 覆盖:
//   1) GET /api/tasks 分类口径 (mine/watching/shared/completed/all) 与 watchedByMe
//   2) POST /api/tasks/[id]/watch 鉴权与 TaskWatch 切换
//   3) 任务页接入分类 tab + 关注按钮, 且原有能力 (创建/状态切换/标记完成/CalDAV 同步字段/候选人名) 不回归
//   4) 规范: 无内联 style / 无硬编码色值 / 无渐变 / 无旧类 / 无 emoji
//
// 运行: node --test tests/tasks-categories.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT, loadTsModule } from "./_jiti-helper.mjs";

const API_REL = "src/app/api/tasks/route.ts";
const DETAIL_API_REL = "src/app/api/tasks/[id]/route.ts";
const WATCH_REL = "src/app/api/tasks/[id]/watch/route.ts";
const PAGE_REL = "src/app/tasks/page.tsx";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const HEX_RE = /#[0-9a-fA-F]{3,8}\b/g;
const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu;

describe("品聘借鉴 #8: 任务/便签分类视图", () => {
  test("1) GET /api/tasks 支持 scope 分类口径 + watchedByMe", () => {
    const code = stripComments(read(API_REL));
    assert.ok(code.includes('const TASK_SCOPES = ["mine", "watching", "shared", "completed", "all"]'), "应有 5 个 scope 白名单");
    assert.ok(code.includes("invalid_scope"), "非法 scope 应返回 400 invalid_scope");
    assert.ok(code.includes("requireUser(req)"), "应沿用 requireUser 鉴权");
    assert.ok(code.includes("workspaceId: await resolveDefaultWorkspaceId()"), "应保留 workspaceId 隔离");
    // mine: ownerId / assigneeId 是我
    assert.ok(code.includes('if (scope === "mine")'), "应有 mine 分支");
    assert.ok(code.includes("where.OR = [{ ownerId: user.id }, { assigneeId: user.id }]"), "mine 口径应为 ownerId 或 assigneeId = 我");
    // watching: 我在 TaskWatch 里
    assert.ok(code.includes('if (scope === "watching")'), "应有 watching 分支");
    assert.ok(code.includes("prisma.taskWatch.findMany"), "应查 TaskWatch 得到我关注的任务");
    assert.ok(code.includes("where.id = { in: watchedTaskIds }"), "watching 口径应为我关注的任务 id");
    // shared: assigneeId 是我 且 ownerId 不是我
    assert.ok(code.includes('if (scope === "shared")'), "应有 shared 分支");
    assert.ok(code.includes("where.assigneeId = user.id"), "shared 口径应含 assigneeId = 我");
    assert.ok(code.includes("where.ownerId = { not: user.id }"), "shared 口径应含 ownerId != 我");
    // completed: status=COMPLETED 或 completedAt 非空
    assert.ok(code.includes('if (scope === "completed")'), "应有 completed 分支");
    assert.ok(code.includes('{ status: "COMPLETED" }'), "completed 口径应含 status=COMPLETED");
    assert.ok(code.includes("completedAt: { not: null }"), "completed 口径应含 completedAt 非空");
    // all: 可见范围 (owner/assignee/关注), 管理员/老板看全 workspace
    assert.ok(code.includes("const isAdminOrBoss = user.role === \"admin\" || user.role === \"boss\""), "应识别管理员/老板");
    assert.ok(code.includes("const visibleOr = ["), "应有可见范围 OR (owner/assignee/我关注)");
    assert.ok(code.includes("{ id: { in: watchedTaskIds } }"), "可见范围应包含我关注的任务");
    assert.ok(/if \(!isAdminOrBoss\) where\.OR = visibleOr/.test(code), "管理员/老板看全 workspace, 其余人按 visibleOr 限定");
    // watchedByMe + scope 返回
    assert.ok(code.includes("watchedByMe: watchedSet.has(t.id)"), "每条任务应带 watchedByMe");
    assert.ok(code.includes("scope,"), "响应应返回实际 scope");
    // 兼容旧参数
    assert.ok(code.includes("includeAll"), "应保留 includeAll 旧参数兼容");
    assert.ok(code.includes("candidate: { select: { id: true, name: true } }"), "应保留候选人 name 关联");
  });

  test("2) POST /api/tasks/[id]/watch: session 鉴权 + TaskWatch 切换", () => {
    assert.ok(existsSync(path.join(PROJECT_ROOT, WATCH_REL)), WATCH_REL + " 应存在");
    const code = stripComments(read(WATCH_REL));
    assert.ok(code.includes("export async function POST"), "应导出 POST");
    assert.ok(code.includes("requireUser(req)"), "应使用 requireUser session 鉴权");
    assert.ok(code.includes("authErrorResponse(e)"), "鉴权失败应走 authErrorResponse");
    assert.ok(code.includes("resolveDefaultWorkspaceId"), "应校验任务属于当前 workspace");
    assert.ok(code.includes('error: "not_found"') && code.includes("{ status: 404 }"), "任务不存在应返回 404");
    assert.ok(code.includes('error: "forbidden"') && code.includes("{ status: 403 }"), "无权关注应返回 403");
    assert.ok(code.includes("taskId_userId"), "应按复合唯一键查 TaskWatch");
    assert.ok(code.includes("prisma.taskWatch.findUnique"), "应查当前关注状态");
    assert.ok(code.includes("prisma.taskWatch.create"), "未关注时创建 TaskWatch");
    assert.ok(code.includes("prisma.taskWatch.delete"), "已关注时删除 TaskWatch");
    assert.ok(code.includes("{ ok: true, watching: false }"), "取消关注应返回 watching=false");
    assert.ok(code.includes("{ ok: true, watching: true }"), "关注应返回 watching=true");
    assert.ok(code.includes('export const runtime = "nodejs"') && code.includes('export const dynamic = "force-dynamic"'), "路由配置应与现有 tasks 路由一致");
    const detail = stripComments(read(DETAIL_API_REL));
    assert.ok(detail.includes("findTaskForUser"), "原 [id] 路由应保持不动");
  });

  test("3) 任务页接入分类 tab + 关注按钮 + watchedByMe", () => {
    const code = stripComments(read(PAGE_REL));
    for (const label of ["我的便签", "关注的便签", "共享给我的便签", "已完成", "全部便签"]) {
      assert.ok(code.includes(label), "缺少分类 tab 文案: " + label);
    }
    assert.ok(code.includes('type Scope = "mine" | "watching" | "shared" | "completed" | "all"'), "应有 Scope 类型定义");
    assert.ok(code.includes('useState<Scope>("mine")'), "分类默认 mine");
    assert.ok(code.includes("\`/api/tasks?scope=\${scopeArg}\`"), "应按 scope 请求任务列表");
    assert.ok(code.includes("handleScopeChange"), "应有分类切换处理");
    assert.ok(code.includes("pg-tab--on"), "应复用现有 pg-tab 激活态类");
    assert.ok(code.includes("watchedByMe?: boolean"), "Task 类型应含 watchedByMe");
    assert.ok(code.includes("handleToggleWatch"), "应有切换关注方法");
    assert.ok(code.includes("\`/api/tasks/\${taskId}/watch\`"), "应调用 watch 路由");
    assert.ok(code.includes('method: "POST"'), "关注应走 POST");
    assert.ok(code.includes('"取消关注"') && code.includes('"关注"'), "按钮应区分关注/取消关注");
    assert.ok(code.includes("已关注"), "列表应显示已关注标记");
    // completed 分类不叠加状态筛选
    assert.ok(code.includes('scope !== "completed"'), "completed 分类不应叠加状态筛选");
  });

  test("4) 原有能力不回归 (创建/状态切换/标记完成/CalDAV 同步/候选人名)", () => {
    const code = stripComments(read(PAGE_REL));
    assert.ok(code.includes("<PageHeader") && code.includes('title="任务列表"'), "应保留 PageHeader 任务列表");
    assert.ok(code.includes("新建任务"), "应保留新建任务入口");
    assert.ok(code.includes("handleCreate"), "应保留创建逻辑");
    assert.ok(code.includes("handleStart"), "应保留开始逻辑");
    assert.ok(code.includes("handleComplete"), "应保留标记完成逻辑");
    assert.ok(code.includes('body: JSON.stringify({ status: "COMPLETED" })'), "标记完成应 PATCH status=COMPLETED");
    assert.ok(code.includes("externalSyncStatus"), "应保留 CalDAV 同步状态字段");
    assert.ok(code.includes("SYNC_LABEL"), "应保留同步徽章映射");
    assert.ok(code.includes("t.candidate ? t.candidate.name"), "应保留候选人名显示");
    assert.ok(code.includes("<DataTable"), "应保留任务表格");
    assert.ok(code.includes("<StatTile"), "应保留统计条");
    assert.ok(code.includes("search") && code.includes("sortBy"), "应保留搜索与排序");
    assert.ok(code.includes("/api/tasks/\${taskId}"), "应保留单任务 PATCH 调用");
    assert.ok(code.includes("from \"@/components/ds\""), "应使用 @/components/ds 组件");
  });

  test("5) 路由模块可被 jiti 加载 (无顶层 await)", async () => {
    const watchMod = await loadTsModule(WATCH_REL);
    assert.equal(typeof watchMod.POST, "function", "watch 路由应导出 POST 处理函数");
    const apiMod = await loadTsModule(API_REL);
    assert.equal(typeof apiMod.GET, "function", "tasks 路由应导出 GET");
    assert.equal(typeof apiMod.POST, "function", "tasks 路由应导出 POST");
  });

  test("6) 规范: 无内联 style / 无硬编码色值 / 无渐变 / 无旧类 / 无 emoji", () => {
    for (const rel of [API_REL, DETAIL_API_REL, WATCH_REL, PAGE_REL]) {
      const code = stripComments(read(rel));
      assert.ok(!code.includes("style={{"), rel + " 不应使用内联 style");
      assert.ok(!/style=\{/.test(code), rel + " 不应使用内联 style 表达式");
      assert.ok(!/h-btn|h-card/.test(code), rel + " 不应使用旧类 h-btn / h-card");
      assert.ok(!/linear-gradient|radial-gradient/.test(code), rel + " 不应使用渐变");
      assert.ok(!/rgb\(|rgba\(/.test(code), rel + " 不应使用 rgb/rgba 色值");
      const hex = code.match(HEX_RE) || [];
      assert.deepEqual(hex, [], rel + " 硬编码色值: " + hex.join(","));
      const emoji = code.match(EMOJI_RE) || [];
      assert.deepEqual(emoji, [], rel + " emoji 装饰: " + emoji.join(""));
    }
    assert.ok(!/@import\s+["']/.test(stripComments(read(PAGE_REL))), "不应新增 CSS 引用");
  });
});
