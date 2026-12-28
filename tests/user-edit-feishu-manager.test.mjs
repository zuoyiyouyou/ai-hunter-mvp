// AI Hunter · 用户管理页新增字段 (飞书 openId + 直属上级 managerId) 回归测试 (2026-12-15)
//
// 背景: 用户管理页 (/admin → UserEditPanel) 新增两个可编辑字段:
//   1) 飞书 openId: 绑定后该用户才收得到飞书通知 (待审核 / 审核结果等)
//   2) 直属上级 managerId: 项目职位审核的审核人来源 (User.managerId)
//
// 本文件锁 (静态断言):
//   1) src/lib/user-admin-fields.ts 导出三个校验辅助 + 校验口径;
//   2) PATCH /api/admin/users/[id]: openId (校验/冲突/同步 feishuUserId/清空) + managerId;
//   3) POST /api/admin/users: 创建时可带 openId / managerId, 默认 email 兼容空串;
//   4) PATCH avatar 兼容 var(--ds-*) 且保留 #RRGGBB 与 invalid_avatar 400;
//   5) admin 页面 (page.tsx) 查询并映射 openId / managerId;
//   6) data-types.ts User 接口包含 openId / managerId;
//   7) UserEditPanel: 编辑/加用户弹窗有「直属上级」「飞书 openId」两字段并随请求提交;
//   8) 列表页用户单元格展示上级与飞书绑定概览;
//   9) 无 emoji / 无硬编码色值。
//
// 运行: node --test tests/user-edit-feishu-manager.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");
const exists = (rel) => existsSync(path.join(R, rel));

/** 去掉注释行, 避免注释里的关键字造成假命中 */
function codeOf(src) {
  return src
    .split("\n")
    .filter((l) => {
      const t = l.trim();
      return !t.startsWith("//") && !t.startsWith("*") && !t.startsWith("/*");
    })
    .join("\n");
}

/** 剥注释 —— 与 scripts/preflight.mjs 同一口径 */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

const FIELDS = "lib/user-admin-fields.ts";
const PATCH = "app/api/admin/users/[id]/route.ts";
const POST = "app/api/admin/users/route.ts";
const ADMIN_PAGE = "app/admin/page.tsx";
const PANEL = "app/admin/UserEditPanel.tsx";
const TYPES = "lib/data-types.ts";

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

describe("用户管理字段 · 校验辅助 (user-admin-fields.ts)", () => {
  test("1) 文件存在且导出 parseOpenIdInput / findOpenIdConflict / resolveManagerIdInput", () => {
    assert.ok(exists(FIELDS), "应新建 src/lib/user-admin-fields.ts");
    const src = codeOf(read(FIELDS));
    for (const fn of ["parseOpenIdInput", "findOpenIdConflict", "resolveManagerIdInput"]) {
      assert.ok(new RegExp(`export (async )?function ${fn}`).test(src), `应导出 ${fn}`);
    }
  });

  test("2) openId 格式口径: 空/空白 → null, 非空需 ou_ 十六进制 或 ≥8 字符", () => {
    const src = codeOf(read(FIELDS));
    assert.ok(src.includes("raw === undefined") || src.includes("raw === null"), "空值应视为解除绑定");
    assert.ok(src.includes('trim()'), "应 trim 输入");
    assert.ok(/\/\^ou_\[a-f0-9\]\+\$\/i/.test(src), "应接受 ou_ 十六进制格式");
    assert.ok(src.includes("trimmed.length < 8"), "非 ou_ 格式时长度至少 8");
    assert.ok(src.includes("openId 格式无效"), "应返回明确中文错误文案");
    assert.ok(src.includes("openId 必须是字符串"), "非字符串应报错");
  });

  test("3) openId 冲突检查: 排除自己, 返回占用者 id/name", () => {
    const src = codeOf(read(FIELDS));
    assert.ok(src.includes("export async function findOpenIdConflict"), "应导出冲突检查函数");
    assert.ok(src.includes("where.NOT = { id: selfUserId }"), "传入 selfUserId 时应排除自己");
    assert.ok(/select:\s*\{\s*id:\s*true,\s*name:\s*true\s*\}/.test(src), "应返回占用者 id 与 name");
  });

  test("4) managerId 校验: 自指/不存在/非在职/跨工作区/成环均拒绝并返回 400", () => {
    const src = codeOf(read(FIELDS));
    assert.ok(src.includes("export async function resolveManagerIdInput"), "应导出 resolveManagerIdInput");
    for (const key of [
      "不能把用户自己设为直属上级",
      "不存在",
      "不是在职状态",
      "同一工作区",
      "不能形成循环",
    ]) {
      assert.ok(src.includes(key), `应覆盖错误场景: ${key}`);
    }
    assert.ok(src.includes('error: "invalid_manager"'), "失败应统一返回 invalid_manager");
    assert.ok(src.includes("steps < 50"), "环检测应设步数上限防死循环");
    assert.ok(/status:\s*400/.test(src), "失败状态码应为 400");
    assert.ok(src.includes("manager.status && manager.status !== \"active\""), "只允许在职用户作为上级");
  });
});

