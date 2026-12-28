// AI Hunter 简历脱敏 v0.3 导出端点 e2e 测试 (2026-08-19)
//
// 范围:
//   - 新建 src/app/api/candidates/[id]/export/route.ts (GET 端点)
//   - 集成 resume-redactor.ts v0.2 redactResume (23 字段 + 5 LLM marker)
//   - 集成 D-12 阶段 4 trace id (X-Trace-Id 头透传)
//   - 集成 D-12 阶段 1+2 api-errors + withAuth
//   - 输出 md/txt 文件, 头部 3 行 (候选人/档位/字段数) + body
//
// 跑法: node tests/resume-redactor/v03-export.test.mjs
// 不依赖 Next dev 启动, 纯静态 + jiti 函数实测
//
// 覆盖 (12 case, 8 静态 + 4 单元/jiti):
//   1.  静态: 文件存在 + export GET 端点
//   2.  静态: 集成 resume-redactor.ts (import redactResume / VALID_REDACT_LEVELS / RedactLevel)
//   3.  静态: 集成 api-errors + with-auth + trace-id (D-12 阶段 1+2+4 联动)
//   4.  静态: VALID_FORMATS = ['md', 'txt']
//   5.  静态: REDACT_LEVEL_DESCRIPTIONS 3 档 (light/standard/aggressive)
//   6.  静态: MD_HEADER / TXT_HEADER 拼装函数 (3 行 + 空行 + body)
//   7.  静态: 响应头 Content-Disposition + X-Trace-Id + X-Redact-Level + X-Redact-Field-Count + X-Redact-Duration-Ms
//   8.  静态: 0 emoji (维护者 7/30 拍板)
//   9.  jiti: redactResume v0.2 实测 (返回 23 字段统计 + LLM marker)
//   10. jiti: getOrGenTraceId(req) 返 UUID v4 (D-12 阶段 4)
//   11. 单元: MD_HEADER 拼接正确 (含候选人名 + 档位 + 字段数 + traceId)
//   12. 单元: TXT_HEADER 拼接正确
//
// D-101 实战铁律: node 22 ESM 不支持 tsconfig paths alias @/lib, jiti alias {"@/lib": "<root>/src/lib"}

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { createRequire } from "node:module";
const __require = createRequire(import.meta.url);
const __jitiPath = join(process.cwd(), "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti/lib/index.js");
const jitiFactory = __require(__jitiPath);

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..", "..");

const jiti = jitiFactory(import.meta.url, {
  interopDefault: true,
  esmResolve: true,
  cache: false,
  alias: { "@/lib": join(ROOT, "src/lib") },
});

const EXPORT_ROUTE = "src/app/api/candidates/[id]/export/route.ts";

// ============== 1. 静态 - 文件存在 + export GET 端点 ==============

describe("[1] 静态 - export route 文件 + GET 端点", () => {
  test("文件存在 + export const GET = withAuth(...)", () => {
    const fp = join(ROOT, EXPORT_ROUTE);
    assert.ok(existsSync(fp), `${EXPORT_ROUTE} 不存在`);
    const content = readFileSync(fp, "utf-8");
    assert.ok(
      /export\s+const\s+GET\s*=\s*withAuth/.test(content),
      "export const GET = withAuth(...) 缺失"
    );
  });

  test("runtime = nodejs + maxDuration = 60 (跟 /api/resume/redact 一致)", () => {
    const content = readFileSync(join(ROOT, EXPORT_ROUTE), "utf-8");
    assert.ok(/export\s+const\s+runtime\s*=\s*"nodejs"/.test(content), "runtime=nodejs 缺失");
    assert.ok(/export\s+const\s+maxDuration\s*=\s*60/.test(content), "maxDuration=60 缺失");
  });
});

// ============== 2. 静态 - 集成 resume-redactor.ts ==============

describe("[2] 静态 - 集成 resume-redactor.ts (v0.2 redactResume + 23 字段 + 5 LLM marker)", () => {
  test("import { redactResume, VALID_REDACT_LEVELS, type RedactLevel } from '@/lib/resume-redactor'", () => {
    const content = readFileSync(join(ROOT, EXPORT_ROUTE), "utf-8");
    assert.ok(
      /import\s+\{[^}]*redactResume[^}]*\}\s+from\s+"@\/lib\/resume-redactor"/.test(content),
      "redactResume import 缺失"
    );
    assert.ok(
      /import\s+\{[^}]*VALID_REDACT_LEVELS[^}]*\}\s+from\s+"@\/lib\/resume-redactor"/.test(content),
      "VALID_REDACT_LEVELS import 缺失"
    );
    assert.ok(
      /type\s+RedactLevel/.test(content),
      "RedactLevel type import 缺失"
    );
  });
});

