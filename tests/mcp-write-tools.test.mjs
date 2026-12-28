// AI Hunter · MCP 写入工具测试 (2026-12-14)
//
// 覆盖 4 个新增写入工具: create_client / create_project / ingest_candidate /
//   add_candidate_to_project
//
// 设计: **不连数据库**。工具 handler 要查/写 prisma, 无库时跑不了;
//   这里只验证「注册形态 + 入参契约 + 隔离与口径的静态不变式」——
//   这几项恰好是改坏时最容易静默出问题的地方 (工具漏注册 / workspace 过滤被删掉 /
//   写入工具被加上 role 拦截导致死锁)。
//   带库的行为验证留给 dev server 上的 e2e 与 tests/mcp-server.test.mjs。
//
// 运行: node --test tests/mcp-write-tools.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadTsModule, PROJECT_ROOT } from "./_jiti-helper.mjs";

const SRC_PATH = path.join(PROJECT_ROOT, "src/lib/mcp-server.ts");
const SRC = fs.readFileSync(SRC_PATH, "utf-8");

/** 剔除注释 (注释里会引用 resolveWorkspace(args.workspaceId) 这类旧写法, 直接扫会误判) */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((l) => l.replace(/\/\/.*$/, ""))
    .join("\n");
}

/**
 * 写入工具段 = 身份 helper 段 + registerAllTools 里的写入段
 *   (helper 定义在 registerAllTools 之前, 不能简单用一次 slice —— 那样会把
 *    上面 10 个只读工具的注册代码一起圈进来, 断言就失去针对性)
 */
const WRITE_SECTION = (() => {
  const helperStart = SRC.indexOf("写入工具的身份上下文 (2026-12-14)");
  const helperEnd = SRC.indexOf("// ============== 工具注册 ==============");
  const toolsStart = SRC.indexOf("写入工具 (2026-12-14 补)");
  // 2026-12-22: 后面的「品聘借鉴新能力」段含只读工具 (list_invoices/list_contracts) 与新的写入工具,
  //   老的「写入段」静态不变式只针对 2026-12-14 的 4 个写入工具, 故止于新段起点。
  const newSection = SRC.indexOf("2026-12-22: 品聘借鉴新能力对应的 MCP 工具");
  const toolsEnd = newSection > toolsStart ? newSection : SRC.indexOf("} // end registerAllTools");
  assert.ok(helperStart > 0 && helperEnd > helperStart, "找不到身份 helper 段 (文件结构变了?)");
  assert.ok(toolsStart > 0 && toolsEnd > toolsStart, "找不到写入工具段 (文件结构变了?)");
  return SRC.slice(helperStart, helperEnd) + SRC.slice(toolsStart, toolsEnd);
})();

/** 写入工具段的纯代码 (断言用这个, 不要用带注释的原文) */
const WRITE_CODE = stripComments(WRITE_SECTION);

const OLD_TOOLS = [
  "parse_jd",
  "parse_resume",
  "check_duplicate",
  "recommend",
  "score_profile",
  "offer_advisor",
  "schedule_interview",
  "plan_post_hire",
  "search_calendar",
  "get_llm_config",
];

const WRITE_TOOLS = [
  "create_client",
  "create_project",
  "ingest_candidate",
  "add_candidate_to_project",
];

// 2026-12-17: 面试纪要评估工具 (只读候选人的基础上落一条 InterviewEvaluation)
const EVAL_TOOLS = ["evaluate_interview"];

// 2026-12-22: 品聘借鉴新能力 (阶段/结局/入职更新、发票查询/流转/分配、合同查询)
const NEW_TOOLS = [
  "update_candidate_stage",
  "list_invoices",
  "invoice_action",
  "allocate_invoice",
  "list_contracts",
];

/** 载入已注册 tool 的 name/description/zod schema (不连库) */
let registry;
async function getRegistry() {
  if (registry) return registry;
  const M = await loadTsModule("src/lib/mcp-server.ts");
  const server = M.createMcpServer({ id: "u-test", role: "admin" });
  registry = server._registeredTools || {};
  return registry;
}