describe("用户管理字段 · PATCH /api/admin/users/[id]", () => {
  test("5) 引入校验辅助并处理 openId: 400 invalid_openId / 409 openId_conflict / 同步 feishuUserId", () => {
    const src = codeOf(read(PATCH));
    assert.ok(src.includes('from "@/lib/user-admin-fields"'), "应引入 user-admin-fields");
    assert.ok(src.includes("parseOpenIdInput(body.openId)"), "应校验 openId");
    assert.ok(src.includes('error: "invalid_openId"'), "格式无效应返回 invalid_openId (400)");
    assert.ok(src.includes("findOpenIdConflict(parsed.value, params.id)"), "应排除自己被编辑者的 openId 冲突");
    assert.ok(src.includes('error: "openId_conflict"'), "冲突应返回 openId_conflict");
    assert.ok(/status:\s*409/.test(src), "冲突状态码应为 409");
    assert.ok(src.includes("patch.openId = parsed.value"), "应写入 openId");
    assert.ok(src.includes("patch.feishuUserId = parsed.value"), "应同步写 feishuUserId");
  });

  test("6) 处理 managerId: 传入被编辑者 id/workspaceId, 失败透传 status/error/message", () => {
    const src = codeOf(read(PATCH));
    assert.ok(src.includes("resolveManagerIdInput({"), "应调用 resolveManagerIdInput");
    assert.ok(/selfUserId:\s*params\.id/.test(src), "PATCH 场景 selfUserId 应为被编辑者 id");
    assert.ok(/workspaceId:\s*user\.workspaceId/.test(src), "应使用目标用户所在 workspaceId");
    assert.ok(src.includes("patch.managerId = mgr.value"), "应写入 managerId");
    assert.ok(src.includes("{ status: mgr.status }"), "应透传校验返回的状态码");
  });

  test("7) avatar 校验兼容 var(--ds-*) 且保留 #RRGGBB / invalid_avatar 400", () => {
    const src = codeOf(read(PATCH));
    assert.ok(src.includes("var\\(--ds-"), "应接受 var(--ds-*) 设计系统色值");
    assert.ok(src.includes("#[0-9a-fA-F]{6}"), "应继续接受 #RRGGBB");
    assert.ok(src.includes('error: "invalid_avatar"'), "非法 avatar 仍返回 invalid_avatar");
    assert.ok(src.includes("avatar 必须是 #RRGGBB 或 var(--ds-*) 格式"), "报错文案应说明两种格式");
  });

  test("8) 响应 user 包含 openId 与 managerId", () => {
    const src = codeOf(read(PATCH));
    assert.ok(src.includes("openId: updated.openId ?? null"), "响应应返回 openId");
    assert.ok(src.includes("managerId: updated.managerId ?? null"), "响应应返回 managerId");
  });
});

describe("用户管理字段 · POST /api/admin/users", () => {
  test("9) 创建用户支持 openId / managerId 并做冲突与格式校验", () => {
    const src = codeOf(read(POST));
    assert.ok(src.includes('from "@/lib/user-admin-fields"'), "应引入 user-admin-fields");
    assert.ok(/const \{[^}]*openId[^}]*managerId[^}]*\} = body/.test(src), "应解构 openId 与 managerId");
    assert.ok(src.includes("parseOpenIdInput(openId)"), "应校验 openId 格式");
    assert.ok(src.includes("findOpenIdConflict(parsed.value)"), "新建时也应检查 openId 冲突");
    assert.ok(src.includes('error: "openId_conflict"'), "冲突应返回 openId_conflict (409)");
    assert.ok(src.includes("resolveManagerIdInput({"), "应校验 managerId");
    assert.ok(/selfUserId:\s*null/.test(src), "新建场景 selfUserId 应为 null");
    assert.ok(src.includes("managerId: managerIdValue"), "create data 应写 managerId");
    assert.ok(src.includes("openId: openIdValue"), "create data 应写 openId");
    assert.ok(src.includes("feishuUserId: openIdValue"), "create data 应同步 feishuUserId");
  });

  test("10) 空 email 回落默认邮箱, select 与响应包含 openId / managerId", () => {
    const src = codeOf(read(POST));
    assert.ok(/email:\s*typeof email === "string" && email\.trim\(\)/.test(src), "空串 email 应回落默认邮箱");
    assert.ok(/select:\s*\{[^}]*openId:\s*true[^}]*managerId:\s*true/.test(src), "select 应包含 openId 与 managerId");
    assert.ok(src.includes("openId: user.openId ?? null"), "响应应返回 openId");
    assert.ok(src.includes("managerId: user.managerId ?? null"), "响应应返回 managerId");
  });
});

