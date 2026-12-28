// AI Hunter · 客户模块 (2026-12-28 品聘借鉴 第 2 项)
//
// 覆盖:
//   1) 联系人 API: contacts GET/POST + contacts/[contactId] PATCH/DELETE (鉴权 + workspace 隔离)
//   2) 联系记录 API: contact-logs GET/POST + contact-logs/[logId] DELETE
//   3) 客户关注 API: favorite POST 切换
//   4) 客户列表页: 关注 / 我关注的客户 / 我的最近浏览 (ClientView) / 多选筛选 / 最近联系
//   5) 客户详情页: 联系人区块 + 联系记录区块 + 打开详情 upsert ClientView + 保留原 4 tab
//   6) 「多久未联系」纯函数口径: 从未联系 / 超 1 个月 / 超 2 个月 / 超 3 个月 / 超 6 个月
//   7) 规范: 无内联 style / 无硬编码色值 / 无 emoji / 不新增 CSS
//
// 运行: node --test tests/clients-contacts-logs.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PROJECT_ROOT, loadTsModule } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const FAV_API = "src/app/api/advisor/clients/[id]/favorite/route.ts";
const CONTACTS_API = "src/app/api/advisor/clients/[id]/contacts/route.ts";
const CONTACT_ITEM = "src/app/api/advisor/clients/[id]/contacts/[contactId]/route.ts";
const LOGS_API = "src/app/api/advisor/clients/[id]/contact-logs/route.ts";
const LOG_ITEM = "src/app/api/advisor/clients/[id]/contact-logs/[logId]/route.ts";
const LIST_PAGE = "src/app/advisor/clients/page.tsx";
const FILTER = "src/app/advisor/clients/ClientsFilter.tsx";
const FAV_BTN = "src/app/advisor/clients/ClientFavoriteButton.tsx";
const ACTIVITY = "src/app/advisor/clients/client-activity.ts";
const DETAIL_PAGE = "src/app/advisor/clients/[id]/page.tsx";
const CONTACTS_SECTION = "src/app/advisor/clients/[id]/ContactsSection.tsx";
const LOGS_SECTION = "src/app/advisor/clients/[id]/ContactLogsSection.tsx";

const NEW_FILES = [
  FAV_API, CONTACTS_API, CONTACT_ITEM, LOGS_API, LOG_ITEM,
  LIST_PAGE, FILTER, FAV_BTN, ACTIVITY,
  DETAIL_PAGE, CONTACTS_SECTION, LOGS_SECTION,
];