/** zod 对象字段是否必填 */
function isRequired(schema) {
  const field = schema.shape.name ?? null;
  if (!field) return null;
  return !field.isOptional();
}

describe("MCP 写入工具 · 注册", () => {
  test("共 20 个 tool: 原 10 个 + 4 个写入工具 + 面试评估 + 2026-12-22 新增 5 个", async () => {
    const reg = await getRegistry();
    const names = Object.keys(reg);
    assert.equal(names.length, 20, `应有 20 个 tool, 实际 ${names.length}: ${names.join(",")}`);
    for (const n of OLD_TOOLS) assert.ok(names.includes(n), `原有 tool 丢失: ${n}`);
    for (const n of WRITE_TOOLS) assert.ok(names.includes(n), `写入 tool 缺失: ${n}`);
    for (const n of EVAL_TOOLS) assert.ok(names.includes(n), `评估 tool 缺失: ${n}`);
    for (const n of NEW_TOOLS) assert.ok(names.includes(n), `2026-12-22 新 tool 缺失: ${n}`);
  });

  test("listRegisteredTools() 与注册表一致 (调试入口不漏新工具)", async () => {
    const M = await loadTsModule("src/lib/mcp-server.ts");
    const listed = M.listRegisteredTools();
    assert.equal(listed.length, 20);
    for (const n of [...WRITE_TOOLS, ...EVAL_TOOLS, ...NEW_TOOLS]) {
      const hit = listed.find((t) => t.name === n);
      assert.ok(hit, `listRegisteredTools 少了 ${n}`);
      assert.ok(hit.description.length > 0, `${n} 描述为空`);
    }
  });

  test("4 个写入工具的 description 都写明「以调用者身份写入」", async () => {
    const reg = await getRegistry();
    for (const n of WRITE_TOOLS) {
      const d = reg[n].description || "";
      assert.ok(d.includes("以调用者身份写入"), `${n} 描述缺「以调用者身份写入」: ${d}`);
      assert.ok(d.length >= 20, `${n} 描述过短, 客户端看不到用途`);
    }
  });
});

describe("MCP 写入工具 · 入参契约", () => {
  test("create_client: name 必填, tag 默认 PS 且只收 PS/KA/KA2/FS", async () => {
    const reg = await getRegistry();
    const shape = reg.create_client.inputSchema.shape;
    assert.equal(shape.name.isOptional(), false, "name 应必填");
    assert.equal(shape.name.safeParse("").success, false, "name 不接受空串");

    // 不传 tag ⇒ 默认 PS
    assert.equal(shape.tag.safeParse(undefined).data, "PS");
    for (const ok of ["PS", "KA", "KA2", "FS"]) {
      assert.ok(shape.tag.safeParse(ok).success, `tag 应接受 ${ok}`);
    }
    assert.equal(shape.tag.safeParse("PRO").success, false, "tag 不接受枚举外的值");

    for (const f of ["industry", "size", "funding", "keyContact", "revenue"]) {
      assert.ok(shape[f], `缺可选入参 ${f}`);
      assert.equal(shape[f].isOptional(), true, `${f} 应可选`);
    }
  });

  test("create_project: title 必填, clientId/薪资区间可选", async () => {
    const reg = await getRegistry();
    const shape = reg.create_project.inputSchema.shape;
    assert.equal(shape.title.isOptional(), false);
    for (const f of ["clientId", "jdText", "jobFunction", "industry", "city", "salaryMin", "salaryMax"]) {
      assert.ok(shape[f], `缺入参 ${f}`);
      assert.equal(shape[f].isOptional(), true, `${f} 应可选`);
    }
    assert.equal(shape.salaryMin.safeParse(-1).success, false, "薪资不接受负数");
  });

  test("create_project: jobBrief 可选, 接受对象或 JSON 字符串", async () => {
    const reg = await getRegistry();
    const shape = reg.create_project.inputSchema.shape;
    assert.ok(shape.jobBrief, "缺入参 jobBrief");
    assert.equal(shape.jobBrief.isOptional(), true, "jobBrief 应可选");
    assert.ok(shape.jobBrief.safeParse({ hardRequirements: "本科以上学历" }).success, "应接受对象");
    assert.ok(shape.jobBrief.safeParse('{"hardRequirements":"本科以上学历"}').success, "应接受 JSON 字符串");
    assert.equal(shape.jobBrief.safeParse(123).success, false, "不应接受数字");
  });

  test("ingest_candidate: name 必填, skills 是字符串数组", async () => {
    const reg = await getRegistry();
    const shape = reg.ingest_candidate.inputSchema.shape;
    assert.equal(shape.name.isOptional(), false);
    assert.ok(shape.skills);
    assert.ok(shape.skills.safeParse(["Go", "K8s"]).success);
    assert.equal(shape.skills.safeParse("Go,K8s").success, false, "skills 不是逗号串入参");
    for (const f of ["phone", "email", "currentCompany", "currentPosition", "totalWorkYears", "rawResumeText"]) {
      assert.equal(shape[f].isOptional(), true, `${f} 应可选`);
    }
  });

  test("add_candidate_to_project: projectId + candidateId 都必填", async () => {
    const reg = await getRegistry();
    const shape = reg.add_candidate_to_project.inputSchema.shape;
    assert.equal(shape.projectId.isOptional(), false);
    assert.equal(shape.candidateId.isOptional(), false);
    // 顺手确认没被误写成 create_client 的形状
    assert.equal(shape.projectId.safeParse("").success, false);
  });
});