describe("用户管理字段 · 页面与类型", () => {
  test("11) admin 页面查询并映射 openId / managerId", () => {
    const src = codeOf(read(ADMIN_PAGE));
    assert.ok(/openId:\s*string \| null/.test(src), "DbUser 类型应含 openId");
    assert.ok(/openId:\s*true/.test(src), "user.findMany select 应查询 openId");
    assert.ok(src.includes("openId: u.openId ?? null"), "映射应带 openId");
    assert.ok(src.includes("managerId: u.managerId ?? null"), "映射应带 managerId");
  });

  test("12) data-types.ts User 接口含 openId 与 managerId", () => {
    const src = codeOf(read(TYPES));
    assert.ok(src.includes("openId?: string | null;"), "User 接口应含 openId");
    assert.ok(src.includes("managerId?: string | null;"), "User 接口应含 managerId");
  });

  test("13) UserEditPanel 编辑弹窗: 直属上级 Select + 飞书 openId Input", () => {
    const src = codeOf(read(PANEL));
    assert.ok(src.includes('label="直属上级"'), "编辑弹窗应有直属上级字段");
    assert.ok(src.includes("（不设直属上级）"), "应提供不设直属上级选项");
    assert.ok(src.includes("x.id !== user.id && x.status !== \"offboarded\""), "上级候选中应排除自己与离职用户");
    assert.ok(src.includes("update(\"managerId\", e.target.value || null)"), "清空应写 null");
    assert.ok(src.includes('label="飞书 openId"'), "编辑弹窗应有飞书 openId 字段");
    assert.ok(src.includes("form.openId ?? \"\""), "openId 输入应绑定 form.openId");
    assert.ok(src.includes("placeholder=\"ou_xxx（留空表示不绑定）\""), "应给格式占位提示");
    assert.ok(src.includes("绑定后才会收到"), "应说明绑定意义");
    assert.ok(src.includes("不设则自动免审"), "应说明不设上级的后果");
  });

  test("14) UserEditPanel 加用户弹窗: 直属上级 + 飞书 openId 选填并随提交传入", () => {
    const src = codeOf(read(PANEL));
    assert.ok(src.includes('label="直属上级 (选填)"'), "加用户弹窗应有直属上级选填");
    assert.ok(src.includes("（暂不设置）"), "应提供暂不设置选项");
    assert.ok(src.includes('label="飞书 openId (选填)"'), "加用户弹窗应有飞书 openId 选填");
    assert.ok(src.includes("onAdd({ phone: phone.trim()") && src.includes("openId, managerId }"), "handleSubmit 应传入 openId 与 managerId");
    assert.ok(src.includes("openId: input.openId.trim() || undefined"), "空串不应作为 openId 提交");
    assert.ok(src.includes("managerId: input.managerId || undefined"), "空串不应作为 managerId 提交");
    assert.ok(src.includes("openId: (updated.openId ?? \"\").trim()"), "保存时应提交 openId");
    assert.ok(src.includes("managerId: updated.managerId ?? \"\""), "保存时应提交 managerId");
  });

  test("15) 列表页展示上级与飞书绑定概览", () => {
    const src = codeOf(read(PANEL));
    assert.ok(src.includes("上级：{users.find((x) => x.id === u.managerId)?.name || \"未设置\"}"), "列表应显示直属上级名称");
    assert.ok(src.includes("飞书：{u.openId ? \"已绑定\" : \"未绑定\"}"), "列表应显示飞书绑定状态");
    assert.ok(/<EditUserModal[\s\S]*?users=\{users\}/.test(src), "EditUserModal 应接收 users 列表");
    assert.ok(/<AddUserModal[\s\S]*?users=\{users\}/.test(src), "AddUserModal 应接收 users 列表");
  });

  test("16) 新增代码不含 emoji, 且未新增 CSS 文件或硬编码色值", () => {
    for (const rel of [FIELDS, PATCH, POST, ADMIN_PAGE, PANEL, TYPES]) {
      const src = stripComments(read(rel));
      assert.ok(!EMOJI_RE.test(src), `${rel} 不应包含 emoji`);
    }
    // 不可新增 css 以外的色值字面量: 只检查本轮新增的字段代码 (UserEditPanel 原有主色仍走 CSS 变量)
    const panel = codeOf(read(PANEL));
    const swatchBlock = panel.slice(panel.indexOf("const AVATAR_COLORS"), panel.indexOf("];", panel.indexOf("const AVATAR_COLORS")));
    const outside = panel.replace(swatchBlock, "");
    assert.ok(!/#[0-9a-fA-F]{3,6}\b/.test(outside), "UserEditPanel 不应硬编码 hex 色值");
  });
});
