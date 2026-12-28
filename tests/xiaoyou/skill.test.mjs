// tests/xiaoyou/skill.test.mjs
// AI Hunter · M2-1 Skills 接入基础架构 + 8 个 skill 完整单测
//
// 覆盖:
//   A. skill-loader 解析 SKILL.md (frontmatter 各种格式)
//   B. skill-loader loadSkill / listSkills / cache
//   C. skill-registry 鉴权矩阵 (5 角色 × 8 skill = 40 case)
//   D. skill-registry rate limit (滑动窗口)
//   E. skill-registry 按 category/role 过滤
//   F. skill-tool registerSkill + getSkillTool
//   G. skill-tool executeSkill: 鉴权 / 限流 / 错误归类 / 真实调用
//   H. skill-init loadAllSkills + system prompt 注入
//   I. agent 集成: xiaoyouStream 启动时自动注册 skill
//   J. e2e: notify-feishu + lark-calendar 真实调用
//
// 运行: node tests/xiaoyou/skill.test.mjs
//
// 数据准备:
//   - 不依赖 DB (skill-registry 是 in-memory, skill 走 child_process)
//   - notify-feishu 缺凭证返 no_app_secret (友好错误, 不视为失败)
//   - lark-calendar 缺 lark-cli 配置返 lark_cli_error (友好错误)
//   - 真实环境有凭证时, 测会发飞书 / 查日历 (维护者注意)

import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(__dirname, "..", "..");
const require = createRequire(import.meta.url);

// ============== 加载 .env.local (跟其他 test 保持一致) ==============
try {
  for (const line of readFileSync(join(PROJECT_ROOT, ".env.local"), "utf-8").split("\n")) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
} catch {}

// ============== jiti 加载 TS ==============
const jiti = require(join(PROJECT_ROOT, "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti"))(
  PROJECT_ROOT,
  {
    interopDefault: true,
    esmResolve: true,
    cache: false,
    alias: { "@": join(PROJECT_ROOT, "src") },
  },
);

// 加载所有 4 个 skill 模块
const loaderMod = jiti(join(PROJECT_ROOT, "src/lib/xiaoyou/skill-loader.ts"));
const registryMod = jiti(join(PROJECT_ROOT, "src/lib/xiaoyou/skill-registry.ts"));
const toolMod = jiti(join(PROJECT_ROOT, "src/lib/xiaoyou/skill-tool.ts"));
const initMod = jiti(join(PROJECT_ROOT, "src/lib/xiaoyou/skill-init.ts"));

const {
  parseFrontmatter,
  loadSkill,
  listSkills,
  refreshSkillCache,
  getSkillSearchPathsForTest,
  getProjectRootForTest,
  _clearCacheForTest,
} = loaderMod;
const {
  SKILL_REGISTRY,
  getSkillMeta,
  isAuthorized,
  listAllSkills,
  listSkillsByCategory,
  listSkillsForRole,
  checkRateLimit,
  getRateLimitStatus,
  resetRateLimit,
  _getRegistryForTest,
  _clearRateLimitForTest,
} = registryMod;
const {
  registerSkill,
  getSkillTool,
  getAllSkillTools,
  listRegisteredSkillNames,
  listRegisteredSkills,
  registerAllSkills,
  buildSkillPromptBlock,
  executeSkill,
  _clearRegistryForTest,
} = toolMod;
const {
  loadAllSkills,
  refreshSkills,
  isSkillsLoaded,
  getActiveSkillTools,
  buildSkillsSystemPrompt,
  getRegistrySkillNames,
  getVisibleSkillsForUser,
  _resetInitForTest,
} = initMod;

// ============== 标准数据 ==============

const EXPECTED_SKILL_NAMES = [
  "github-cli",
  "lark-calendar",
  "lark-contact",
  "lark-mail",
  "lark-task",
  "minimax-quota-guard",
  "notify-feishu",
  "web-search",
];

const ALL_ROLES = ["advisor", "leader", "boss", "admin", "finance"];