describe("MCP 写入工具 · 隔离与权限口径 (静态不变式)", () => {
  test("4 个 handler 都走 resolveWriteContext 裁定 workspace 与归属人", () => {
    assert.ok(/function resolveWriteContext/.test(SRC), "缺 resolveWriteContext");
    const calls = WRITE_CODE.match(/await resolveWriteContext\(/g) || [];
    assert.equal(calls.length, 4, `4 个写入工具都应调用 resolveWriteContext, 实际 ${calls.length}`);
    assert.ok(/resolveCallerWorkspace\(/.test(WRITE_CODE), "workspace 应由调用方身份裁定");
  });

  test("声明式 workspaceId 只做一致性校验, 不会成为写入目标", () => {
    // 若有人在写入路径改用 resolveWorkspace(args.workspaceId) 作为目标, 这里会报出来
    assert.equal(
      /resolveWorkspace\(\s*args\.workspaceId/.test(WRITE_CODE),
      false,
      "写入目标不能由入参 workspaceId 决定",
    );
    assert.ok(
      /hasDeclared\s*&&\s*declared\s*!==\s*caller\.workspaceId/.test(WRITE_CODE),
      "缺「声明值必须等于调用方 workspace」的校验",
    );
    // 显式给了 workspaceId 就一律校验 —— 空串也不能退化成"未填"
    // (库里有 id="" 的测试 workspace, 放过空串等于允许静默写进调用方 workspace)
    assert.ok(
      /hasDeclared\s*=\s*declaredWorkspaceId\s*!==\s*undefined/.test(WRITE_CODE),
      "缺「显式给了 workspaceId 就一律校验」的判定",
    );
    // schema 层同步拦住空串
    return getRegistry().then((reg) => {
      for (const n of WRITE_TOOLS) {
        const shape = reg[n].inputSchema.shape;
        if (!shape.workspaceId) continue;
        assert.equal(shape.workspaceId.safeParse("").success, false, `${n}.workspaceId 不收空串`);
      }
    });
  });

  test("按 id 查对象一律带 workspace 过滤, 错误文案不区分跨租户", () => {
    for (const [fn, label] of [
      ["findClientInWorkspace", "client"],
      ["findProjectInWorkspace", "project"],
      ["findCandidateInWorkspace", "candidate"],
    ]) {
      assert.ok(
        new RegExp(`${fn}\\(args\\.`).test(WRITE_CODE),
        `${label} 查询没有走 ${fn}(args.*)`,
      );
    }
    // 不允许出现裸查
    for (const re of [
      /prisma\.candidate\.findUnique\(\s*\{\s*where:\s*\{\s*id:/,
      /prisma\.project\.findUnique\(\s*\{\s*where:\s*\{\s*id:/,
      /prisma\.client\.findUnique\(\s*\{\s*where:\s*\{\s*id:/,
    ]) {
      assert.equal(re.test(SRC), false, `出现裸查: ${re}`);
    }
    const notFound = WRITE_CODE.match(/not found in workspace/g) || [];
    assert.ok(notFound.length >= 3, `错误文案应统一为 not found in workspace, 实际 ${notFound.length} 处`);
    assert.equal(/forbidden|no_permission|workspace_mismatch/.test(WRITE_CODE), false,
      "写入校验不应引入会区分租户归属的文案");
  });

  test("写入工具不做 role 拦截 (避免 admin-only 端点死锁)", () => {
    assert.equal(/sessionUser\??\.role/.test(WRITE_CODE), false, "写入段不应读 sessionUser.role");
    assert.equal(/role\s*===\s*["']admin["']/.test(WRITE_CODE), false, "写入段不应做 admin 判断");
    assert.ok(/不做 role 拦截/.test(SRC), "取舍理由应写进注释");
  });

  test("归属人记调用者: owner / workspace 走 relation connect", () => {
    const connects = WRITE_CODE.match(/owner:\s*\{\s*connect:\s*\{\s*id:\s*ctx\.userId\s*\}\s*\}/g) || [];
    assert.equal(connects.length, 2, `create_project / ingest_candidate 都应 connect ctx.userId, 实际 ${connects.length}`);
    const wsConnects = WRITE_CODE.match(/workspace:\s*\{\s*connect:\s*\{\s*id:\s*ctx\.workspaceId\s*\}\s*\}/g) || [];
    assert.equal(wsConnects.length, 3, `3 个新建工具都应 connect ctx.workspaceId, 实际 ${wsConnects.length}`);
  });
});

describe("MCP 写入工具 · 去重与已存在关联", () => {
  test("ingest_candidate 复用 dedupCandidate 且必带 workspaceId", () => {
    const block = SRC.slice(
      SRC.indexOf('"ingest_candidate"'),
      SRC.indexOf('"add_candidate_to_project"'),
    );
    assert.ok(/dedupCandidate\(dedupInput,/.test(block), "应复用 dedupCandidate");
    assert.ok(/workspaceId:\s*ctx\.workspaceId/.test(block), "查重必须限定在当前 workspace");
    assert.ok(/skipFuzzy/.test(block), "无联系方式时应跳过 LLM 模糊匹配");
    // 命中重复不自动合并
    assert.ok(/duplicate:\s*true/.test(block), "命中重复应返回 duplicate:true");
    assert.ok(/ok:\s*false/.test(block));
    assert.equal(/prisma\.candidate\.update|prisma\.candidate\.upsert/.test(block), false,
      "命中重复不得自动合并/覆盖现有档案");
  });

  test("add_candidate_to_project: 已有返回 already_in_project, Offer 锁定返回 candidate_in_offer", () => {
    const block = SRC.slice(SRC.indexOf('"add_candidate_to_project"'));
    assert.ok(/action:\s*"already_in_project"/.test(block));
    assert.ok(/candidate_in_offer/.test(block));
    assert.ok(/status:\s*\{\s*in:\s*\[\s*"draft",\s*"issued",\s*"accepted"\s*\]\s*\}/.test(block),
      "Offer 锁定口径应与项目加人路由一致 (draft/issued/accepted)");
    assert.ok(/P2002/.test(block), "并发撞唯一约束时应回落 already_in_project");
    // stage 用库默认值
    assert.equal(/stage:\s*"sourced"/.test(WRITE_SECTION), false, "stage 不应写死, 交给 DB 默认值");
  });
});
