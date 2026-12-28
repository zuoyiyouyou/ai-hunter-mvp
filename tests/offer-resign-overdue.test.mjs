// AI Hunter · 优化项 3: Offer 接受后到入职之间的子状态 (离职办理中 / 逾期未入职) (2026-12-27)
//
// 本文件锁:
//   1) PATCH /api/advisor/offers/[id]: 支持 body.resignStatus (resigning/done/null|""),
//      仅当前 status === "accepted" 允许, 非法值 400 invalid_resign_status; 只传 resignStatus 也能走通;
//      既有 canEditOffer / VALID_STATUS / statusHistory / linkAndAdvance 断言保留
//   2) GET /api/advisor/offers: 列表查询返回 resignStatus (无 select 时 include 返回全部标量)
//   3) Offer 列表 UI: accepted 行展示「离职办理中」「已离职」Tag + 「标记离职办理中」「标记已离职」按钮
//   4) GET /api/post-hire/candidates: upcoming 项含 resignStatus / overdue / daysToStart; 响应含 overdueCount;
//      响应字面量结尾仍是 upcoming 后换行闭括号, 既有字段保留
//   5) /post-hire 页面「预计上班人员」卡片: 逾期 danger Tag「逾期未入职」+「已逾期 N 天」、离职子状态 Tag、逾期计数;
//      既有断言字符串原样保留
//   6) 改动文件不硬编码色值 / 无 emoji / 不新增 CSS 文件
//
// 运行: node --test tests/offer-resign-overdue.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const OFFERS_API = "src/app/api/advisor/offers/route.ts";
const OFFER_ID_API = "src/app/api/advisor/offers/[id]/route.ts";
const OFFER_ACTIONS = "src/app/advisor/offers/OfferRowActions.tsx";
const OFFER_PAGE = "src/app/advisor/offers/page.tsx";
const POST_HIRE_API = "src/app/api/post-hire/candidates/route.ts";
const POST_HIRE_PAGE = "src/app/post-hire/page.tsx";