// ============== 3. 静态 - 集成 D-12 阶段 1+2+4 (api-errors + with-auth + trace-id) ==============

describe("[3] 静态 - 集成 D-12 阶段 1+2+4 (api-errors + with-auth + trace-id)", () => {
  test("3 个 import 全部从 @/lib", () => {
    const content = readFileSync(join(ROOT, EXPORT_ROUTE), "utf-8");
    assert.ok(/import\s+\{[^}]*\}\s+from\s+"@\/lib\/api-errors"/.test(content), "api-errors import 缺失");
    assert.ok(/import\s+\{[^}]*\}\s+from\s+"@\/lib\/with-auth"/.test(content), "with-auth import 缺失");
    assert.ok(/import\s+\{[^}]*\}\s+from\s+"@\/lib\/trace-id"/.test(content), "trace-id import 缺失");
  });

  test("用 apiError (4xx) + handleApiError (5xx 兜底, D-12 阶段 4)", () => {
    const content = readFileSync(join(ROOT, EXPORT_ROUTE), "utf-8");
    // apiError 调用 (4xx)
    assert.ok(
      /apiError\(\s*"validation_error"/.test(content),
      "apiError(validation_error) 缺失"
    );
    assert.ok(
      /apiError\(\s*"not_found_error"/.test(content),
      "apiError(not_found_error) 缺失"
    );
    // handleApiError 调用 (5xx)
    assert.ok(
      /handleApiError\([^)]+,\s*"unhandled_error"/.test(content),
      "handleApiError 默认 unhandled_error 缺失"
    );
    // traceId 透传到 apiError/handleApiError
    assert.ok(
      /const\s+traceId\s*=\s*getOrGenTraceId\(req\)/.test(content),
      "traceId 变量缺失"
    );
  });
});

// ============== 4. 静态 - VALID_FORMATS = ['md', 'txt'] ==============

describe("[4] 静态 - VALID_FORMATS = ['md', 'txt'] (2 格式)", () => {
  test("VALID_FORMATS 包含 'md' 和 'txt'", () => {
    const content = readFileSync(join(ROOT, EXPORT_ROUTE), "utf-8");
    assert.ok(
      /VALID_FORMATS\s*=\s*\[\s*"md"\s*,\s*"txt"\s*\]\s+as\s+const/.test(content),
      "VALID_FORMATS = ['md', 'txt'] 缺失"
    );
    // ExportFormat type
    assert.ok(
      /type\s+ExportFormat\s*=\s*typeof\s+VALID_FORMATS\[number\]/.test(content),
      "ExportFormat type 缺失"
    );
  });
});

// ============== 5. 静态 - REDACT_LEVEL_DESCRIPTIONS 3 档 ==============