describe("客户模块 · API (鉴权 + workspace 隔离)", () => {
  test("1) favorite POST: 登录业务角色 + workspace 校验 + 可传布尔或取反", () => {
    assert.ok(existsSync(path.join(PROJECT_ROOT, FAV_API)), FAV_API + " 应存在");
    const code = stripComments(read(FAV_API));
    assert.ok(code.includes("export async function POST"), "应有 POST");
    assert.ok(code.includes("requireNonAdmin"), "应校验登录业务角色");
    assert.ok(code.includes("authErrorResponse"), "应统一 auth 错误响应");
    assert.ok(code.includes("resolveDefaultWorkspaceId"), "应解析默认 workspace");
    assert.ok(code.includes("client.workspaceId !== workspaceId"), "应做 workspace 隔离");
    assert.ok(code.includes("client_not_found"), "客户不存在应 404");
    assert.ok(code.includes("!Boolean(client.favorite)"), "不传 favorite 时按当前值取反");
    assert.ok(code.includes("favorite: Boolean(updated.favorite)"), "返回 { ok, favorite }");
  });

  test("2) contacts GET/POST: 权限校验 + 姓名必填 + 写 workspace 归属", () => {
    assert.ok(existsSync(path.join(PROJECT_ROOT, CONTACTS_API)), CONTACTS_API + " 应存在");
    const code = stripComments(read(CONTACTS_API));
    assert.ok(code.includes("export async function GET"), "应有 GET");
    assert.ok(code.includes("export async function POST"), "应有 POST");
    assert.ok(code.includes("checkClientMaintainer"), "应做客户维护人权限校验");
    assert.ok(code.includes("resolveDefaultWorkspaceId"), "应解析默认 workspace");
    assert.ok(code.includes("guard.client.workspaceId !== workspaceId"), "workspace 隔离");
    assert.ok(code.includes("missing_name"), "姓名必填 400");
    assert.ok(code.includes("ownerId: g.guard.user.id"), "记录创建人");
    assert.ok(code.includes("status: 201"), "创建成功 201");
    assert.ok(code.includes("clientContact.findMany") && code.includes("clientContact.create"), "读写 ClientContact");
  });

  test("3) contacts/[contactId] PATCH/DELETE: 归属校验 + 字段白名单", () => {
    assert.ok(existsSync(path.join(PROJECT_ROOT, CONTACT_ITEM)), CONTACT_ITEM + " 应存在");
    const code = stripComments(read(CONTACT_ITEM));
    assert.ok(code.includes("export async function PATCH"), "应有 PATCH");
    assert.ok(code.includes("export async function DELETE"), "应有 DELETE");
    assert.ok(code.includes("checkClientMaintainer"), "应做客户权限校验");
    assert.ok(code.includes("guard.client.workspaceId !== workspaceId"), "workspace 隔离");
    assert.ok(code.includes("existing.clientId !== g.clientId"), "联系人必须属于该客户");
    assert.ok(code.includes("contact_not_found"), "越权/不存在应 404");
    assert.ok(code.includes("no_fields"), "空修改应 400");
    assert.ok(code.includes("clientContact.delete"), "应真删联系人");
  });

  test("4) contact-logs GET/POST: 按 contactedAt desc + 类型/内容/时间/联系人校验", () => {
    assert.ok(existsSync(path.join(PROJECT_ROOT, LOGS_API)), LOGS_API + " 应存在");
    const code = stripComments(read(LOGS_API));
    assert.ok(code.includes("export async function GET"), "应有 GET");
    assert.ok(code.includes("export async function POST"), "应有 POST");
    assert.ok(code.includes("checkClientMaintainer"), "应做客户权限校验");
    assert.ok(code.includes("resolveDefaultWorkspaceId"), "应解析默认 workspace");
    assert.ok(code.includes("guard.client.workspaceId !== workspaceId"), "workspace 隔离");
    assert.ok(code.includes("orderBy: [{ contactedAt: \"desc\" }]"), "按 contactedAt desc");
    assert.ok(code.includes("workspaceId: g.workspaceId"), "查询/写入按 workspace 隔离");
    assert.ok(code.includes("CONTACT_LOG_TYPES"), "类型白名单来自统一口径");
    assert.ok(code.includes("invalid_type"), "类型非法应 400");
    assert.ok(code.includes("missing_content"), "内容必填 400");
    assert.ok(code.includes("invalid_contacted_at"), "时间非法 400");
    assert.ok(code.includes("contact_not_found"), "关联联系人必须属于该客户");
    assert.ok(code.includes("createdById: g.guard.user.id"), "记录创建人");
    assert.ok(code.includes("status: 201"), "创建成功 201");
  });

  test("5) contact-logs/[logId] DELETE: 归属校验 + 仅创建人/维护人/admin 可删", () => {
    assert.ok(existsSync(path.join(PROJECT_ROOT, LOG_ITEM)), LOG_ITEM + " 应存在");
    const code = stripComments(read(LOG_ITEM));
    assert.ok(code.includes("export async function DELETE"), "应有 DELETE");
    assert.ok(code.includes("checkClientMaintainer"), "应做客户权限校验");
    assert.ok(code.includes("resolveDefaultWorkspaceId"), "应解析默认 workspace");
    assert.ok(code.includes("guard.client.workspaceId !== workspaceId"), "workspace 隔离");
    assert.ok(code.includes("log.clientId !== clientId || log.workspaceId !== workspaceId"), "记录必须归属客户与 workspace");
    assert.ok(code.includes("log_not_found"), "记录不存在应 404");
    assert.ok(code.includes("log.createdById === guard.user.id"), "创建人可删");
    assert.ok(code.includes("guard.client.maintainerId === guard.user.id"), "维护人可删");
    assert.ok(code.includes('guard.user.role === "admin"'), "admin 可删");
    assert.ok(code.includes("forbidden"), "其他人 403");
    assert.ok(code.includes("clientContactLog.delete"), "删除记录");
  });
});