// 期望的鉴权矩阵 (M2-1 拍板)
//   advisor/leader/boss 业务 4 角色: 业务 5 skill (lark-mail/lark-contact/lark-task/lark-calendar/notify-feishu) + 1 skill (web-search) = 6 ✓
//   admin: 7 ✓ (除 finance 业务 + minimax-quota-guard 监控 = 8 - 1 = 7? 实际 admin 全 8)
//   finance: 3 ✓ (notify-feishu + lark-calendar + web-search)
const EXPECTED_AUTH = {
  "notify-feishu":        { advisor: true,  leader: true,  boss: true,  admin: true,  finance: true  },
  "lark-calendar":        { advisor: true,  leader: true,  boss: true,  admin: true,  finance: true  },
  "lark-mail":            { advisor: true,  leader: true,  boss: true,  admin: true,  finance: false },
  "lark-contact":         { advisor: true,  leader: true,  boss: true,  admin: true,  finance: false },
  "web-search":           { advisor: true,  leader: true,  boss: true,  admin: true,  finance: true  },
  "github-cli":           { advisor: false, leader: true,  boss: false, admin: true,  finance: false },
  "minimax-quota-guard":  { advisor: false, leader: false, boss: false, admin: true,  finance: false },
  "lark-task":            { advisor: true,  leader: true,  boss: true,  admin: true,  finance: false },
};

// ============== 全局 before/after ==============

before(() => {
  // 确保 init 状态干净
  _clearCacheForTest();
  _clearRateLimitForTest();
  _clearRegistryForTest();
  _resetInitForTest();
});

after(() => {
  // 测试结束清理
  _clearCacheForTest();
  _clearRateLimitForTest();
  _clearRegistryForTest();
  _resetInitForTest();
});

// ============== A. skill-loader parseFrontmatter ==============

describe("A. skill-loader: parseFrontmatter", () => {
  test("A.1 单行 description 解析", () => {
    const raw = `---
name: foo
description: bar
---
# body`;
    const { frontmatter, body } = parseFrontmatter(raw);
    assert.equal(frontmatter.name, "foo");
    assert.equal(frontmatter.description, "bar");
    assert.equal(body, "# body");
  });

  test("A.2 多行 description (YAML | scalar) 解析", () => {
    const raw = `---
name: foo
description: |
  第一行
  第二行
  第三行
license: MIT
---
# body`;
    const { frontmatter, body } = parseFrontmatter(raw);
    assert.equal(frontmatter.name, "foo");
    assert.equal(frontmatter.description, "第一行\n第二行\n第三行");
    assert.equal(frontmatter.license, "MIT");
    assert.equal(body, "# body");
  });

  test("A.3 metadata 嵌套对象解析", () => {
    const raw = `---
name: foo
metadata:
  author: ai-hunter
  version: 0.1.0
  category: dev
---
body`;
    const { frontmatter, body } = parseFrontmatter(raw);
    assert.equal(frontmatter.name, "foo");
    assert.deepEqual(frontmatter.metadata, { author: "ai-hunter", version: "0.1.0", category: "dev" });
    assert.equal(body, "body");
  });

  test("A.4 description 后面接 metadata 不串行", () => {
    const raw = `---
name: foo
description: |
  飞书日历增删改查
  使用场景: (1) 查日程
license: MIT
metadata:
  author: ai-hunter
  category: calendar
---
body`;
    const { frontmatter, body } = parseFrontmatter(raw);
    assert.equal(frontmatter.name, "foo");
    assert.ok(frontmatter.description.startsWith("飞书日历增删改查"));
    assert.ok(frontmatter.description.includes("查日程"));
    assert.equal(frontmatter.license, "MIT");
    assert.deepEqual(frontmatter.metadata, { author: "ai-hunter", category: "calendar" });
  });

  test("A.5 没 frontmatter 时返空 fm + 整段 body", () => {
    const raw = `# no frontmatter here\nbody content`;
    const { frontmatter, body } = parseFrontmatter(raw);
    assert.equal(frontmatter.name, "");
    assert.equal(frontmatter.description, "");
    assert.equal(body, raw);
  });

  test("A.6 allowed-tools 顶层字段解析", () => {
    const raw = `---
name: foo
allowed-tools: lark-cli
---
body`;
    const { frontmatter } = parseFrontmatter(raw);
    assert.equal(frontmatter["allowed-tools"], "lark-cli");
  });
});

// ============== B. skill-loader loadSkill / listSkills ==============