describe("Offer PATCH resignStatus 子状态 (2026-12-27)", () => {
  test("1) 支持 resignStatus: 仅 accepted 可改, 非法值 400 invalid_resign_status, 可清空", () => {
    const code = stripComments(read(OFFER_ID_API));
    assert.ok(code.includes("VALID_RESIGN_STATUS"), "应有 VALID_RESIGN_STATUS 白名单");
    assert.ok(code.includes('"resigning"') && code.includes('"done"'), "合法值含 resigning / done");
    assert.ok(code.includes("body.resignStatus !== undefined"), "PATCH 应识别 resignStatus 字段");
    assert.ok(/offer\.status\s*!==\s*"accepted"/.test(code), "仅数据库当前 status 为 accepted 时允许改 resignStatus");
    assert.ok(code.includes('error: "invalid_resign_status"'), "非 accepted 或非法值 400 invalid_resign_status");
    assert.ok(/resignStatus\s*=\s*null/.test(code), "null 或空串可清空 resignStatus");
    assert.ok(/data\.resignStatus\s*=\s*rs/.test(code), "通过 data.resignStatus 走 prisma offer.update");
    assert.ok(code.includes("prisma as any).offer.update"), "仍用 prisma 更新 Offer");
    // 只传 resignStatus 时也应走通: data 判空在 resignStatus 赋值之后
    const idxResign = code.indexOf("body.resignStatus !== undefined");
    const idxNoFields = code.indexOf("no_fields");
    assert.ok(idxResign > 0 && idxNoFields > idxResign, "resignStatus 写入 data 应在 no_fields 判空之前");
    // 既有断言保留
    assert.ok(code.includes("canEditOffer"), "canEditOffer 保留");
    assert.ok(code.includes("VALID_STATUS"), "VALID_STATUS 保留");
    assert.ok(code.includes("statusHistory"), "statusHistory 保留");
    assert.ok(code.includes("linkAndAdvance"), "linkAndAdvance 联动保留");
    assert.ok(code.includes("[offer PATCH pipeline]") && /catch\s*\(/.test(code), "pipeline catch 兜底保留");
    assert.ok(!/invoiced[\s\S]{0,40}toStage/.test(code), "invoiced 不应改阶段");
  });

  test("2) GET /api/advisor/offers 列表查询返回 resignStatus", () => {
    const code = stripComments(read(OFFERS_API));
    // 列表查询走 include 未用 select 时 Prisma 返回全部标量字段 (含 resignStatus);
    // 若未来改成 select, 必须显式带上 resignStatus
    const getBody = code.slice(code.indexOf("export async function GET"), code.indexOf("export async function POST"));
    const getFindMany = getBody.slice(getBody.indexOf("offer.findMany"), getBody.indexOf("orderBy"));
    const hasTopLevelSelect = /^\s{4}select:\s*\{/m.test(getFindMany);
    assert.ok(getFindMany.includes("include:") && !hasTopLevelSelect, "列表查询仍用 include (返回全部标量, 含 resignStatus)");
    assert.ok(!hasTopLevelSelect || getFindMany.includes("resignStatus"), "若改为 select 必须显式带 resignStatus");
    assert.ok(code.includes('status: "draft"'), "既有: 新建默认草稿");
    assert.ok(code.includes("createdById: me.id"), "既有: 创建人");
    assert.ok(code.includes("{ status: 201 }"), "既有: 201");
    assert.ok(code.includes("clientId: project.clientId"), "既有: 客户从项目带出");
  });
});

describe("Offer 列表 UI 离职办理子状态 (2026-12-27)", () => {
  test("1) OfferRowActions: accepted 行提供「标记离职办理中」「标记已离职」按钮, PATCH resignStatus", () => {
    const code = stripComments(read(OFFER_ACTIONS));
    assert.ok(code.includes('offer.status === "accepted"'), "仅 accepted 的 Offer 展示标记按钮");
    assert.ok(code.includes("标记离职办理中"), "按钮: 标记离职办理中");
    assert.ok(code.includes("标记已离职"), "按钮: 标记已离职");
    assert.ok(code.includes('submitResign("resigning")') && code.includes('submitResign("done")'), "按钮触发对应 resignStatus");
    assert.ok(/body:\s*JSON\.stringify\(\{\s*resignStatus:\s*nextResign\s*\}\)/.test(code), "PATCH 只传 resignStatus");
    assert.ok(code.includes('method: "PATCH"'), "走 PATCH");
    assert.ok(code.includes("router.refresh()"), "成功后刷新");
    assert.ok(code.includes("resignStatus?: string | null"), "OfferRow 接口含 resignStatus");
    for (const s of ["draft", "issued", "accepted", "invoiced", "closed"]) {
      assert.ok(code.includes(`"${s}"`), `既有状态选项保留 ${s}`);
    }
  });

  test("2) Offer 列表页: accepted 且 resignStatus 显示「离职办理中」「已离职」Tag, 传参给行操作", () => {
    const code = stripComments(read(OFFER_PAGE));
    assert.ok(code.includes('o.resignStatus === "resigning"'), "判定 resigning");
    assert.ok(code.includes("离职办理中"), "Tag: 离职办理中");
    assert.ok(code.includes('o.resignStatus === "done"'), "判定 done");
    assert.ok(code.includes("已离职"), "Tag: 已离职");
    assert.ok(code.includes("resignStatus: o.resignStatus ?? null"), "传给 OfferRowActions");
    assert.ok(/<Tag\s+tone="[a-z]+"\s+size="sm">/.test(code), "用 DS Tag, 不硬编码色值");
    assert.ok(!/include:\s*\{/.test(code), "既有: 不用嵌套 include");
    for (const label of ["草稿", "已发出", "已接受", "已开票", "已关闭"]) {
      assert.ok(code.includes(label), `既有状态中文映射保留 ${label}`);
    }
  });
});

describe("预计上班 API 逾期判定与离职子状态 (2026-12-27)", () => {
  test("1) upcoming 项含 resignStatus / overdue / daysToStart + 响应含 overdueCount", () => {
    const code = stripComments(read(POST_HIRE_API));
    assert.ok(code.includes("resignStatus: true"), "Offer 查询 select 应取 resignStatus");
    assert.ok(code.includes("resignStatus: o.resignStatus ?? null"), "upcoming 项带 resignStatus 原值或 null");
    assert.ok(code.includes("overdue"), "upcoming 项带 overdue");
    assert.ok(/startMs\s*!==\s*null\s*&&\s*startMs\s*<\s*nowMs/.test(code), "overdue = startDate 存在且早于当前时间");
    assert.ok(code.includes("daysToStart"), "upcoming 项带 daysToStart");
    assert.ok(/daysToStart\s*=\s*startMs\s*===\s*null\s*\?\s*null/.test(code), "startDate 为空 daysToStart 为 null");
    assert.ok(code.includes("overdueCount"), "响应含 overdueCount");
    assert.ok(/upcoming\.filter\(\(u:\s*any\)\s*=>\s*u\.overdue\)\.length/.test(code), "overdueCount 由 upcoming overdue 统计");
    // 响应字面量结尾: overdueCount 在 upcoming 之前, upcoming 后换行闭括号
    assert.ok(/upcoming,\s*\n\s*\}\)/.test(code), "响应字面量结尾仍是 upcoming 后换行闭括号");
    const idxOverdueCount = code.indexOf("overdueCount,");
    const idxUpcomingResp = code.indexOf("\n    upcoming,\n");
    assert.ok(idxOverdueCount > 0 && idxUpcomingResp > idxOverdueCount, "overdueCount 在 upcoming 之前, 不在之后");
    // 既有断言保留
    assert.ok(code.includes('status: "accepted"'), "既有: 查 accepted Offer");
    assert.ok(code.includes("stage: { in: ["), "既有: 排除已入职");
    assert.ok(code.includes('"hired"') && code.includes('"onJob"'), "既有: hired/onJob");
    assert.ok(code.includes("Number.POSITIVE_INFINITY"), "既有: null startDate 排后");
    for (const f of ["offerId", "candidateId", "name", "position", "salary", "startDate", "projectId", "projectTitle"]) {
      assert.ok(code.includes(f + ":"), "既有 upcoming 项字段 " + f);
    }
    assert.ok(code.includes("ok: true"), "既有 ok");
    assert.ok(code.includes("total: items.length"), "既有 total");
    assert.ok(code.includes("byStatus"), "既有 byStatus");
    assert.ok(code.includes("items,"), "既有 items");
  });
});

describe("/post-hire 页面预计上班人员卡片 (2026-12-27)", () => {
  test("1) 逾期显示「逾期未入职」「已逾期 N 天」, 离职子状态 Tag, 标题旁逾期计数", () => {
    const code = stripComments(read(POST_HIRE_PAGE));
    assert.ok(code.includes("逾期未入职"), "逾期 danger Tag: 逾期未入职");
    assert.ok(/tone="danger"[^>]*>逾期未入职|tone="danger"[\s\S]{0,30}逾期未入职/.test(code), "逾期未入职用 danger tone");
    assert.ok(code.includes("已逾期"), "显示已逾期 N 天");
    assert.ok(code.includes("overdueCount"), "区块标题旁显示逾期计数");
    assert.ok(/overdueCount\s*>\s*0/.test(code), "仅有逾期时显示计数");
    assert.ok(code.includes('u.resignStatus === "resigning"'), "判定 resigning");
    assert.ok(code.includes('u.resignStatus === "done"'), "判定 done");
    assert.ok(code.includes("离职办理中"), "Tag: 离职办理中");
    assert.ok(code.includes("已离职"), "Tag: 已离职");
    assert.ok(code.includes("overdue: boolean"), "UpcomingOffer 类型含 overdue");
    assert.ok(code.includes("daysToStart: number | null"), "UpcomingOffer 类型含 daysToStart");
    assert.ok(code.includes("resignStatus: string | null"), "UpcomingOffer 类型含 resignStatus");
    // 既有断言字符串原样保留
    for (const s of [
      "setUpcoming(j.upcoming || [])",
      "formatLocalDate",
      "formatSalaryWan",
      "暂无",
      "{u.name",
      "u.position",
      "u.projectTitle",
      "u.startDate",
      "u.salary",
      "upcoming",
      "预计上班",
      "Offer 已接受未入职",
      "SCENARIO_LABELS",
      "ALL_SCENARIOS",
      "byStatus",
      "ai-modal",
    ]) {
      assert.ok(code.includes(s), "既有页面断言保留: " + s);
    }
  });
});

describe("规范: 改动文件无硬编码色值 / 无 emoji / 无新 CSS import (2026-12-27)", () => {
  test("1) 六个改动文件均通过卫生检查", () => {
    for (const rel of [OFFERS_API, OFFER_ID_API, OFFER_ACTIONS, OFFER_PAGE, POST_HIRE_API, POST_HIRE_PAGE]) {
      const code = stripComments(read(rel));
      const hex = code.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
      assert.deepEqual(hex, [], rel + " 硬编码色值: " + hex.join(","));
      const rgb = code.match(/\brgba?\(/g) || [];
      assert.deepEqual(rgb, [], rel + " 硬编码 rgb/rgba");
      const emoji = code.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu) || [];
      assert.deepEqual(emoji, [], rel + " 含 emoji: " + emoji.join(""));
      assert.ok(!/import\s+["'][^"']+\.css["']/.test(code), rel + " 不应 import CSS 文件");
    }
  });
});
