// AI Hunter · 品聘借鉴第 7 项 · 重复简历三策略 + Excel（CSV）导入中心 回归测试 (2026-12-28)
//
// 覆盖:
//   1) 三策略常量 (skip 默认 / replace 替换且旧简历存附件 / attach 重复存为附件) + 兼容 keep-both
//   2) 品聘 30 字段清单与表头映射 (精确 + 常见别名, 如「所在城市」→ 城市)
//   3) CSV / TSV 解析纯函数 (引号、逗号转义、字段内换行、BOM、TSV 自动识别)
//   4) /api/candidates/import 路由分支与响应字段 { created, skipped, replaced, attached, failed }
//   5) Excel 导入中心页面存在、PageHeader、字段清单、客户端解析与提交约定
//   6) 批量导入卡片策略选择 + 导入中心入口链接 + 既有默认覆盖能力不回退
//
// 运行: node --test tests/candidate-import-strategy.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");
const exists = (rel) => existsSync(path.join(R, rel));

const jiti = getJiti();
const csv = jiti(path.join(R, "lib/csv-parse.ts"));

const API = "app/api/candidates/import/route.ts";
const PAGE = "app/advisor/candidates/import/page.tsx";
const CLIENT = "app/advisor/candidates/import/ImportCenterClient.tsx";
const BATCH = "components/BatchResumeImport.tsx";

const EXPECTED_30 = [
  "姓名", "公司", "职位", "邮箱", "手机", "出生日期", "城市", "工作年限", "行业", "职能",
  "教育经历", "工作经历", "性别", "主题", "语言能力", "目前年薪", "电话", "户口所在地", "婚姻状况", "简历来源",
  "学历", "培训经历", "部门", "期望工资", "标签", "期望工作地点", "备注", "学校", "QQ", "微信",
];

describe("1) 重复简历三策略常量 (品聘口径)", () => {
  test("三种策略 + 默认 skip + 兼容 keep-both", () => {
    assert.deepEqual(csv.DUPLICATE_STRATEGIES, ["skip", "replace", "attach"], "三策略顺序: skip / replace / attach");
    assert.equal(csv.DEFAULT_DUPLICATE_STRATEGY, "skip", "默认策略必须是重复不入库 (skip)");
    assert.equal(csv.DUPLICATE_STRATEGY_OPTIONS.length, 3, "界面下拉应有 3 个选项");
    assert.deepEqual(
      csv.DUPLICATE_STRATEGY_OPTIONS.map((o) => o.value),
      ["skip", "replace", "attach"],
      "选项顺序与常量一致",
    );
    const skip = csv.DUPLICATE_STRATEGY_OPTIONS.find((o) => o.value === "skip");
    assert.ok(skip.label.includes("默认") && skip.label.includes("不入库"), "skip 选项应标明默认/不入库");
    const replace = csv.DUPLICATE_STRATEGY_OPTIONS.find((o) => o.value === "replace");
    assert.ok(replace.label.includes("替换") && replace.label.includes("附件"), "replace 选项应说明替换且原简历存附件");
    const attach = csv.DUPLICATE_STRATEGY_OPTIONS.find((o) => o.value === "attach");
    assert.ok(attach.label.includes("附件") && attach.label.includes("不覆盖"), "attach 选项应说明存为附件不覆盖正文");
    for (const o of csv.DUPLICATE_STRATEGY_OPTIONS) {
      assert.ok(o.desc && o.desc.length > 6, `${o.value} 应有说明文案`);
    }
  });

  test("normalizeDuplicateStrategy: 缺省/未知走默认 skip, keep-both 保留兼容", () => {
    assert.equal(csv.normalizeDuplicateStrategy(undefined), "skip");
    assert.equal(csv.normalizeDuplicateStrategy(""), "skip");
    assert.equal(csv.normalizeDuplicateStrategy("whatever"), "skip");
    assert.equal(csv.normalizeDuplicateStrategy("skip"), "skip");
    assert.equal(csv.normalizeDuplicateStrategy("replace"), "replace");
    assert.equal(csv.normalizeDuplicateStrategy("ATTACH"), "attach");
    assert.equal(csv.normalizeDuplicateStrategy("keep-both"), "keep-both", "现有去重策略 3 需保留兼容");
    assert.equal(csv.LEGACY_KEEP_BOTH_STRATEGY, "keep-both");
  });
});