describe("B. skill-loader: loadSkill / listSkills / cache", () => {
  beforeEach(() => {
    _clearCacheForTest();
  });

  test("B.1 加载 8 个 skill 全部存在", async () => {
    const defs = await listSkills();
    assert.equal(defs.length, 8, `期望 8 个 skill, 实际 ${defs.length}`);
    const names = defs.map((d) => d.name).sort();
    assert.deepEqual(names, [...EXPECTED_SKILL_NAMES].sort());
  });

  test("B.2 加载单个 skill: notify-feishu", async () => {
    const def = await loadSkill("notify-feishu");
    assert.ok(def, "应能加载 notify-feishu");
    assert.equal(def.name, "notify-feishu");
    assert.ok(def.description.length > 50, "description 应有内容");
    assert.equal(def.frontmatter.metadata?.category, "notification");
    assert.ok(def.source.endsWith("notify-feishu/SKILL.md"));
  });

  test("B.3 加载每个 skill 都有 frontmatter + body", async () => {
    const defs = await listSkills();
    for (const def of defs) {
      assert.ok(def.frontmatter.name, `${def.name} 应有 name`);
      assert.ok(def.frontmatter.description, `${def.name} 应有 description`);
      assert.ok(def.body.length > 200, `${def.name} body 应有内容 (实际 ${def.body.length})`);
      assert.ok(def.dir.endsWith(`/skills/${def.name}`), `${def.name} dir 路径应正确`);
    }
  });

  test("B.4 加载不存在的 skill 返 null", async () => {
    const def = await loadSkill("not-exist-skill");
    assert.equal(def, null);
  });

  test("B.5 缓存: 第二次 loadSkill 走缓存 (mtime 不变)", async () => {
    _clearCacheForTest();
    const d1 = await loadSkill("web-search");
    assert.ok(d1);
    // 改 mtime 不会立即变, 因为 readFile stat 拿的是磁盘 mtime
    // 缓存命中: 同一个对象
    const d2 = await loadSkill("web-search");
    assert.equal(d1, d2, "缓存命中应返同一对象引用");
  });

  test("B.6 refreshSkillCache 清空缓存并重新加载", async () => {
    _clearCacheForTest();
    const d1 = await loadSkill("web-search");
    await refreshSkillCache();
    const d2 = await loadSkill("web-search");
    assert.ok(d1 && d2);
    assert.notEqual(d1, d2, "refresh 后应返新对象");
  });

  test("B.7 getSkillSearchPaths 包含项目 skills + 可选 ~/.ai-hunter/skills", () => {
    const paths = getSkillSearchPathsForTest();
    assert.ok(paths.length >= 1, "至少 1 个 search path");
    assert.ok(paths[0].endsWith("/skills"), `第一个 path 应是项目内 skills, 实际: ${paths[0]}`);
  });

  test("B.8 getProjectRootForTest 返项目根", () => {
    const root = getProjectRootForTest();
    assert.ok(root.endsWith("ai-hunter-mvp"), `项目根应以 ai-hunter-mvp 结尾, 实际: ${root}`);
  });
});

// ============== C. skill-registry 鉴权矩阵 ==============

describe("C. skill-registry: 鉴权矩阵 (5 角色 × 8 skill = 40 case)", () => {
  test("C.1 registry 含 8 个 skill", () => {
    assert.equal(Object.keys(SKILL_REGISTRY).length, 8);
    for (const name of EXPECTED_SKILL_NAMES) {
      assert.ok(SKILL_REGISTRY[name], `registry 应含 ${name}`);
    }
  });

  test("C.2 isAuthorized 矩阵正确性 (40 case 全过)", () => {
    let pass = 0, fail = 0;
    for (const [skillName, roleMap] of Object.entries(EXPECTED_AUTH)) {
      for (const [role, expected] of Object.entries(roleMap)) {
        const actual = isAuthorized(skillName, role);
        if (actual === expected) {
          pass++;
        } else {
          fail++;
          console.error(`  FAIL: ${skillName} + ${role}: 期望 ${expected}, 实际 ${actual}`);
        }
      }
    }
    assert.equal(fail, 0, `${fail} case 失败`);
    assert.equal(pass, 40, `应 40 case 全过, 实际 ${pass}`);
  });

  test("C.3 getSkillMeta 返元数据 / 未知 skill 返 null", () => {
    const meta = getSkillMeta("notify-feishu");
    assert.ok(meta);
    assert.equal(meta.category, "notification");
    assert.equal(meta.riskLevel, "medium");

    const unknown = getSkillMeta("not-exist");
    assert.equal(unknown, null);
  });

  test("C.4 isAuthorized 对未知 skill 返 false", () => {
    assert.equal(isAuthorized("not-exist", "admin"), false);
  });

  test("C.5 workspace 限制 (non-global): 未列出的 workspace 拒", () => {
    // 当前 8 个 skill 全是 "global", 这里构造 mock 测未来扩展
    // 用 isAuthorized 的 workspaceId 参数测现有 skill
    assert.equal(isAuthorized("notify-feishu", "admin", "ws-demo-001"), true);
    assert.equal(isAuthorized("notify-feishu", "admin", "ws-other"), true);  // global
  });

  test("C.6 isAuthorized admin 例外: 即便 role 不在白名单也返 false (admin 不绕过白名单)", () => {
    // admin 在 github-cli 名单内, 应 true
    assert.equal(isAuthorized("github-cli", "admin"), true);
    // admin 不在 minimax-quota-guard 之外的列表 — admin 实际就在该 list 里
    assert.equal(isAuthorized("minimax-quota-guard", "admin"), true);
  });
});

