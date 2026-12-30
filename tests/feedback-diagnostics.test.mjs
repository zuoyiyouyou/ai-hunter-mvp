// 问题反馈（参考 DS Bot「报告问题」）回归测试 (2026-12-30)
//
// 本文件锁:
//   1) 脱敏: 手机号 / 邮箱 / API Key / Bearer 令牌 / URL token 参数 / 用户目录 → 占位符
//   2) 诊断信息: buildDiagnosticsMarkdown 在无 window 环境下也不报错, 含表格头与最近错误段
//   3) issue URL: 指向 GitHub 新建 issue + bug.yml 模板 + 预填 title/version/what/logs;
//      超长时 inline=false 并带 PASTE_NOTE (调用方负责写剪贴板)
//   4) 页面: /settings/feedback 有「发生了什么」「诊断信息」「GitHub issue」「在 GitHub 上报告」且不会自动发送
//   5) 接入: 设置导航有「问题反馈」入口; AppShell 挂载 installErrorCapture
//   6) 规范: 新文件无硬编码色值 / emoji / 内联 style 字面量
//
// 运行: node --test tests/feedback-diagnostics.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT, loadTsModule } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");

const LIB = "src/lib/client-diagnostics.ts";
const PAGE = "src/app/settings/feedback/page.tsx";
const LAYOUT = "src/app/settings/layout.tsx";
const SHELL = "src/components/AppShell.tsx";
const CSS = "src/app/pages/settings.css";