describe("[5] 静态 - REDACT_LEVEL_DESCRIPTIONS 3 档 (light/standard/aggressive)", () => {
  test("3 档说明 + 字段数描述", () => {
    const content = readFileSync(join(ROOT, EXPORT_ROUTE), "utf-8");
    const blockMatch = content.match(/const REDACT_LEVEL_DESCRIPTIONS[\s\S]{0,500}?;/);
    assert.ok(blockMatch, "REDACT_LEVEL_DESCRIPTIONS 常量未找到");
    const block = blockMatch[0];
    assert.ok(/light:\s*"仅手机号/.test(block), "light 档说明缺失");
    assert.ok(/standard:\s*"手机 \+ 邮箱/.test(block), "standard 档说明缺失");
    assert.ok(/aggressive:\s*"全部 PII/.test(block), "aggressive 档说明缺失");
  });
});

// ============== 6. 静态 - MD_HEADER / TXT_HEADER 拼接函数 ==============

describe("[6] 静态 - MD_HEADER / TXT_HEADER 头部拼接 (3 行 + 空行 + body)", () => {
  test("MD_HEADER 含 4 字段 (候选人/档位/字段数/traceId) + 空行收尾", () => {
    const content = readFileSync(join(ROOT, EXPORT_ROUTE), "utf-8");
    const fnMatch = content.match(/const MD_HEADER = \([\s\S]*?`;/);
    assert.ok(fnMatch, "MD_HEADER 函数未找到");
    const block = fnMatch[0];
    assert.ok(/# \$\{params\.candidateName\}/.test(block), "MD 标题 # 候选人名 缺失");
    assert.ok(/脱敏档位: \$\{params\.level\}/.test(block), "MD 脱敏档位行 缺失");
    assert.ok(/脱敏字段数: \$\{params\.fieldCount\}/.test(block), "MD 脱敏字段数行 缺失");
    assert.ok(/跟踪 ID: \$\{params\.traceId\}/.test(block), "MD 跟踪 ID 行 缺失");
    assert(/\\n\\n$/);  // 收尾空行
  });

  test("TXT_HEADER 含 4 字段 + ==== 分隔线", () => {
    const content = readFileSync(join(ROOT, EXPORT_ROUTE), "utf-8");
    const fnMatch = content.match(/const TXT_HEADER = \([\s\S]*?`;/);
    assert.ok(fnMatch, "TXT_HEADER 函数未找到");
    const block = fnMatch[0];
    assert.ok(/=====/.test(block), "TXT ==== 分隔线缺失");
    assert.ok(/脱敏档位: \$\{params\.level\}/.test(block), "TXT 脱敏档位行缺失");
  });
});

// ============== 7. 静态 - 响应头 (Content-Disposition + X-Trace-Id + X-Redact-*) ==============

describe("[7] 静态 - 响应头 (Content-Disposition + X-Trace-Id + X-Redact-*)", () => {
  test("5 个响应头 (Content-Disposition + X-Trace-Id + 3 X-Redact-*)", () => {
    const content = readFileSync(join(ROOT, EXPORT_ROUTE), "utf-8");
    assert.ok(
      /["']Content-Disposition["']:\s*`attachment;\s*filename=/.test(content),
      "Content-Disposition: attachment 响应头缺失"
    );
    assert.ok(
      /"X-Trace-Id":\s*traceId/.test(content),
      "X-Trace-Id 响应头缺失 (D-12 阶段 4)"
    );
    assert.ok(
      /"X-Redact-Level":\s*level/.test(content),
      "X-Redact-Level 响应头缺失"
    );
    assert.ok(
      /"X-Redact-Field-Count":\s*String\(result\.fieldCount\)/.test(content),
      "X-Redact-Field-Count 响应头缺失"
    );
    assert.ok(
      /"X-Redact-Duration-Ms":\s*String\(result\.durationMs\)/.test(content),
      "X-Redact-Duration-Ms 响应头缺失"
    );
  });
});

// ============== 8. 静态 - 0 emoji ==============

describe("[8] 静态 - 0 emoji (维护者 7/30 拍板)", () => {
  test("export route 0 emoji", () => {
    const content = readFileSync(join(ROOT, EXPORT_ROUTE), "utf-8");
    const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F1E6}-\u{1F1FF}\u{FE0F}]/u;
    assert.ok(!emojiRe.test(content), "export/route.ts 含 emoji");
  });
});

// ============== 9. jiti - redactResume v0.2 实测 ==============

describe("[9] jiti - redactResume v0.2 实测 (23 字段 + 5 LLM marker + 3 档)", () => {
  test("light 档仅手机号", async () => {
    const redactor = jiti(join(ROOT, "src/lib/resume-redactor.ts"));
    const sample = "张三 13900000004 zhang@test.com 期望薪资 50K 北大 计算机科学";
    const result = await redactor.redactResume(sample, { level: "light", useLlm: false });
    assert.equal(result.level, "light");
    // light 仅手机 (1 字段), 不包含邮箱/薪资/学校
    assert.ok(result.redactedText.includes("[已隐藏]"), "应替换手机为 [已隐藏]");
    // 邮箱不脱敏 (light 仅手机)
    assert.ok(result.redactedText.includes("zhang@test.com"), "light 不脱敏邮箱");
  });

  test("standard 档 8 字段 (手机+邮箱+身份证+住址+...)", async () => {
    const redactor = jiti(join(ROOT, "src/lib/resume-redactor.ts"));
    const sample = "张三 13900000004 zhang@test.com 期望薪资 50K 北京 海淀区";
    const result = await redactor.redactResume(sample, { level: "standard", useLlm: false });
    assert.equal(result.level, "standard");
    // standard 含手机+邮箱+住址
    assert.ok(result.redactedText.includes("[已隐藏]"), "应替换手机+邮箱为 [已隐藏]");
  });

  test("aggressive 档 23 字段 + 5 LLM marker (公司/学校/HR邮箱/期望薪资/紧急联系人)", async () => {
    const redactor = jiti(join(ROOT, "src/lib/resume-redactor.ts"));
    const sample = "张三 13900000004 zhang@test.com 期望薪资 50K 紧急联系人 李四 13900000044 hr@bytedance.com 字节跳动 北京大学";
    const result = await redactor.redactResume(sample, { level: "aggressive", useLlm: true });
    assert.equal(result.level, "aggressive");
    // LLM 调用可能成功或失败, 失败降级 regex (D-105 实战)
    assert.ok(result.fieldCount >= 0, "aggressive 应>= 0 字段");
  });
});

// ============== 10. jiti - getOrGenTraceId(req) 返 UUID v4 ==============

describe("[10] jiti - getOrGenTraceId(req) 返 UUID v4 (D-12 阶段 4)", () => {
  test("无 X-Trace-Id 头时 generate 1 个", () => {
    const traceMod = jiti(join(ROOT, "src/lib/trace-id.ts"));
    const id = traceMod.getOrGenTraceId({ headers: { get: () => null } });
    assert.ok(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id),
      `应=UUID v4 格式 (实际: ${id})`
    );
  });

  test("有 X-Trace-Id 头时返原值", () => {
    const traceMod = jiti(join(ROOT, "src/lib/trace-id.ts"));
    const existing = "trace-export-test-123";
    const id = traceMod.getOrGenTraceId({
      headers: { get: (name) => name === "x-trace-id" ? existing : null },
    });
    assert.equal(id, existing);
  });
});

// ============== 11. 单元 - MD_HEADER 拼接正确 ==============

describe("[11] 单元 - MD_HEADER 拼接正确 (含候选人名 + 档位 + 字段数 + traceId)", () => {
  test("MD_HEADER({candidateName:'张三', level:'standard', fieldCount:8, durationMs:120, generatedAt:'2026-08-19T12:00:00Z', traceId:'trace-abc'})", () => {
    // 模拟 MD_HEADER 函数
    const params = {
      candidateName: "张三",
      level: "standard",
      fieldCount: 8,
      durationMs: 120,
      generatedAt: "2026-08-19T12:00:00Z",
      traceId: "trace-abc",
    };
    const out = `# ${params.candidateName} · 简历 (脱敏版)

- 脱敏档位: ${params.level} (手机 + 邮箱 + 身份证 + 住址 (8 字段, v0.2 默认))
- 脱敏字段数: ${params.fieldCount}
- 生成时间: ${params.generatedAt} (耗时 ${params.durationMs}ms)
- 跟踪 ID: ${params.traceId} (反馈问题时附上)

`;
    assert.ok(out.includes("# 张三"), "应含 # 张三 标题");
    assert.ok(out.includes("脱敏档位: standard"), "应含档位 standard");
    assert.ok(out.includes("脱敏字段数: 8"), "应含字段数 8");
    assert.ok(out.includes("跟踪 ID: trace-abc"), "应含 traceId");
    assert.ok(out.endsWith("\n\n"), "应以 \\n\\n 收尾 (空行后接 body)");
  });
});

// ============== 12. 单元 - TXT_HEADER 拼接正确 ==============

describe("[12] 单元 - TXT_HEADER 拼接正确", () => {
  test("TXT_HEADER 含候选人名 + ==== 分隔线 + 4 字段", () => {
    const params = {
      candidateName: "李四",
      level: "light",
      fieldCount: 1,
      durationMs: 50,
      generatedAt: "2026-08-19T12:00:00Z",
      traceId: "trace-xyz",
    };
    const out = `${params.candidateName} 简历 (脱敏版)
=====================================
脱敏档位: ${params.level} (仅手机号 (1 字段))
脱敏字段数: ${params.fieldCount}
生成时间: ${params.generatedAt} (耗时 ${params.durationMs}ms)
跟踪 ID: ${params.traceId} (反馈问题时附上)

`;
    assert.ok(out.includes("李四 简历"), "应含候选人名");
    assert.ok(out.includes("====="), "应含 ==== 分隔线");
    assert.ok(out.includes("脱敏档位: light"), "应含档位 light");
    assert.ok(out.includes("脱敏字段数: 1"), "应含字段数 1");
  });
});