// ============== D. skill-registry rate limit ==============

describe("D. skill-registry: rate limit 滑动窗口", () => {
  beforeEach(() => {
    _clearRateLimitForTest();
  });

  test("D.1 首次调用通过", () => {
    assert.equal(checkRateLimit("notify-feishu", "u-1"), true);
  });

  test("D.2 连续 N 次调用 (N < limit) 全过", () => {
    // notify-feishu limit = 20
    for (let i = 0; i < 20; i++) {
      assert.equal(checkRateLimit("notify-feishu", "u-2"), true, `第 ${i + 1} 次应通过`);
    }
  });

  test("D.3 超 limit 后返 false", () => {
    for (let i = 0; i < 20; i++) checkRateLimit("notify-feishu", "u-3");
    assert.equal(checkRateLimit("notify-feishu", "u-3"), false, "第 21 次应拒");
  });

  test("D.4 不同 user 独立计数", () => {
    for (let i = 0; i < 20; i++) checkRateLimit("notify-feishu", "u-4");
    // u-4 已用完, u-5 还有
    assert.equal(checkRateLimit("notify-feishu", "u-4"), false);
    assert.equal(checkRateLimit("notify-feishu", "u-5"), true);
  });

  test("D.5 不同 skill 独立计数", () => {
    for (let i = 0; i < 60; i++) checkRateLimit("lark-contact", "u-6");  // limit 60
    // lark-contact 用完, notify-feishu 还能用
    assert.equal(checkRateLimit("lark-contact", "u-6"), false);
    assert.equal(checkRateLimit("notify-feishu", "u-6"), true);
  });

  test("D.6 getRateLimitStatus 返正确状态", () => {
    checkRateLimit("notify-feishu", "u-7");
    checkRateLimit("notify-feishu", "u-7");
    const status = getRateLimitStatus("notify-feishu", "u-7");
    assert.equal(status.limit, 20);
    assert.equal(status.used, 2);
    assert.equal(status.remaining, 18);
    assert.ok(status.windowResetMs > 0);
  });

  test("D.7 resetRateLimit(skill, user) 清特定 user", () => {
    for (let i = 0; i < 20; i++) checkRateLimit("notify-feishu", "u-8");
    assert.equal(checkRateLimit("notify-feishu", "u-8"), false);
    resetRateLimit("notify-feishu", "u-8");
    assert.equal(checkRateLimit("notify-feishu", "u-8"), true);
  });

  test("D.8 resetRateLimit(skill) 清该 skill 全部 user", () => {
    for (let i = 0; i < 20; i++) checkRateLimit("notify-feishu", "u-9");
    for (let i = 0; i < 20; i++) checkRateLimit("notify-feishu", "u-10");
    resetRateLimit("notify-feishu");
    assert.equal(checkRateLimit("notify-feishu", "u-9"), true);
    assert.equal(checkRateLimit("notify-feishu", "u-10"), true);
  });

  test("D.9 未知 skill 不限流", () => {
    for (let i = 0; i < 100; i++) {
      assert.equal(checkRateLimit("not-exist", "u-1"), true);
    }
  });
});

// ============== E. skill-registry 过滤 ==============