describe("客户模块 · 列表页与筛选", () => {
  test("6) 列表页: 最近联系从 ClientContactLog 最新 contactedAt 计算 + ClientView 最近浏览", () => {
    const code = stripComments(read(LIST_PAGE));
    assert.ok(code.includes("resolveDefaultWorkspaceId"), "应走 workspace 唯一解析器");
    assert.ok(code.includes("clientContactLog.groupBy"), "应按客户聚合最新联系记录");
    assert.ok(code.includes("_max: { contactedAt: true }"), "取每个客户最新 contactedAt");
    assert.ok(code.includes("lastContactMap"), "复用纯函数生成最近联系映射");
    assert.ok(code.includes("clientView.findMany"), "应查 ClientView 最近浏览");
    assert.ok(code.includes("orderBy: { viewedAt: \"desc\" }"), "最近浏览按 viewedAt desc");
    assert.ok(code.includes("userId: me.id"), "最近浏览仅本人");
    assert.ok(code.includes("workspaceId"), "ClientView 按 workspace + 用户隔离");
    assert.ok(code.includes("getSessionFromCookiesAsync"), "从 session 取当前用户");
    assert.ok(code.includes("favorite: Boolean(c.favorite)"), "带出关注标记");
    assert.ok(code.includes("lastContactAt"), "带出最近联系时间");
    assert.ok(code.includes("<ClientsFilter"), "应渲染筛选组件");
    assert.ok(code.includes("recentViewedIds"), "传入最近浏览顺序");
    assert.ok(code.includes("<EmptyState"), "保留空态");
    assert.ok(code.includes("即将上线") && code.includes("客户拓展尚未接入数据源"), "保留客户拓展诚实占位");
  });

  test("7) 筛选组件: 快捷分类 + 多选 tag/health + 多久未联系 + 关注按钮", () => {
    const code = stripComments(read(FILTER));
    assert.ok(code.includes("我关注的客户"), "应有「我关注的客户」快捷分类");
    assert.ok(code.includes("我的最近浏览"), "应有「我的最近浏览」快捷分类");
    assert.ok(code.includes("ClientFavoriteButton"), "每行有关注切换按钮");
    assert.ok(code.includes("selectedTags") && code.includes("selectedHealths"), "客户类型/健康度多选");
    assert.ok(code.includes("type=\"checkbox\""), "多选用 checkbox");
    assert.ok(code.includes("TAG_KEYS") && code.includes("CLIENT_TAG_LABEL"), "客户类型中文名复用 CLIENT_TAG_LABEL");
    assert.ok(code.includes("HEALTH_FILTER_OPTIONS"), "健康度选项来自统一口径");
    assert.ok(code.includes("CONTACT_FILTER_OPTIONS"), "多久未联系选项来自统一口径");
    assert.ok(code.includes("matchesContactGap"), "多久未联系走统一匹配函数");
    assert.ok(code.includes("formatLastContact"), "最近联系列展示统一文案");
    assert.ok(code.includes("从未联系"), "无记录展示从未联系");
    assert.ok(code.includes("最近联系"), "应有「最近联系」列");
    assert.ok(code.includes("DataTable"), "主表使用 DataTable");
    assert.ok(code.includes("/advisor/clients/"), "公司行可指向客户详情");
  });

  test("8) 关注按钮: POST favorite API 并刷新服务端数据", () => {
    const code = stripComments(read(FAV_BTN));
    assert.ok(code.includes('"use client"'), "应为客户端组件");
    assert.ok(code.includes("/api/advisor/clients/"), "请求客户 API");
    assert.ok(code.includes("/favorite"), "请求 favorite 端点");
    assert.ok(code.includes('method: "POST"'), "应 POST");
    assert.ok(code.includes("router.refresh()"), "成功后刷新");
    assert.ok(code.includes("已关注") && code.includes("关注"), "中文按钮文案");
  });
});

