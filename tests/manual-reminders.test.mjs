// AI Hunter · 手动提醒测试 (2026-12-28 品聘借鉴第 3 项)
//
// 覆盖:
//   1) src/lib/reminder-categories.ts: 品类常量 (18~24 个) / key 唯一 / 默认 other / 三类 scope / 对象类型
//   2) API /api/reminders: GET scope=mine|others|all 口径 + POST 校验 + session 鉴权 + workspace 隔离
//   3) API /api/reminders/[id]: PATCH 完成/取消完成/编辑 + DELETE + 操作权限 (admin 例外)
//   4) 组件: ManualReminders 服务端组件 + ManualRemindersClient 客户端交互
//   5) 通知中心页面: 已嵌入 ManualReminders 且保留 ReminderCenter 与原有通知逻辑
//   6) 规范: 无内联 style / 无硬编码色值 / 无旧类 / 无 emoji / 不 import CSS
//
// 运行: node --test tests/manual-reminders.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const LIB_REL = "src/lib/reminder-categories.ts";
const API_REL = "src/app/api/reminders/route.ts";
const ITEM_API_REL = "src/app/api/reminders/[id]/route.ts";
const SERVER_COMP_REL = "src/components/ManualReminders.tsx";
const CLIENT_COMP_REL = "src/components/ManualRemindersClient.tsx";
const PAGE_REL = "src/app/notifications/page.tsx";