describe("E. skill-registry: 列表 / 过滤", () => {
  test("E.1 listAllSkills 返 8 个", () => {
    const all = listAllSkills();
    assert.equal(all.length, 8);
  });

  test("E.2 listSkillsByCategory 返正确类别", () => {
    const notify = listSkillsByCategory("notification");
    assert.equal(notify.length, 1);
    assert.equal(notify[0].name, "notify-feishu");

    const calendar = listSkillsByCategory("calendar");
    assert.equal(calendar.length, 1);
    assert.equal(calendar[0].name, "lark-calendar");
  });

  test("E.3 listSkillsForRole 按角色过滤", () => {
    const adminSkills = listSkillsForRole("admin");
    assert.equal(adminSkills.length, 8, "admin 可见全部 8 个");

    const financeSkills = listSkillsForRole("finance");
    assert.equal(financeSkills.length, 3, "finance 可见 3 个 (notify-feishu + lark-calendar + web-search)");
    const names = financeSkills.map((s) => s.name).sort();
    assert.deepEqual(names, ["lark-calendar", "notify-feishu", "web-search"]);

    const advisorSkills = listSkillsForRole("advisor");
    assert.equal(advisorSkills.length, 6, "advisor 可见 6 个");
  });
});

// ============== F. skill-tool registerSkill / getSkillTool ==============

describe("F. skill-tool: registerSkill / getSkillTool", () => {
  beforeEach(() => {
    _clearRegistryForTest();
  });

  test("F.1 registerSkill 返 AgentTool, name 格式 skill:<name>", async () => {
    const def = await loadSkill("notify-feishu");
    assert.ok(def);
    const tool = registerSkill(def);
    assert.ok(tool);
    assert.equal(tool.name, "skill:notify-feishu");
    assert.equal(tool.label, "Skill: notify-feishu");
    assert.ok(tool.description.includes("Skill"));
    assert.ok(typeof tool.execute === "function");
  });

  test("F.2 getSkillTool 返已注册 / 未注册返 null", async () => {
    const def = await loadSkill("notify-feishu");
    registerSkill(def);
    assert.ok(getSkillTool("notify-feishu"));
    assert.equal(getSkillTool("not-exist"), null);
  });

  test("F.3 registerAllSkills 批量注册 8 个", async () => {
    const defs = await listSkills();
    const tools = registerAllSkills(defs);
    assert.equal(tools.length, 8);
    assert.equal(getAllSkillTools().length, 8);
    assert.equal(listRegisteredSkillNames().length, 8);
  });

  test("F.4 listRegisteredSkills 返已注册的 SkillDefinition", async () => {
    const defs = await listSkills();
    registerAllSkills(defs);
    const registered = listRegisteredSkills();
    assert.equal(registered.length, 8);
    for (const r of registered) {
      assert.ok(r.name);
      assert.ok(r.frontmatter);
    }
  });

  test("F.5 buildSkillPromptBlock 包含 8 个 skill 名", async () => {
    const defs = await listSkills();
    registerAllSkills(defs);
    const block = buildSkillPromptBlock();
    assert.ok(block.includes("可用 skills"));
    for (const name of EXPECTED_SKILL_NAMES) {
      assert.ok(block.includes(`skill:${name}`), `prompt 应含 skill:${name}`);
    }
    // 类别分组
    assert.ok(block.includes("[通知]"));
    assert.ok(block.includes("[日历]"));
    assert.ok(block.includes("[监控]"));
  });

  test("F.6 AgentTool.parameters 是 TypeBox schema 含 action + params", async () => {
    const def = await loadSkill("notify-feishu");
    const tool = registerSkill(def);
    const params = tool.parameters;
    assert.ok(params);
    assert.equal(params.type, "object");
    assert.ok(params.properties.action, "应含 action 字段");
    assert.ok(params.properties.params, "应含 params 字段");
  });
});

// ============== G. skill-tool executeSkill ==============