describe("问题反馈 · 诊断信息与 GitHub issue (2026-12-30)", () => {
  test("1) 脱敏: 手机号/邮箱/密钥/令牌/token 参数/用户目录 都被替换", async () => {
    const m = await loadTsModule(LIB);
    const raw = "手机 13812345678 邮箱 a.b@example.com 家 /Users/hailong/work/x 密钥 sk-abcdef123456 Bearer abcdef123456 链接 ?token=abc123&x=1";
    const out = m.redactSensitive(raw);
    assert.ok(!out.includes("13812345678"), "手机号应隐藏");
    assert.ok(out.includes("[手机号]"), "手机号应替换为 [手机号]");
    assert.ok(!out.includes("a.b@example.com"), "邮箱应隐藏");
    assert.ok(out.includes("[邮箱]"), "邮箱应替换");
    assert.ok(!out.includes("/Users/hailong/work/x"), "用户目录应隐藏");
    assert.ok(out.includes("/Users/[用户目录]"), "用户目录应替换");
    assert.ok(!out.includes("sk-abcdef123456"), "API Key 应隐藏");
    assert.ok(!out.includes("abcdef123456"), "Bearer 令牌应隐藏");
    assert.ok(out.includes("token=[已隐藏]"), "URL token 参数应隐藏");
  });

  test("2) 诊断信息: 无 window 的 node 环境下也能生成 (表格头 + 最近错误段)", async () => {
    const m = await loadTsModule(LIB);
    const md = await m.buildDiagnosticsMarkdown("/settings/feedback");
    assert.ok(typeof md === "string" && md.includes("| | |"), "应有 markdown 表格头");
    assert.ok(md.includes("|---|---|"), "应有表格分隔行");
    assert.ok(md.includes("版本") && md.includes("运行方式") && md.includes("页面"), "应含版本/运行方式/页面字段");
    assert.ok(md.includes("/settings/feedback"), "应含传入的页面路径");
    assert.ok(md.includes("最近没有记录到错误") || md.includes("最近错误"), "应含最近错误段");
    assert.ok(!md.includes("sk-"), "诊断信息不应含密钥");
  });

  test("3) issue URL: GitHub 新建 issue + bug.yml 模板 + 预填; 超长回退 PASTE_NOTE", async () => {
    const m = await loadTsModule(LIB);
    const what = "生成报告失败\n我点了生成报告后报错";
    const short = m.buildIssueUrl({ what, diagnostics: "| | |\n|---|---|\n| 版本 | 0.8.94.0 |", version: "0.8.94.0（服务部署）" });
    assert.ok(short.url.startsWith("https://github.com/zuoyiyouyou/ai-hunter-mvp/issues/new?"), "应指向仓库新建 issue");
    assert.ok(short.url.includes("template=bug.yml"), "应带 bug.yml 模板");
    assert.ok(short.url.includes("title="), "应预填 title");
    const u = new URL(short.url);
    assert.equal(u.searchParams.get("title"), "生成报告失败", "title 应取第一行");
    assert.equal(u.searchParams.get("what"), what, "what 应预填");
    assert.equal(u.searchParams.get("version"), "0.8.94.0（服务部署）", "version 应预填");
    assert.equal(short.inline, true, "短诊断信息应内联到 URL");

    const long = m.buildIssueUrl({ what, diagnostics: "| | |\n|---|---|\n" + "x".repeat(9000), version: "0.8.94.0" });
    assert.equal(long.inline, false, "超长诊断信息应回退剪贴板模式");
    assert.ok(long.url.length <= m.ISSUE_URL_LIMIT + 200, "回退后的 URL 不应过长");
    assert.ok(long.url.includes(encodeURIComponent("复制到剪贴板")) || long.url.includes(encodeURIComponent("AI Hunter 已把完整诊断信息")), "回退 URL 应带 PASTE_NOTE");
  });

  test("4) 页面: 有填写区/诊断信息/在 GitHub 上报告/最近错误, 且不自动发送", () => {
    assert.ok(existsSync(path.join(PROJECT_ROOT, PAGE)), "应存在 /settings/feedback 页面");
    const src = read(PAGE);
    assert.ok(src.includes("发生了什么"), "应有「发生了什么」");
    assert.ok(src.includes("诊断信息"), "应有「诊断信息」");
    assert.ok(src.includes("GitHub issue") || src.includes("在 GitHub 上报告"), "应有 GitHub issue 区");
    assert.ok(src.includes("在 GitHub 上报告"), "应有「在 GitHub 上报告」按钮");
    assert.ok(src.includes("最近错误"), "应有最近错误列表");
    assert.ok(src.includes("buildDiagnosticsMarkdown"), "应调 buildDiagnosticsMarkdown");
    assert.ok(src.includes("buildIssueUrl"), "应调 buildIssueUrl");
    assert.ok(src.includes("copyText"), "应支持复制诊断信息");
    assert.ok(!src.includes('method: "POST"'), "页面自身不发 POST");
    assert.ok(src.includes("window.open("), "点按钮才打开 GitHub (window.open)");
  });

  test("5) 接入: 设置导航 + AppShell 错误采集 + 样式 + 规则", () => {
    const layout = read(LAYOUT);
    assert.ok(layout.includes('href: "/settings/feedback"'), "设置导航应加入问题反馈入口");
    assert.ok(layout.includes('label: "问题反馈"'), "入口文案应为问题反馈");
    const shell = read(SHELL);
    assert.ok(shell.includes("installErrorCapture()"), "AppShell 应挂载 installErrorCapture");
    const lib = read(LIB);
    assert.ok(lib.includes('addEventListener("error"'), "应监听 window error");
    assert.ok(lib.includes('addEventListener("unhandledrejection"'), "应监听 unhandledrejection");
    assert.ok(lib.includes("MAX_CLIENT_ERRORS"), "应有错误条数上限");
    const css = read(CSS);
    assert.ok(css.includes(".fb-pre"), "应有诊断信息 <pre> 样式");
    for (const rel of [LIB, PAGE]) {
      const src = read(rel);
      assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(src), `${rel} 不应硬编码色值`);
      assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(src), `${rel} 不应含 emoji`);
      assert.ok(!src.includes("style={{"), `${rel} 不应有内联 style 字面量`);
    }
  });
});