describe("2) 品聘 30 字段清单 + 表头映射 (精确 + 别名)", () => {
  test("字段数量 = 30, 中文名与任务清单逐字一致, key 不重复", () => {
    assert.equal(csv.IMPORT_FIELDS.length, 30, "应有 30 个字段");
    assert.deepEqual(csv.IMPORT_FIELD_LABELS, EXPECTED_30, "30 个字段中文名与清单一致");
    const keys = new Set(csv.IMPORT_FIELDS.map((f) => f.key));
    assert.equal(keys.size, 30, "规范 key 不能重复");
  });

  test("matchColumns: 精确表头与常见别名都能命中, 未命中列进入 unmatchedHeaders", () => {
    const res = csv.matchColumns(["姓名", "所在城市", "当前公司", "手机号", "期望薪资", "微信号", "公司规模"]);
    assert.equal(res.hasNameColumn, true, "应命中姓名列");
    assert.deepEqual(res.matchedKeys, ["name", "location", "currentCompany", "phone", "expectedSalary", "wechat"]);
    assert.deepEqual(res.matchedLabels, ["姓名", "公司", "手机", "城市", "期望工资", "微信"]);
    assert.deepEqual(res.unmatchedHeaders, ["公司规模"], "未识别的列应列出来 (忽略不阻塞)");
    assert.equal(res.missingLabels.length, 24, "剩余 24 个字段未出现");
    assert.ok(!res.missingLabels.includes("姓名"), "已命中的字段不应出现在缺失清单");
  });

  test("matchColumns: 同一字段被多列命中时仅第一列生效", () => {
    const res = csv.matchColumns(["姓名", "名字", "公司"]);
    const cols = res.columns;
    assert.equal(cols[0].fieldKey, "name");
    assert.equal(cols[1].fieldKey, "name");
    assert.equal(cols[1].ignored, true, "第二列应标 ignored");
    assert.deepEqual(res.matchedKeys, ["name", "currentCompany"]);
  });

  test("普通未知表头不命中", () => {
    assert.equal(csv.matchHeaderField("随便一列"), null);
    assert.equal(csv.matchHeaderField(""), null);
    assert.equal(csv.matchHeaderField("q q").key, "qq", "归一化会去掉空格");
  });
});

describe("3) CSV / TSV 解析纯函数", () => {
  test("parseTable: 带引号字段、逗号转义、双引号转义、字段内换行", () => {
    const text = '姓名,公司,备注\n"张三","ACME, Inc.","他说""你好""\n第二行"\n李四, Beta ,正常\n';
    const rows = csv.parseTable(text);
    assert.equal(rows.length, 3, "表头 + 2 行数据");
    assert.deepEqual(rows[0], ["姓名", "公司", "备注"]);
    assert.deepEqual(rows[1], ["张三", "ACME, Inc.", '他说"你好"\n第二行']);
    assert.deepEqual(rows[2], ["李四", " Beta ", "正常"]);
  });

  test("parseTable: 自动识别 TSV (制表符) 并去掉 BOM / 丢弃空行", () => {
    const text = "\uFEFF姓名\t公司\t职位\r\n王五\tBeta\t架构师\r\n\r\n";
    assert.equal(csv.detectDelimiter(text), "\t", "首行制表符多于逗号应判定为 TSV");
    const rows = csv.parseTable(text);
    assert.equal(rows.length, 2, "空行应被丢弃");
    assert.deepEqual(rows[0], ["姓名", "公司", "职位"]);
    assert.deepEqual(rows[1], ["王五", "Beta", "架构师"]);
  });

  test("tableToCandidates: 表头映射 + 数据行归一 (trim, 只保留命中字段)", () => {
    const text = '姓名,所在城市,公司,备注\n 张三 ,上海, ACME , 第一行\n李四,北京,,'; // 李四只有姓名+城市
    const table = csv.parseTable(text);
    const result = csv.tableToCandidates(table);
    assert.equal(result.totalRows, 2);
    assert.equal(result.rows[0].rowNumber, 2, "数据行号从 2 开始 (第 1 行是表头)");
    assert.deepEqual(result.rows[0].values, {
      name: "张三",
      location: "上海",
      currentCompany: "ACME",
      remark: "第一行",
    });
    assert.deepEqual(result.rows[1].values, { name: "李四", location: "北京" });
  });

  test("normalizeImportRow: 中文表头 / 别名归一成规范 key, 扩展字段原样保留", () => {
    const row = csv.normalizeImportRow({
      姓名: "赵六",
      所在城市: "深圳",
      当前职位: "CTO",
      期望工资: "80-100K",
      手机号: "13900000006",
      skills: "战略,管理",
      currentCompany: "",
    });
    assert.equal(row.name, "赵六");
    assert.equal(row.location, "深圳");
    assert.equal(row.currentPosition, "CTO");
    assert.equal(row.expectedSalary, "80-100K");
    assert.equal(row.phone, "13900000006");
    assert.equal(row.skills, "战略,管理", "未识别的扩展字段应保留");
    assert.equal(row.currentCompany, undefined, "空值不写入");
  });
});