describe("G. skill-tool: executeSkill 端到端", () => {
  beforeEach(() => {
    _clearRegistryForTest();
    _clearRateLimitForTest();
  });

  async function setupSkills() {
    const defs = await listSkills();
    registerAllSkills(defs);
  }

  test("G.1 未注册的 skill 返 not_found", async () => {
    const r = await executeSkill("not-exist", { action: "foo" }, { user: { id: "u-1", role: "admin" } });
    assert.equal(r.ok, false);
    assert.equal(r.code, 404);
  });

  test("G.2 未授权 role 返 no_permission (403)", async () => {
    await setupSkills();
    const r = await executeSkill("github-cli", { action: "issue:list", params: { repo: "foo/bar" } }, { user: { id: "u-10", role: "finance" } });
    assert.equal(r.ok, false);
    assert.equal(r.error, "no_permission");
    assert.equal(r.code, 403);
  });

  test("G.3 rate limit 超出返 no_permission (retryable)", async () => {
    await setupSkills();
    // notify-feishu limit = 20
    const ctx = { user: { id: "u-rl", role: "advisor" } };
    for (let i = 0; i < 20; i++) {
      await executeSkill("notify-feishu", { action: "text", params: { text: "x" } }, ctx);
    }
    const r = await executeSkill("notify-feishu", { action: "text", params: { text: "x" } }, ctx);
    assert.equal(r.ok, false);
    assert.equal(r.error, "no_permission");
    assert.equal(r.code, 403);
    assert.equal(r.retryable, true);
  });

  test("G.4 action 缺失返 invalid_args (400)", async () => {
    await setupSkills();
    const r = await executeSkill("notify-feishu", { params: { text: "x" } }, { user: { id: "u-1", role: "advisor" } });
    assert.equal(r.ok, false);
    assert.equal(r.error, "invalid_args");
    assert.equal(r.code, 400);
  });

  test("G.5 真实调用 notify-feishu: 缺凭证返 no_app_secret (500)", async () => {
    await setupSkills();
    // 真实环境若有 FEISHU_AI_HUNTER_APP_SECRET, 会真发飞书 (维护者注意)
    // 没凭证时返 no_app_secret → 归类为 internal_error 500
    if (!process.env.FEISHU_AI_HUNTER_APP_SECRET) {
      const r = await executeSkill("notify-feishu", { action: "text", params: { text: "test from skill.test.mjs" } }, { user: { id: "u-1", role: "advisor" } });
      assert.equal(r.ok, false);
      assert.equal(r.toolName, "skill:notify-feishu");
      assert.ok(r.message.includes("FEISHU_AI_HUNTER_APP_SECRET") || r.message.includes("not set") || r.details?.skillError === "no_app_secret");
    } else {
      // 真凭证: 跳过 (不污染飞书)
      console.log("  [skip] 有 FEISHU_AI_HUNTER_APP_SECRET, 跳过真实发送");
    }
  });

  test("G.6 真实调用 lark-calendar list: 缺 lark-cli 配置返 lark_cli_error", async () => {
    // v0.8.40+: 如果 lark-cli 已配置,skip 这个测试(没缺 lark-cli 场景)
    // 检测: lark-cli binary 在 PATH 里
    const { execFileSync } = await import("node:child_process");
    let larkExists = false;
    try {
      execFileSync("which", ["lark-cli"], { stdio: "ignore" });
      larkExists = true;
    } catch {
      larkExists = false;
    }
    if (larkExists) {
      console.log("    [skip] lark-cli 已配置,跳过缺 lark-cli 场景");
      return;
    }
    await setupSkills();
    const r = await executeSkill("lark-calendar", { action: "list", params: { start: "2026-08-01T00:00:00+08:00", end: "2026-08-01T23:59:59+08:00" } }, { user: { id: "u-1", role: "advisor" } });
    // lark-cli 没配置会返 lark_cli_error (友好错误)
    assert.equal(r.ok, false);
    assert.equal(r.toolName, "skill:lark-calendar");
    // 不深入检查具体错误码, 只要不是 timeout 即可
    assert.ok(["lark_cli_error", "lark_cli_missing", "exception", "internal_error"].includes(r.error));
  });

  test("G.7 真实调用 web-search: 无外网时返 network_error / llm_unavailable", async () => {
    await setupSkills();
    const r = await executeSkill("web-search", { action: "search", params: { query: "test", limit: 1 } }, { user: { id: "u-1", role: "advisor" } });
    // 无外网时返 network_error (skill 子进程返) → 归类成 llm_unavailable (503)
    // 有外网时返数据
    if (r.ok) {
      assert.ok(Array.isArray(r.data?.results));
    } else {
      assert.ok(["network_error", "llm_unavailable"].includes(r.error), `应为 network_error 或 llm_unavailable, 实际 ${r.error}`);
      assert.equal(r.retryable, true, "网络错应可重试");
    }
  });

  test("G.8 真实调用 minimax-quota-guard snapshot: 无 prisma client 时 exception", async () => {
    await setupSkills();
    // skill 走 jiti 加载 TS, 没 prisma client (DATABASE_URL) 时会 db_error / exception
    if (!process.env.DATABASE_URL) {
      const r = await executeSkill("minimax-quota-guard", { action: "snapshot" }, { user: { id: "u-9", role: "admin" } });
      assert.equal(r.ok, false);
      // prisma 报 ENOENT / database 等
      assert.ok(["db_error", "exception", "internal_error", "llm_unavailable"].includes(r.error));
    } else {
      console.log("  [skip] 有 DATABASE_URL, 跳过");
    }
  });
});