const abs = (rel) => path.join(PROJECT_ROOT, rel);
const read = (rel) => readFileSync(abs(rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const HEX_RE = /#[0-9a-fA-F]{3,8}\b/g;
const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu;

describe("品聘借鉴第 3 项: 提醒中心「手动提醒」", () => {
  test("1) reminder-categories: 18~24 个品聘式任务类别 + 元数据", () => {
    assert.ok(existsSync(abs(LIB_REL)), LIB_REL + " 应存在");
    const jiti = getJiti();
    const lib = jiti(abs(LIB_REL));

    assert.ok(Array.isArray(lib.REMINDER_CATEGORIES), "应导出 REMINDER_CATEGORIES 数组");
    const list = lib.REMINDER_CATEGORIES;
    assert.ok(list.length >= 18 && list.length <= 24, "类别数应在 18~24 之间, 实际 " + list.length);

    const keys = list.map((c) => c.key);
    assert.equal(new Set(keys).size, keys.length, "类别 key 不应重复");
    for (const c of list) {
      assert.ok(typeof c.key === "string" && c.key.length > 0, "类别应有 key");
      assert.ok(typeof c.label === "string" && c.label.length > 0, "类别应有 label");
      assert.ok(
        ["neutral", "accent", "ok", "warn", "danger", "info"].includes(c.tone),
        "类别 tone 应属于设计系统 Tag 色调: " + c.tone,
      );
    }

    const labels = list.map((c) => c.label);
    for (const wanted of [
      "候选人电话",
      "下次联系提醒",
      "预计看机会时间",
      "推荐给BD",
      "顾问面试",
      "客户会议",
      "客户拜访",
      "客户面试",
      "Offer",
      "入职",
      "保证期跟进",
      "试用期结束",
      "预计到款",
      "今日计划",
      "工作总结",
      "视频会议",
      "面试反馈",
      "重点人选",
      "微信聊",
      "新职位发布",
      "其他",
    ]) {
      assert.ok(labels.includes(wanted), "缺少品聘式任务类别: " + wanted);
    }

    assert.equal(lib.DEFAULT_REMINDER_CATEGORY, "other", "默认类别应为 other");
    assert.ok(lib.REMINDER_CATEGORY_KEYS.includes("other"), "REMINDER_CATEGORY_KEYS 应含 other");
    assert.equal(lib.REMINDER_CATEGORY_LABEL.candidate_call, "候选人电话");
    assert.equal(lib.isReminderCategory("other"), true);
    assert.equal(lib.isReminderCategory("not-a-category"), false);
    assert.equal(lib.normalizeReminderCategory("not-a-category"), "other", "未知类别回落到 other");
    assert.equal(lib.normalizeReminderCategory("client_visit"), "client_visit");

    assert.deepEqual(
      lib.REMINDER_SCOPES.map((s) => s.key),
      ["mine", "others", "all"],
      "三类筛选应为 mine / others / all",
    );
    assert.deepEqual(
      lib.REMINDER_SCOPES.map((s) => s.label),
      ["我的提醒", "别人的提醒", "所有提醒"],
    );
    assert.equal(lib.normalizeReminderScope("mine"), "mine");
    assert.equal(lib.normalizeReminderScope("others"), "others");
    assert.equal(lib.normalizeReminderScope("all"), "all");
    assert.equal(lib.normalizeReminderScope("bogus"), "all", "未知 scope 回落到 all");

    assert.deepEqual(lib.REMINDER_TARGET_TYPE_KEYS, ["candidate", "client", "project"]);
    const targetValues = lib.REMINDER_TARGET_TYPES.map((t) => t.value);
    assert.ok(targetValues.includes("") && targetValues.includes("candidate") && targetValues.includes("client") && targetValues.includes("project"));
    assert.equal(lib.REMINDER_TARGET_TYPE_LABEL.candidate, "候选人");
    assert.equal(lib.REMINDER_TARGET_TYPE_LABEL.client, "客户");
    assert.equal(lib.REMINDER_TARGET_TYPE_LABEL.project, "项目");
  });

  test("2) /api/reminders: GET scope 口径 + POST 新建 + session 鉴权 + workspace 隔离", () => {
    assert.ok(existsSync(abs(API_REL)), API_REL + " 应存在");
    const code = stripComments(read(API_REL));

    assert.ok(code.includes("export async function GET"), "应导出 GET");
    assert.ok(code.includes("export async function POST"), "应导出 POST");
    assert.ok(code.includes("requireUser"), "应使用 session 鉴权 requireUser");
    assert.ok(code.includes("authErrorResponse"), "鉴权失败应统一走 authErrorResponse");
    assert.ok(code.includes("resolveDefaultWorkspaceId"), "应解析默认 workspace 兜底");
    assert.ok(code.includes("getWorkspaceId"), "应按用户解析 workspaceId");
    assert.ok(code.includes("where: { workspaceId"), "列表查询应按 workspaceId 隔离");
    assert.ok(code.includes("workspaceId"), "创建时应写入 workspaceId");
    assert.ok(code.includes("ownerId: me.id"), "创建者应记为当前登录用户");

    // 三类筛选口径
    assert.ok(code.includes("normalizeReminderScope"), "应解析 scope 参数");
    assert.ok(code.includes("MANAGER_ROLES = new Set([\"admin\", \"boss\"])"), "admin/boss 可看全部");
    assert.ok(code.includes("scope === \"others\""), "应有 others 分支");
    assert.ok(code.includes("scope === \"all\""), "应有 all 分支");
    assert.ok(
      code.includes("ownerId: meId") && code.includes("assigneeId: { not: null }") && code.includes("assigneeId: { not: meId }"),
      "others = 我创建并指派给别人的",
    );
    assert.ok(code.includes("OR: [{ ownerId: meId }, { assigneeId: meId }]"), "all 对非管理员只看自己相关");
    assert.ok(
      code.includes("OR: [{ assigneeId: meId }, { ownerId: meId, assigneeId: null }]"),
      "mine = 指派给我 或 我创建给自己(未指派)",
    );

    // POST 校验
    assert.ok(code.includes("missing_title"), "应校验标题必填");
    assert.ok(code.includes("invalid_category"), "应校验类别");
    assert.ok(code.includes("REMINDER_CATEGORY_KEYS.includes(category)"), "类别须在常量清单内");
    assert.ok(code.includes("missing_remind_at") && code.includes("invalid_remind_at"), "应校验提醒时间");
    assert.ok(code.includes("invalid_target_type"), "应校验对象类型");
    assert.ok(code.includes("REMINDER_TARGET_TYPE_KEYS.includes(targetType)"), "对象类型须在 candidate/client/project 内");
    assert.ok(code.includes("invalid_assignee"), "应校验指派对象属于当前 workspace");
    assert.ok(code.includes("where: { id: assigneeId, workspaceId }"), "指派对象查询应带 workspaceId 隔离");
    assert.ok(code.includes("reminder.create"), "应创建 Reminder");
    assert.ok(code.includes("{ ok: true"), "响应应返回 { ok: true, ... }");
    assert.ok(code.includes('orderBy: [{ remindAt: "asc" }]'), "列表按提醒时间升序");
  });

  test("3) /api/reminders/[id]: PATCH 完成/编辑 + DELETE + 操作权限 (admin 例外)", () => {
    assert.ok(existsSync(abs(ITEM_API_REL)), ITEM_API_REL + " 应存在");
    const code = stripComments(read(ITEM_API_REL));

    assert.ok(code.includes("export async function PATCH"), "应导出 PATCH");
    assert.ok(code.includes("export async function DELETE"), "应导出 DELETE");
    assert.ok(code.includes("requireUser"), "应使用 session 鉴权 requireUser");
    assert.ok(code.includes("authErrorResponse"), "鉴权失败应统一走 authErrorResponse");

    // workspace 隔离
    assert.ok(code.includes("loadReminderInWorkspace"), "应按 workspace 加载提醒");
    assert.ok(code.includes("reminder.workspaceId !== workspaceId"), "跨 workspace 应视为不存在");
    assert.ok(code.includes("not_found"), "不存在/跨 workspace 返回 not_found");

    // 操作权限: admin 例外, 其余仅创建者或被指派人
    assert.ok(
      code.includes('me.role === "admin" || reminder.ownerId === me.id || reminder.assigneeId === me.id'),
      "操作权限应为 admin 例外 或 ownerId/assigneeId === me.id",
    );
    assert.ok(code.includes("forbidden"), "无权限应返回 403 forbidden");

    // 完成 / 取消完成
    assert.ok(code.includes("body?.completed !== undefined"), "PATCH 应识别 completed");
    assert.ok(code.includes("data.completedAt = new Date()") && code.includes("data.completedById = me.id"), "标记完成写 completedAt/completedById");
    assert.ok(code.includes("data.completedAt = null") && code.includes("data.completedById = null"), "取消完成清空 completedAt/completedById");
    assert.ok(code.includes("invalid_completed"), "completed 非布尔应 400");

    // 编辑字段
    for (const field of ["body?.title", "body?.category", "body?.remindAt", "body?.targetType", "body?.targetName", "body?.note", "body?.assigneeId"]) {
      assert.ok(code.includes(field), "PATCH 应支持编辑字段: " + field);
    }
    assert.ok(code.includes("invalid_assignee"), "指派对象须存在且同 workspace");
    assert.ok(code.includes("reminder.update"), "应更新 Reminder");
    assert.ok(code.includes("reminder.delete"), "DELETE 应删除 Reminder");
    assert.ok(code.includes("{ ok: true"), "响应应返回 { ok: true, ... }");
  });

  test("4) 组件: ManualReminders 服务端读数据 + ManualRemindersClient 客户端增删改", () => {
    assert.ok(existsSync(abs(SERVER_COMP_REL)), SERVER_COMP_REL + " 应存在");
    assert.ok(existsSync(abs(CLIENT_COMP_REL)), CLIENT_COMP_REL + " 应存在");

    const server = stripComments(read(SERVER_COMP_REL));
    assert.ok(server.includes("export async function ManualReminders"), "应导出 async 服务端组件 ManualReminders");
    assert.ok(server.includes('from "@/lib/prisma"'), "服务端组件应读取 prisma");
    assert.ok(server.includes("ManualRemindersClient"), "应把数据交给客户端子组件");
    assert.ok(server.includes("workspaceId") && server.includes("currentUserId") && server.includes("role"), "props 应含 workspaceId / currentUserId / role");
    assert.ok(server.includes("MANAGER_ROLES = new Set([\"admin\", \"boss\"])"), "admin/boss 可看全部提醒");
    assert.ok(server.includes("OR: [{ ownerId: currentUserId }, { assigneeId: currentUserId }]"), "非管理员只看自己相关");
    assert.ok(server.includes("(prisma as any).reminder.findMany"), "应查询 prisma.reminder");
    assert.ok(server.includes("take: 200"), "首屏最多取 200 条");
    assert.ok(server.includes("ownerName") && server.includes("assigneeName"), "应补创建者/指派对象名称");
    const serverRaw = read(SERVER_COMP_REL);
    assert.ok(serverRaw.includes("我的提醒") && serverRaw.includes("别人的提醒") && serverRaw.includes("所有提醒"), "注释应写明三类口径");
    assert.ok(!server.includes('"use client"'), "服务端组件本身不加 use client");
    assert.ok(!server.includes("style={{"), "不使用内联 style");

    const client = stripComments(read(CLIENT_COMP_REL));
    assert.ok(client.includes('"use client"'), "客户端子组件应声明 use client");
    assert.ok(!client.includes("prisma"), "客户端组件不应包含 prisma");
    assert.ok(!/from\s+["']@\/lib\/prisma["']/.test(client), "客户端组件不得 import prisma");
    assert.ok(/from\s*["']@\/components\/ds["']/.test(client), "应使用设计系统组件");
    for (const name of ["Card", "CardHeader", "CardBody", "DataTable", "EmptyState", "Tag", "Button", "Banner", "Field", "Input", "Select"]) {
      assert.ok(client.includes(name), "应使用 DS 组件: " + name);
    }
    assert.ok(client.includes("REMINDER_CATEGORIES") && client.includes("REMINDER_SCOPES") && client.includes("REMINDER_TARGET_TYPES"), "应复用类别/筛选/对象常量");
    assert.ok(client.includes("matchesScope"), "应有三类筛选客户端口径");
    assert.ok(client.includes("assigneeOptions"), "应有指派对象下拉");
    assert.ok(client.includes("handleSubmit") && client.includes("toggleComplete") && client.includes("startEdit") && client.includes("handleDelete"), "应有新建/编辑/完成/删除操作");
    assert.ok(client.includes("fetch(form.id ? `/api/reminders/${form.id}` : \"/api/reminders\""), "新建 POST /api/reminders, 编辑 PATCH /api/reminders/[id]");
    assert.ok(client.includes('method: form.id ? "PATCH" : "POST"'), "新建 POST / 编辑 PATCH");
    assert.ok(client.includes('method: "DELETE"'), "删除走 DELETE");
    assert.ok(client.includes("completed: !r.completedAt"), "完成/取消完成走 PATCH completed");
    assert.ok(client.includes("/api/reminders?scope=all"), "变更后重新拉取 scope=all");
    assert.ok(client.includes('/api/reminders'), "应调用提醒 API");
    assert.ok(client.includes('type="datetime-local"'), "提醒时间用 datetime-local");
    assert.ok(client.includes("targetName") && client.includes("targetType"), "应支持对象类型 + 对象名称");
    assert.ok(client.includes("note"), "应支持备注");
    for (const text of ["手动提醒", "新建提醒", "编辑提醒", "标记完成", "取消完成", "删除", "已逾期", "已完成", "未完成", "指派给", "对象类型", "提醒时间", "备注", "我的提醒", "别人的提醒", "所有提醒"]) {
      const hay = client + (text === "我的提醒" || text === "别人的提醒" || text === "所有提醒" ? read(LIB_REL) : "");
      assert.ok(hay.includes(text), "缺少界面文案: " + text);
    }
    assert.ok(client.includes("isAdmin || r.ownerId === currentUserId || r.assigneeId === currentUserId"), "操作按钮权限: admin 或创建者或被指派人");
  });

  test("5) /notifications 页面已嵌入 ManualReminders 且保留 ReminderCenter 与原有逻辑", () => {
    const code = stripComments(read(PAGE_REL));
    assert.ok(code.includes('import { ManualReminders } from "@/components/ManualReminders"'), "应 import ManualReminders");
    assert.ok(
      code.includes("<ManualReminders workspaceId={workspaceId} currentUserId={session.id} role={session.role} />"),
      "应渲染 ManualReminders 并传 workspaceId / 当前用户 id / role",
    );
    // 原有内容保留
    assert.ok(code.includes("<ReminderCenter workspaceId={workspaceId} />"), "应保留 ReminderCenter");
    assert.ok(code.includes("通知中心") && code.includes("feishuNotification") && code.includes("TYPE_LABEL") && code.includes("StatTile") && code.includes("DataTable"), "应保留原通知中心逻辑");
    // 顺序: ReminderCenter → ManualReminders → 通知统计条
    const rcIdx = code.indexOf("<ReminderCenter");
    const mrIdx = code.indexOf("<ManualReminders");
    const statIdx = code.indexOf("ai-stat-row");
    assert.ok(rcIdx >= 0 && mrIdx > rcIdx, "ManualReminders 应位于 ReminderCenter 之后");
    assert.ok(statIdx > mrIdx, "ManualReminders 应位于通知统计条之前");
  });

  test("6) 规范: 无内联 style / 无硬编码色值 / 无旧类 / 无渐变 / 无 emoji / 不 import CSS", () => {
    for (const rel of [LIB_REL, API_REL, ITEM_API_REL, SERVER_COMP_REL, CLIENT_COMP_REL, PAGE_REL]) {
      const code = stripComments(read(rel));
      assert.ok(!code.includes("style={{"), rel + " 不应使用内联 style");
      assert.ok(!/style=\{/.test(code), rel + " 不应使用内联 style 表达式");
      assert.ok(!/h-btn|h-card/.test(code), rel + " 不应使用旧类 h-btn / h-card");
      assert.ok(!/var\(--(text-[1-4]|bg|surface|border|divider)\)/.test(code), rel + " 不应使用旧 token");
      assert.ok(!/linear-gradient/.test(code), rel + " 不应使用渐变");
      const hex = code.match(HEX_RE) || [];
      assert.deepEqual(hex, [], rel + " 硬编码色值: " + hex.join(","));
      const rgb = code.match(/\brgba?\(/g) || [];
      assert.deepEqual(rgb, [], rel + " 硬编码 rgb/rgba");
      const emoji = code.match(EMOJI_RE) || [];
      assert.deepEqual(emoji, [], rel + " 含 emoji: " + emoji.join(""));
      assert.ok(!/import\s+["'][^"']+\.css["']/.test(code), rel + " 不应 import CSS 文件");
    }
  });

  test("7) 测试文件自身无硬编码色值 / emoji", () => {
    const self = readFileSync(fileURLToPath(import.meta.url), "utf8");
    assert.ok(self.length > 0, "测试文件应可读");
    const emoji = self.match(EMOJI_RE) || [];
    assert.deepEqual(emoji, [], "测试文件含 emoji");
    const hex = self.match(/#[0-9a-fA-F]{6}\b/g) || [];
    assert.deepEqual(hex, [], "测试文件含 hex 色值: " + hex.join(","));
  });
});