describe("4) 导入 API 分支与响应 (静态断言)", () => {
  const src = read(API);

  test("鉴权 + workspace 隔离 + ownerId=当前用户 + 默认 source=ColdCall / candidateType=resume", () => {
    assert.ok(src.includes("requireUser(req)"), "必须 session 鉴权");
    assert.ok(src.includes("authErrorResponse(e)"), "鉴权失败统一返回 401");
    assert.ok(src.includes("workspaceId"), "必须按 workspace 隔离");
    assert.ok(src.includes("ownerId: me.id"), "ownerId 必须是当前登录用户");
    assert.ok(src.includes('const DEFAULT_SOURCE = "ColdCall"'), "默认 source=ColdCall");
    assert.ok(src.includes('candidateType: "resume"'), "默认 candidateType=resume");
    assert.ok(src.includes("workspaceId: ctx.workspaceId"), "查重/写入都带当前 workspace");
  });

  test("三策略分支齐全 (skip/replace/attach) + 兼容 keep-both", () => {
    assert.ok(src.includes('strategy === "skip"'), "默认分支: 重复不入库 (跳过并报告)");
    assert.ok(src.includes('strategy === "replace"'), "选项 A 分支: 替换旧简历");
    assert.ok(src.includes('strategy === "attach"'), "选项 B 分支: 重复存为附件");
    assert.ok(src.includes('strategy === "keep-both"'), "保留现有去重策略 3 兼容");
    assert.ok(src.includes("normalizeDuplicateStrategy") || src.includes("normalizeDuplicateStrategy("), "策略走统一归一化");
    assert.ok(src.includes("dedupCandidate("), "重复检测复用 dedupCandidate");
    assert.ok(src.includes("buildOverwriteData("), "replace 分支复用覆盖写库字段归一");
    assert.ok(src.includes("archiveResumeTextAsAttachment("), "replace/attach 分支把简历存成 CandidateAttachment 附件");
    assert.ok(src.includes("rawResumeHistory"), "attach/keep-both 写入历史版本");
    const replaceBlock = src.slice(src.indexOf('if (strategy === "replace")'), src.indexOf('if (strategy === "attach")'));
    assert.ok(replaceBlock.includes('label: "旧简历"'), "replace 把原简历存成「旧简历」附件");
    const attachBlock = src.slice(src.indexOf('if (strategy === "attach")'), src.indexOf('if (strategy === "keep-both")'));
    assert.ok(attachBlock.includes("resumeTextFor(parsed)"), "attach 把新简历原文存成附件/历史");
    assert.ok(attachBlock.includes('label: "重复简历"'), "attach 附件标签为「重复简历」");
  });

  test("响应包含 created / skipped / replaced / attached / failed", () => {
    for (const k of ["created", "skipped", "replaced", "attached", "failed"]) {
      assert.ok(new RegExp(`\\b${k}:\\s*${k}Count`).test(src), `响应需返回 ${k} 计数`);
    }
    assert.ok(src.includes("summary:"), "同时给出 summary 汇总对象");
    assert.ok(src.includes("results"), "结果明细数组");
    assert.ok(src.includes('action: "skipped"'), "跳过明细动作");
    assert.ok(src.includes('action: "replaced"'), "替换明细动作");
    assert.ok(src.includes('action: "attached"'), "附件明细动作");
    assert.ok(src.includes('action: "failed"'), "失败明细动作");
  });

  test("路由无模块级顶层 await (jiti 可直接 import)", () => {
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
    assert.ok(!/^(const|let) \w+ = await /m.test(code), "Route 不能有顶层 await");
  });
});