describe("客户模块 · 详情页 (联系人 + 联系记录 + 最近浏览)", () => {
  test("9) 详情页: 打开时 upsert ClientView + 查联系人/联系记录 + 保留 4 tab", () => {
    const code = stripComments(read(DETAIL_PAGE));
    assert.ok(code.includes("clientView.upsert"), "打开详情应 upsert ClientView");
    assert.ok(code.includes("userId_clientId"), "按 userId + clientId 唯一键 upsert");
    assert.ok(code.includes("try {") && code.includes("} catch"), "upsert 需 try/catch 容错");
    assert.ok(code.includes("clientContact.findMany"), "查联系人");
    assert.ok(code.includes("clientContactLog.findMany"), "查联系记录");
    assert.ok(code.includes('orderBy: { contactedAt: "desc" }'), "联系记录按 contactedAt desc");
    assert.ok(code.includes("workspaceId: client.workspaceId"), "联系记录按客户 workspace 查询");
    assert.ok(code.includes("createdByName"), "联系记录带记录人姓名");
    assert.ok(code.includes("ContactsSection"), "接入联系人区块");
    assert.ok(code.includes("ContactLogsSection"), "接入联系记录区块");
    assert.ok(code.includes("ClientFavoriteButton"), "页头接入关注按钮");
    assert.ok(code.includes("ContractSection"), "保留合同区块");
    assert.ok(code.includes('key: "recommendations"') && code.includes('key: "contracts"') && code.includes('key: "invoices"') && code.includes('key: "reports"'), "保留 推荐/合同/发票/报表 4 tab");
    assert.ok(code.includes("checkClientMaintainer"), "保留原权限口径");
  });

  test("10) 联系人区块: 列表 + 新增/编辑/删除", () => {
    const code = stripComments(read(CONTACTS_SECTION));
    assert.ok(code.includes('"use client"'), "应为客户端组件");
    for (const col of ["姓名", "职位", "电话", "邮箱", "备注"]) {
      assert.ok(code.includes(col), "列表应展示: " + col);
    }
    assert.ok(code.includes("新增联系人"), "应有新增按钮");
    assert.ok(code.includes("编辑"), "应有编辑");
    assert.ok(code.includes("删除"), "应有删除");
    assert.ok(code.includes("/contacts"), "请求 contacts API");
    assert.ok(code.includes('method: form.id ? "PATCH" : "POST"'), "新增 POST / 编辑 PATCH");
    assert.ok(code.includes('method: "DELETE"'), "删除走 DELETE");
    assert.ok(code.includes("router.refresh()"), "成功后刷新");
    assert.ok(code.includes("EmptyState"), "空态");
  });

  test("11) 联系记录区块: 时间/类型/内容/记录人 + 新增 + 删除权限", () => {
    const code = stripComments(read(LOGS_SECTION));
    assert.ok(code.includes('"use client"'), "应为客户端组件");
    for (const col of ["联系时间", "类型", "内容", "记录人", "联系人"]) {
      assert.ok(code.includes(col), "列表应展示: " + col);
    }
    assert.ok(code.includes("CONTACT_LOG_TYPE_LABEL"), "类型中文名来自统一口径");
    assert.ok(code.includes("电话") || code.includes("CONTACT_LOG_TYPE_LABEL"), "类型包含中文映射");
    assert.ok(code.includes("/contact-logs"), "请求 contact-logs API");
    assert.ok(code.includes('method: "POST"'), "新增 POST");
    assert.ok(code.includes('method: "DELETE"'), "删除 DELETE");
    assert.ok(code.includes("contactId"), "支持关联联系人");
    assert.ok(code.includes('type="datetime-local"'), "联系时间可填写");
    assert.ok(code.includes("log.createdById === currentUserId"), "创建人可删");
    assert.ok(code.includes('role === "admin"'), "admin 可删");
    assert.ok(code.includes("maintainerId === currentUserId"), "维护人可删");
    assert.ok(code.includes("router.refresh()"), "成功后刷新");
  });
});