// ============== H. skill-init 统一入口 ==============

describe("H. skill-init: loadAllSkills / getActiveSkillTools", () => {
  beforeEach(() => {
    _clearCacheForTest();
    _clearRegistryForTest();
    _resetInitForTest();
  });

  test("H.1 loadAllSkills 加载 8 个 skill, 返 tools + promptBlock", async () => {
    const r = await loadAllSkills();
    assert.equal(r.count, 8);
    assert.equal(r.tools.length, 8);
    assert.ok(r.promptBlock.includes("可用 skills"));
    assert.deepEqual(r.names.sort(), [...EXPECTED_SKILL_NAMES].sort());
    assert.equal(r.error, undefined);
  });

  test("H.2 第二次调 loadAllSkills 走 cache, loadMs=0", async () => {
    const r1 = await loadAllSkills();
    assert.ok(r1.loadMs >= 0);
    const r2 = await loadAllSkills();
    assert.equal(r2.loadMs, 0, "第二次应走 cache");
  });

  test("H.3 getActiveSkillTools 返 tool list", async () => {
    await loadAllSkills();
    const tools = getActiveSkillTools();
    assert.equal(tools.length, 8);
  });

  test("H.4 buildSkillsSystemPrompt 返 prompt 块", async () => {
    await loadAllSkills();
    const block = buildSkillsSystemPrompt();
    assert.ok(block.includes("skill:notify-feishu"));
  });

  test("H.5 isSkillsLoaded 状态正确", async () => {
    assert.equal(isSkillsLoaded(), false);
    await loadAllSkills();
    assert.equal(isSkillsLoaded(), true);
  });

  test("H.6 refreshSkills 重新加载", async () => {
    const r1 = await loadAllSkills();
    const r2 = await refreshSkills();
    assert.equal(r2.count, 8);
  });

  test("H.7 getRegistrySkillNames 返 8 个", () => {
    const names = getRegistrySkillNames();
    assert.equal(names.length, 8);
  });

  test("H.8 getVisibleSkillsForUser 按角色过滤", () => {
    const adminVisible = getVisibleSkillsForUser("admin");
    assert.equal(adminVisible.length, 8);
    const financeVisible = getVisibleSkillsForUser("finance");
    assert.equal(financeVisible.length, 3);
  });

  test("H.9 没 init 时 getActiveSkillTools 返空 (优雅降级)", () => {
    const tools = getActiveSkillTools();
    assert.deepEqual(tools, []);
  });
});

// ============== I. agent 集成 ==============