describe("5) Excel 导入中心页面与客户端", () => {
  test("页面存在: PageHeader「Excel 导入中心」+ 30 字段清单 + CSV/TSV 说明", () => {
    assert.ok(exists(PAGE), "src/app/advisor/candidates/import/page.tsx 应存在");
    const src = read(PAGE);
    assert.ok(src.includes("PageHeader"), "页面必须接 PageHeader");
    assert.ok(src.includes('title="Excel 导入中心"'), "页面标题应为「Excel 导入中心」");
    assert.ok(src.includes("CSV / TSV"), "说明应提到支持 CSV / TSV");
    assert.ok(src.includes("另存为"), "说明应提示 Excel 另存为 CSV / TSV");
    assert.ok(src.includes("IMPORT_FIELDS"), "字段清单来自统一 30 字段常量");
    assert.ok(src.includes("30 个字段"), "页面应写明 30 个字段");
    assert.ok(src.includes("ImportCenterClient"), "渲染客户端上传/预览组件");
  });

  test("客户端: FileReader 解析 CSV/TSV、字段映射预览前 10 行、确认后 POST JSON 到导入 API", () => {
    assert.ok(exists(CLIENT), "ImportCenterClient.tsx 应存在");
    const src = read(CLIENT);
    assert.ok(src.includes("FileReader"), "客户端用 FileReader 读文件");
    assert.ok(src.includes("parseTable"), "复用 CSV/TSV 解析纯函数");
    assert.ok(src.includes("tableToCandidates"), "复用表头映射");
    assert.ok(src.includes("PREVIEW_LIMIT = 10"), "预览前 10 行");
    assert.ok(src.includes("RESULT_DETAIL_LIMIT = 50"), "结果明细限 50 条");
    assert.ok(src.includes('fetch("/api/candidates/import"'), "提交到 /api/candidates/import");
    assert.ok(src.includes("dedupStrategy: strategy"), "策略随请求提交");
    assert.ok(src.includes('source: "ColdCall"'), "默认来源 ColdCall");
    assert.ok(src.includes("DUPLICATE_STRATEGY_OPTIONS"), "策略选择用统一选项");
    assert.ok(src.includes("xlsx"), "应明确提示不支持 xlsx 二进制, 另存为 CSV");
    for (const k of ["created", "skipped", "replaced", "attached", "failed"]) {
      assert.ok(src.includes(`label="${k === "created" ? "新建成功" : k === "skipped" ? "已跳过（重复）" : k === "replaced" ? "已替换（旧简历存附件）" : k === "attached" ? "已存为附件" : "失败"}"`) || src.includes(k), `结果区应展示 ${k}`);
    }
  });

  test("新文件不使用内联 style / 硬编码色值", () => {
    for (const rel of [PAGE, CLIENT]) {
      const raw = read(rel);
      assert.ok(!raw.includes("style={{"), `${rel} 不允许新增内联 style`);
      assert.ok(!/#[0-9a-fA-F]{6}\b/.test(raw), `${rel} 不允许硬编码 hex 色值`);
    }
  });
});

describe("6) 批量导入卡片: 策略选择 + 导入中心入口 + 默认行为不回退", () => {
  const src = read(BATCH);

  test("有策略选择下拉与三选项, 默认 skip", () => {
    assert.ok(src.includes("DUPLICATE_STRATEGY_OPTIONS"), "批量卡片应引入三策略选项");
    assert.ok(src.includes("DEFAULT_DUPLICATE_STRATEGY"), "默认策略走常量");
    assert.ok(src.includes("重复简历处理策略"), "界面应有策略选择标签");
    assert.ok(src.includes("setStrategy"), "策略可切换");
  });

  test("有到 /advisor/candidates/import 的入口链接", () => {
    assert.ok(src.includes('href="/advisor/candidates/import"'), "批量卡片应链接到 Excel 导入中心");
    assert.ok(src.includes("Excel 导入中心"), "链接文案为 Excel 导入中心");
  });

  test("replace/attach 贯通到 /api/candidates/import; 默认路径与旧覆盖能力保留", () => {
    assert.ok(src.includes('fetch("/api/candidates/import"'), "重复行在 replace/attach 下走新导入 API");
    assert.ok(src.includes("dedupStrategy: strategy"), "请求带 dedupStrategy");
    // 既有默认行为 (2026-12-18 覆盖旧档案) 不应回退
    assert.ok(src.includes("window.confirm("), "默认覆盖前仍确认");
    assert.ok(src.includes("旧简历原文会存进历史"), "默认覆盖确认文案保留");
    assert.ok(src.includes('mode: "update"') && src.includes("candidateId: overwriteId"), "默认重复行仍可 mode=update 覆盖");
    assert.ok(src.includes('mode: "create"'), "不重复行仍走 mode=create");
    assert.ok(src.includes("updatedExisting: !!overwriteId"), "默认覆盖记录 updatedExisting");
    assert.ok(src.includes("已覆盖更新"), "默认覆盖状态文案保留");
    assert.ok(src.includes("覆盖更新选中的"), "默认覆盖按钮文案保留");
    assert.ok(src.includes("const canPick = it.status === \"done\" && !it.imported && hasName && (!dup || !!dupId);"), "重复行仍可手动勾选");
  });
});