describe("客户模块 · 「多久未联系」纯函数口径", () => {
  test("12) 分档与筛选阈值: 从未联系 / >30 / >60 / >90 / >180 天", async () => {
    const mod = await loadTsModule(ACTIVITY);
    const now = new Date("2026-12-28T12:00:00.000Z");
    const ago = (days) => new Date(now.getTime() - days * 86400000);

    // 从未联系
    assert.equal(mod.daysSinceLastContact(null, now), null);
    assert.equal(mod.daysSinceLastContact(undefined, now), null);
    assert.equal(mod.daysSinceLastContact("not-a-date", now), null);
    assert.equal(mod.contactGapBucket(null, now), "never");
    assert.equal(mod.formatLastContact(null, now), "从未联系");
    assert.equal(mod.matchesContactGap(null, "never", now), true);
    assert.equal(mod.matchesContactGap(null, "gt1m", now), false);

    // 天数
    assert.equal(mod.daysSinceLastContact(ago(0), now), 0);
    assert.equal(mod.formatLastContact(ago(0), now), "今天");
    assert.equal(mod.formatLastContact(ago(5), now), "5 天前");

    // 展示分档 (按最长档位归桶)
    assert.equal(mod.contactGapBucket(ago(0), now), "recent");
    assert.equal(mod.contactGapBucket(ago(30), now), "recent");
    assert.equal(mod.contactGapBucket(ago(31), now), "gt1m");
    assert.equal(mod.contactGapBucket(ago(60), now), "gt1m");
    assert.equal(mod.contactGapBucket(ago(61), now), "gt2m");
    assert.equal(mod.contactGapBucket(ago(90), now), "gt2m");
    assert.equal(mod.contactGapBucket(ago(91), now), "gt3m");
    assert.equal(mod.contactGapBucket(ago(180), now), "gt3m");
    assert.equal(mod.contactGapBucket(ago(181), now), "gt6m");

    // 筛选: 阈值按「超过」累积
    assert.equal(mod.matchesContactGap(ago(30), "gt1m", now), false);
    assert.equal(mod.matchesContactGap(ago(31), "gt1m", now), true);
    assert.equal(mod.matchesContactGap(ago(60), "gt2m", now), false);
    assert.equal(mod.matchesContactGap(ago(61), "gt2m", now), true);
    assert.equal(mod.matchesContactGap(ago(90), "gt3m", now), false);
    assert.equal(mod.matchesContactGap(ago(91), "gt3m", now), true);
    assert.equal(mod.matchesContactGap(ago(200), "gt3m", now), true, "超 6 个月也命中超 3 个月");
    assert.equal(mod.matchesContactGap(ago(180), "gt6m", now), false);
    assert.equal(mod.matchesContactGap(ago(181), "gt6m", now), true);
    assert.equal(mod.matchesContactGap(ago(200), "never", now), false);
    assert.equal(mod.matchesContactGap(ago(200), "all", now), true);
    assert.equal(mod.matchesContactGap(null, "all", now), true);
  });

  test("13) lastContactMap: 取每个客户最新一条 contactedAt", async () => {
    const mod = await loadTsModule(ACTIVITY);
    const m = mod.lastContactMap([
      { clientId: "c1", contactedAt: "2026-10-01T00:00:00.000Z" },
      { clientId: "c1", contactedAt: "2026-12-01T00:00:00.000Z" },
      { clientId: "c2", contactedAt: "2026-11-11T08:00:00.000Z" },
      { clientId: "c2", contactedAt: "2026-09-01T08:00:00.000Z" },
      { clientId: "c3", contactedAt: null },
      { clientId: "", contactedAt: "2026-12-01T00:00:00.000Z" },
    ]);
    assert.equal(m.c1, "2026-12-01T00:00:00.000Z");
    assert.equal(m.c2, "2026-11-11T08:00:00.000Z");
    assert.ok(!("c3" in m), "无有效时间的客户不产生最近联系");
    assert.deepEqual(Object.keys(m).sort(), ["c1", "c2"]);
  });

  test("14) 统一口径常量: 筛选选项 / 联系记录类型", async () => {
    const mod = await loadTsModule(ACTIVITY);
    const labels = mod.CONTACT_FILTER_OPTIONS.map((o) => o.label);
    for (const l of ["从未联系", "超 1 个月", "超 2 个月", "超 3 个月", "超 6 个月"]) {
      assert.ok(labels.includes(l), "筛选选项缺少: " + l);
    }
    assert.deepEqual(mod.CONTACT_LOG_TYPES, ["call", "visit", "wechat", "email", "note"]);
    assert.equal(mod.CONTACT_LOG_TYPE_LABEL.call, "电话");
    assert.equal(mod.CONTACT_LOG_TYPE_LABEL.visit, "拜访");
    assert.equal(mod.CONTACT_LOG_TYPE_LABEL.wechat, "微信");
    assert.equal(mod.CONTACT_LOG_TYPE_LABEL.email, "邮件");
    assert.equal(mod.CONTACT_LOG_TYPE_LABEL.note, "备注");
    assert.equal(mod.CONTACT_GAP_LABEL.never, "从未联系");
  });
});

describe("客户模块 · 设计规范", () => {
  test("15) 新增/修改文件无内联 style / 无硬编码色值 / 无 emoji / 不引 CSS", () => {
    for (const rel of NEW_FILES) {
      const raw = read(rel);
      const code = stripComments(raw);
      assert.ok(!code.includes("style={{"), rel + " 不应使用内联 style");
      assert.ok(!/style=\{/.test(code), rel + " 不应使用内联 style 表达式");
      const hex = code.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
      assert.deepEqual(hex, [], rel + " 含硬编码色值: " + hex.join(","));
      const rgb = code.match(/\brgba?\(/g) || [];
      assert.deepEqual(rgb, [], rel + " 含硬编码 rgb/rgba");
      const emoji = code.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu) || [];
      assert.deepEqual(emoji, [], rel + " 含 emoji: " + emoji.join(""));
      assert.ok(!/import\s+["'][^"']+\.css["']/.test(code), rel + " 不应 import CSS 文件");
      assert.ok(!/linear-gradient|backdrop-filter/.test(code), rel + " 不应使用渐变/毛玻璃");
    }
  });

  test("16) 测试文件自身无硬编码色值 / emoji", () => {
    const self = readFileSync(fileURLToPath(import.meta.url), "utf8");
    assert.ok(self.length > 0, "测试文件应可读");
    const emoji = self.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu) || [];
    assert.deepEqual(emoji, [], "测试文件含 emoji");
    const hex = self.match(/#[0-9a-fA-F]{6}\b/g) || [];
    assert.deepEqual(hex, [], "测试文件含 hex 色值: " + hex.join(","));
  });
});