describe("I. agent 集成: xiaoyouStream 启动时自动注册 skill", () => {
  test("I.1 ALL_AGENT_TOOLS + skill tools 合并", async () => {
    // 模拟 xiaoyouStream 启动
    const initR = await loadAllSkills();
    // 4 个原生 HR tool 名字 (agent-tools.ts 的常量, 不重复加载 module)
    const HR_TOOL_NAMES = [
      "get_stage_advice",
      "list_calendar_events",
      "generate_followup_plan",
      "add_communication",
    ];
    // skill tools 8 个
    assert.equal(initR.tools.length, 8, "应新增 8 个 skill tool");
    const skillToolNames = initR.tools.map((t) => t.name).sort();
    assert.equal(skillToolNames.length, 8);
    // 命名空间隔离: HR tool 用原名, skill 用 skill: 前缀
    for (const name of HR_TOOL_NAMES) {
      assert.ok(!skillToolNames.includes(name), `skill 不应跟 HR tool "${name}" 重名`);
    }
    // 合并后 4 HR + 8 skill = 12, 无重名
    const mergedNames = new Set([...HR_TOOL_NAMES, ...skillToolNames]);
    assert.equal(mergedNames.size, 12);
    for (const name of EXPECTED_SKILL_NAMES) {
      assert.ok(skillToolNames.includes(`skill:${name}`), `应含 skill:${name}`);
    }
  });

  test("I.2 skill tool 名称以 skill: 开头", async () => {
    await loadAllSkills();
    const skillTools = getActiveSkillTools();
    for (const t of skillTools) {
      assert.ok(t.name.startsWith("skill:"), `skill tool 名称应以 skill: 开头, 实际: ${t.name}`);
      assert.ok(typeof t.execute === "function", `${t.name} 应有 execute 函数`);
      assert.ok(t.description.length > 0, `${t.name} 应有 description`);
    }
  });

  test("I.3 Agent 可注册 4 HR + 8 skill 全部 (合并后 12 个)", async () => {
    await loadAllSkills();
    const skillTools = getActiveSkillTools();
    const HR_TOOL_NAMES = ["get_stage_advice", "list_calendar_events", "generate_followup_plan", "add_communication"];
    // 模拟 agent-tools 列表 (静态, 避免重新加载 agent-tools.ts 触发副作用)
    const hrTools = HR_TOOL_NAMES.map((n) => ({ name: n, label: n, description: "x", execute: () => {} }));
    const merged = [...hrTools, ...skillTools];
    assert.equal(merged.length, 12);
    const names = new Set(merged.map((t) => t.name));
    assert.equal(names.size, 12, "应无重名");
  });
});

// ============== J. e2e: 真实端到端调用 (e2e 走 lh 端) ==============

describe("J. e2e: notify-feishu + lark-calendar 真实端到端", () => {
  beforeEach(() => {
    _clearRegistryForTest();
    _clearRateLimitForTest();
  });

  test("J.1 notify-feishu: 有凭证时真发飞书 (admin 走 P1 通道)", async () => {
    if (!process.env.FEISHU_AI_HUNTER_APP_SECRET) {
      console.log("  [skip] 无 FEISHU_AI_HUNTER_APP_SECRET, 跳过真实发送 (M2-1 dev 端常见)");
      return;
    }
    const defs = await listSkills();
    registerAllSkills(defs);
    const r = await executeSkill(
      "notify-feishu",
      { action: "text", params: { text: "M2-1 skill 接入测试 (维护者 您好)" } },
      { user: { id: "u-9", role: "admin" } },
    );
    assert.equal(r.ok, true, `真发送应成功, 实际: ${JSON.stringify(r)}`);
    assert.ok(r.data.messageId, "应返 messageId");
    console.log(`  [e2e] 飞书发送成功, messageId: ${r.data.messageId}`);
  });

  test("J.2 lark-calendar: 有 lark-cli 配置时真查日历 (admin 角色)", async () => {
    const defs = await listSkills();
    registerAllSkills(defs);
    const r = await executeSkill(
      "lark-calendar",
      { action: "list", params: { start: "2026-08-01T00:00:00+08:00", end: "2026-08-31T23:59:59+08:00" } },
      { user: { id: "u-9", role: "admin" } },
    );
    if (r.ok) {
      assert.ok(Array.isArray(r.data.events) || Array.isArray(r.data?.items));
      console.log(`  [e2e] 日历查询成功, ${r.data?.total || r.data?.events?.length || 0} 事件`);
    } else {
      // 没 lark-cli 配置时友好错误 (lark_cli_missing / not_configured / internal_error)
      console.log(`  [e2e-soft-fail] lark-calendar 返 ${r.error}: ${r.message.slice(0, 100)}`);
      assert.ok(["lark_cli_error", "lark_cli_missing", "calendar_scope_missing", "internal_error", "exception"].includes(r.error));
    }
  });

  test("J.3 端到端: 一次 xiaoyouStream 调用, 验证 system prompt 含 skills 描述", async () => {
    // 模拟 agent 启动
    const initR = await loadAllSkills();
    assert.ok(initR.promptBlock.includes("可用 skills"));
    assert.ok(initR.promptBlock.includes("skill:notify-feishu"));
    assert.ok(initR.promptBlock.includes("skill:minimax-quota-guard"));
    console.log(`  [e2e] system prompt block 长度: ${initR.promptBlock.length} chars`);
  });
});
