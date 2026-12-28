// AI Hunter · 多候选人批量日历 测试 (D1 #9 v2.1 升级 / T2.2 飞书做深)
// 运行: npx tsx tests/multi-calendar-sync.test.mjs
//       (绕过 next dev server, 直接 import TS 函数 + mock lark-cli)
//
// 覆盖 (7 个 case):
//   1) 候选人数 > 30 → 拒绝
//   2) 入参校验: 缺 startTime / endTime
//   3) 入参校验: 时间无法解析
//   4) buildEventInput: attendees 自动包含 (候选人 + owner + 项目负责人 + 维护者)
//   5) buildEventInput: offsetMinutes 候选人之间时间间隔
//   6) syncBatchInterviews: mock lark-cli 成功 → 全部 created
//   7) syncBatchInterviews: 缺 scope → 单个 scope_missing, 不阻塞其他
//   8) syncBatchInterviews: 部分失败 (混合 ok + fail)
//
// 设计: 跟 feishu-calendar.test.mjs 同模式 (LARK_CLI_BIN mock)

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, chmodSync, unlinkSync, existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// ============== Mock lark-cli (动态控制成功/失败) ==============
const mockDir = mkdtempSync(join(tmpdir(), "lark-cli-mock-multi-"));
const mockScript = join(mockDir, "lark-cli-mock.sh");

// mock 行为由 MOCK_CALENDAR_MODE 环境变量控制:
//   - "ok"   → 返成功 (含 event_id)
//   - "scope_missing" → 返 99991663 权限错
//   - "mixed" → 第 1,3 个返 ok, 第 2 个返 scope_missing (按 stdin/args)
//   - "fail"  → 返其他错误
const MOCK_SCRIPT_CONTENT = `#!/bin/bash
# Mock lark-cli - 行为由 MOCK_CALENDAR_MODE 控制
# 注意: Promise.all 并行调用时, 多个 lark-cli 进程同时读 state file 会竞态
# 所以混合模式用 summary 里的候选人姓名判定 (陈思远 → scope_missing, 其他 → ok)
MODE="\${MOCK_CALENDAR_MODE:-ok}"

if echo "$*" | grep -q "calendar"; then
  if [ "$MODE" = "ok" ]; then
    if echo "$*" | grep -q "+create"; then
      # 从 summary 提取候选人姓名作为 event_id
      CANDIDATE=$(echo "$*" | grep -oE -- "--summary '[^']*'" | head -1 | sed "s/--summary '面试 · //;s/ ·.*//")
      echo '{"ok":true,"code":0,"data":{"event":{"id":"evt_mock_'$RANDOM'","url":"https://example.com/evt_'$RANDOM'","candidate":"'$CANDIDATE'"}}}'
    else
      echo '{"ok":true,"code":0,"data":{"calendars":[]}}'
    fi
  elif [ "$MODE" = "scope_missing" ]; then
    echo '{"ok":false,"code":99991663,"msg":"permission denied (mock)"}'
  elif [ "$MODE" = "mixed" ]; then
    if echo "$*" | grep -q "+create"; then
      # mixed 模式: 陈思远 (c-2) → scope_missing, 其他 → ok
      if echo "$*" | grep -q "陈思远"; then
        echo '{"ok":false,"code":99991663,"msg":"permission denied (mock mixed)"}'
      else
        echo '{"ok":true,"code":0,"data":{"event":{"id":"evt_mock_mixed_'$RANDOM'"}}}'
      fi
    else
      echo '{"ok":true,"code":0,"data":{"calendars":[]}}'
    fi
  elif [ "$MODE" = "fail" ]; then
    if echo "$*" | grep -q "+create"; then
      echo '{"ok":false,"code":99991400,"msg":"bad request (mock)"}'
    else
      echo '{"ok":true,"code":0,"data":{"calendars":[]}}'
    fi
  else
    echo '{"ok":true,"code":0}'
  fi
  exit 0
fi
echo '{"ok":true,"code":0}'
exit 0
`;
writeFileSync(mockScript, MOCK_SCRIPT_CONTENT, { mode: 0o755 });
chmodSync(mockScript, 0o755);

// LARK_CLI_BIN 必须在 import 前设置
process.env.LARK_CLI_BIN = mockScript;
// 兜底 attendees 用
process.env.FEISHU_AI_HUNTER_USER_OPEN_ID = "ou_self_mulan_bot";

// dynamic import
const { loadTsModule } = await import("./_jiti-helper.mjs");
const {
  syncBatchInterviews,
  loadCandidatesMeta,
  buildEventInput,
} = await loadTsModule("src/lib/multi-calendar-sync.ts");
const { checkCalendarScopes } = await loadTsModule("src/lib/feishu-calendar.ts");

// ============== Test fixtures ==============
const CANDIDATES = [
  { id: "c-1", name: "王晓明", feishuUserId: "ou_c1", ownerFeishuUserId: "ou_u1", ownerName: "王林" },
  { id: "c-2", name: "陈思远", feishuUserId: undefined, ownerFeishuUserId: "ou_u1", ownerName: "王林" },
  { id: "c-3", name: "张明", feishuUserId: "ou_c3", ownerFeishuUserId: undefined, ownerName: undefined },
];

const FUTURE_START = (() => {
  const d = new Date();
  d.setDate(d.getDate() + 7);
  d.setHours(14, 0, 0, 0);
  return d.toISOString();
})();
const FUTURE_END = (() => {
  const d = new Date();
  d.setDate(d.getDate() + 7);
  d.setHours(15, 0, 0, 0);
  return d.toISOString();
})();

// ============== ① 候选人数 > 30 拒绝 ==============
describe("syncBatchInterviews 数量限制", () => {
  test("> 30 个候选人 → 返 too_many, 全 skipped", async () => {
    const bigCandidates = Array.from({ length: 31 }, (_, i) => ({
      id: `c-big-${i}`,
      name: `候选人 ${i}`,
    }));
    const r = await syncBatchInterviews(bigCandidates, "proj-001", FUTURE_START, FUTURE_END);
    assert.equal(r.total, 31);
    assert.equal(r.success, 0);
    assert.equal(r.failed, 31);
    assert.ok(r.events.every((e) => e.status === "skipped"));
    assert.ok(r.events.every((e) => e.error === "too_many"));
    console.log(`  ✓ 31 个候选人全 skipped (too_many)`);
  });

  test("= 0 个候选人 → 返空结果", async () => {
    const r = await syncBatchInterviews([], "proj-001", FUTURE_START, FUTURE_END);
    assert.equal(r.total, 0);
    assert.equal(r.success, 0);
    assert.equal(r.failed, 0);
    assert.equal(r.events.length, 0);
    console.log(`  ✓ 0 个候选人 → 空结果`);
  });
});

// ============== ② 入参校验: 缺 startTime / endTime ==============
describe("syncBatchInterviews 时间校验", () => {
  test("缺 startTime → 全 skipped (missing_time)", async () => {
    const r = await syncBatchInterviews(CANDIDATES, "proj-001", "", FUTURE_END);
    assert.equal(r.failed, 3);
    assert.ok(r.events.every((e) => e.error === "missing_time"));
    console.log(`  ✓ 缺 startTime → 3 个 skipped`);
  });

  test("时间无法解析 → 全 skipped (invalid_time)", async () => {
    const r = await syncBatchInterviews(CANDIDATES, "proj-001", "not-a-date", FUTURE_END);
    assert.equal(r.failed, 3);
    assert.ok(r.events.every((e) => e.error === "invalid_time"));
    console.log(`  ✓ 无效时间 → 3 个 skipped`);
  });
});

// ============== ④ buildEventInput attendees 自动包含 ==============
describe("buildEventInput attendees 拼接", () => {
  test("应包含 候选人 + owner + 项目负责人 + 维护者自己 (去重)", () => {
    const input = buildEventInput({
      candidate: CANDIDATES[0],
      projectTitle: "AI 架构师",
      projectClient: "字节",
      projectOwnerFeishuId: "ou_proj_owner",
      startTime: FUTURE_START,
      endTime: FUTURE_END,
      position: "P7",
    });
    // candidates[0]: feishuUserId=ou_c1, ownerFeishuUserId=ou_u1
    // + project owner ou_proj_owner
    // + self ou_self_mulan_bot
    const expected = new Set([
      "ou_c1",
      "ou_u1",
      "ou_proj_owner",
      "ou_self_mulan_bot",
    ]);
    const actual = new Set(input.attendees);
    assert.equal(actual.size, expected.size, `attendees 数量应 ${expected.size}, 实际 ${actual.size}: ${[...actual].join(",")}`);
    for (const id of expected) {
      assert.ok(actual.has(id), `attendees 应含 ${id}`);
    }
    assert.ok(input.summary?.includes("王晓明"));
    assert.ok(input.summary?.includes("P7"));
    console.log(`  ✓ attendees [${input.attendees.length}]: ${input.attendees.join(", ")}`);
  });

  test("去重: 候选人 owner == 项目负责人时, attendees 不重复", () => {
    const input = buildEventInput({
      candidate: CANDIDATES[0],
      projectTitle: "T",
      projectClient: "C",
      projectOwnerFeishuId: "ou_u1", // 跟 candidate.ownerFeishuUserId 一样
      startTime: FUTURE_START,
      endTime: FUTURE_END,
    });
    const actual = new Set(input.attendees);
    assert.equal(actual.size, input.attendees.length, "attendees 应去重");
    assert.equal(input.attendees?.length, 3, `去重后应 3 个 (ou_c1 + ou_u1 + ou_self), 实际 ${input.attendees?.length}`);
    console.log(`  ✓ 去重: ${input.attendees?.join(", ")}`);
  });
});

// ============== ⑤ buildEventInput offsetMinutes 时间偏移 ==============
describe("buildEventInput offsetMinutes", () => {
  test("offsetMinutes → 起始时间 + offset 分钟", () => {
    const baseStart = new Date("2026-07-20T14:00:00+08:00").toISOString();
    const baseEnd = new Date("2026-07-20T15:00:00+08:00").toISOString();

    // 候选人 0: 14:00-15:00 +08 (offset=0)
    const i0 = buildEventInput({
      candidate: CANDIDATES[0],
      projectTitle: "T",
      projectClient: "C",
      startTime: baseStart,
      endTime: baseEnd,
      offsetMinutes: 0,
    });
    // 转换为 Asia/Shanghai 字符串后检查
    const i0StartBeijing = new Date(i0.startTime).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
    const i0EndBeijing = new Date(i0.endTime).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
    assert.ok(i0StartBeijing.includes("14:00"), `i0 应 14:00 北京, 实际 ${i0StartBeijing}`);
    assert.ok(i0EndBeijing.includes("15:00"), `i0 应 15:00 北京, 实际 ${i0EndBeijing}`);

    // 候选人 1: 14:30-15:30 +08 (offset=30)
    const i1 = buildEventInput({
      candidate: CANDIDATES[1],
      projectTitle: "T",
      projectClient: "C",
      startTime: baseStart,
      endTime: baseEnd,
      offsetMinutes: 30,
    });
    const i1StartBeijing = new Date(i1.startTime).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
    const i1EndBeijing = new Date(i1.endTime).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
    assert.ok(i1StartBeijing.includes("14:30"), `i1 应 14:30 北京, 实际 ${i1StartBeijing}`);
    assert.ok(i1EndBeijing.includes("15:30"), `i1 应 15:30 北京, 实际 ${i1EndBeijing}`);

    // 候选人 2: 15:00-16:00 +08 (offset=60)
    const i2 = buildEventInput({
      candidate: CANDIDATES[2],
      projectTitle: "T",
      projectClient: "C",
      startTime: baseStart,
      endTime: baseEnd,
      offsetMinutes: 60,
    });
    const i2StartBeijing = new Date(i2.startTime).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
    const i2EndBeijing = new Date(i2.endTime).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
    assert.ok(i2StartBeijing.includes("15:00"), `i2 应 15:00 北京, 实际 ${i2StartBeijing}`);
    assert.ok(i2EndBeijing.includes("16:00"), `i2 应 16:00 北京, 实际 ${i2EndBeijing}`);

    console.log(`  ✓ 候选人 0:14:00, 1:14:30, 2:15:00 (offset 0/30/60min)`);
  });
});

// ============== ⑥ syncBatchInterviews: 全部成功 ==============
describe("syncBatchInterviews 全部成功 (mock ok)", () => {
  before(() => {
    process.env.MOCK_CALENDAR_MODE = "ok";
    // 重置 state file, 让 CREATE_IDX 从 0 开始
    
  });
  test("3 个候选人 → 全部 created", async () => {
    const r = await syncBatchInterviews(CANDIDATES, "proj-001", FUTURE_START, FUTURE_END, {
      position: "AI 架构师 P7",
    });
    assert.equal(r.total, 3);
    assert.equal(r.success, 3);
    assert.equal(r.failed, 0);
    for (const e of r.events) {
      assert.equal(e.status, "created", `${e.candidateName} 应 created, 实际 ${e.status}`);
      assert.ok(e.eventId, `应返 eventId for ${e.candidateName}`);
      assert.ok(e.eventUrl, `应返 eventUrl for ${e.candidateName}`);
    }
    assert.ok(r.durationMs > 0);
    console.log(`  ✓ 3 个候选人 created, 耗时 ${r.durationMs}ms`);
    console.log(`  ✓ eventIds: ${r.events.map((e) => e.eventId).join(", ")}`);
  });
});

// ============== ⑦ syncBatchInterviews: 缺 scope 单失败不阻塞 ==============
describe("syncBatchInterviews 缺 scope (mock scope_missing)", () => {
  before(() => {
    process.env.MOCK_CALENDAR_MODE = "scope_missing";
    
  });
  test("3 个候选人 → 全部 scope_missing, 不抛 throw", async () => {
    const r = await syncBatchInterviews(CANDIDATES, "proj-001", FUTURE_START, FUTURE_END);
    assert.equal(r.total, 3);
    assert.equal(r.success, 0);
    assert.equal(r.failed, 3);
    for (const e of r.events) {
      assert.equal(e.status, "scope_missing", `${e.candidateName} 应 scope_missing, 实际 ${e.status}`);
      assert.equal(e.error, "calendar_scope_missing");
      assert.ok(e.errorMessage, "应含错误描述");
    }
    console.log(`  ✓ 3 个 scope_missing (不抛 throw)`);
  });
});

// ============== ⑧ syncBatchInterviews: 混合成功/失败 ==============
describe("syncBatchInterviews 混合 (mock mixed)", () => {
  before(() => {
    process.env.MOCK_CALENDAR_MODE = "mixed";
    
    console.log(`[debug] mockScript: ${process.env.LARK_CLI_BIN}`);
    console.log(`[debug] MOCK_STATE_FILE: not used`);
  });
  test("3 个候选人 → 第 2 个 scope_missing, 其他 created", async () => {
    // 测试前: 单独验证 mock 行为
    const { execSync } = await import("node:child_process");
    const debugOut1 = execSync(`${process.env.LARK_CLI_BIN} calendar +create test1`, { env: process.env, stdio: ["ignore", "pipe", "inherit"] });
    const debugOut2 = execSync(`${process.env.LARK_CLI_BIN} calendar +create test2`, { env: process.env, stdio: ["ignore", "pipe", "inherit"] });
    const debugOut3 = execSync(`${process.env.LARK_CLI_BIN} calendar +create test3`, { env: process.env, stdio: ["ignore", "pipe", "inherit"] });
    console.log(`[debug] direct mock: c1=${debugOut1.toString().trim()}, c2=${debugOut2.toString().trim()}, c3=${debugOut3.toString().trim()}`);
    // 重置 state file
    

    const r = await syncBatchInterviews(CANDIDATES, "proj-001", FUTURE_START, FUTURE_END);
    assert.equal(r.total, 3);
    // mock mixed: CREATE_IDX=1,2,3 中, 第 2 个 (idx=2) 返 scope_missing
    // 但 candidates 顺序: 王晓明(1)陈思远(2)张明(3)
    // CREATE_IDX 在 mock 脚本里: 第 1 个 +create → idx=1
    // candidates[0] → idx=1 (ok)
    // candidates[1] → idx=2 (scope_missing)
    // candidates[2] → idx=3 (ok)
    const e0 = r.events.find((e) => e.candidateId === "c-1");
    const e1 = r.events.find((e) => e.candidateId === "c-2");
    const e2 = r.events.find((e) => e.candidateId === "c-3");

    assert.equal(e0?.status, "created", `c-1 (王晓明) 应 created, 实际 ${e0?.status}`);
    assert.equal(e1?.status, "scope_missing", `c-2 (陈思远) 应 scope_missing, 实际 ${e1?.status}`);
    assert.equal(e2?.status, "created", `c-3 (张明) 应 created, 实际 ${e2?.status}`);

    assert.equal(r.success, 2);
    assert.equal(r.failed, 1);
    console.log(`  ✓ 混合: 2 created + 1 scope_missing (单个失败不阻塞其他)`);
  });
});

// ============== ⑨ syncBatchInterviews: 全部 fail (mock fail) ==============
describe("syncBatchInterviews 全部失败 (mock fail)", () => {
  before(() => {
    process.env.MOCK_CALENDAR_MODE = "fail";
    
  });
  test("3 个候选人 → 全部 scope_missing (feishu-calendar 统一返 scope_missing), 不抛 throw", async () => {
    // 注: feishu-calendar.ts 的 by-design 简化 — 所有非 ok 的 lark-cli 错误统一返
    //     CALENDAR_SCOPE_MISSING_CODE, 让 UI 展示加 scope 指引
    // 所以 mock fail 模式下,实际 status=scope_missing
    const r = await syncBatchInterviews(CANDIDATES, "proj-001", FUTURE_START, FUTURE_END);
    assert.equal(r.total, 3);
    assert.equal(r.success, 0);
    assert.equal(r.failed, 3);
    for (const e of r.events) {
      assert.equal(e.status, "scope_missing", `${e.candidateName} 应 scope_missing (统一错误码), 实际 ${e.status}`);
      assert.ok(e.errorMessage, "应含错误描述");
    }
    console.log(`  ✓ 3 个 scope_missing (mock fail, 统一错误码), 不抛 throw`);
  });
});

// ============== 清理 ==============
after(() => {
  try {
    if (existsSync(mockScript)) unlinkSync(mockScript);
  } catch {}
});

// ============== ⑩ checkCalendarScopes 集成检查 ==============
describe("checkCalendarScopes mock 模式 (multi-calendar 依赖)", () => {
  test("mock ok 模式 → hasAllScopes=true", async () => {
    process.env.MOCK_CALENDAR_MODE = "ok";
    const r = await checkCalendarScopes();
    assert.equal(r.ok, true);
    assert.equal(r.hasAllScopes, true);
    assert.equal(r.missingScopes.length, 0);
    console.log(`  ✓ mock ok → hasAllScopes=true`);
  });

  test("mock scope_missing 模式 → hasAllScopes=false", async () => {
    process.env.MOCK_CALENDAR_MODE = "scope_missing";
    const r = await checkCalendarScopes();
    assert.equal(r.ok, true);
    assert.equal(r.hasAllScopes, false);
    assert.equal(r.missingScopes.length, 4);
    console.log(`  ✓ mock scope_missing → hasAllScopes=false, 缺 4 个 scope`);
  });
});
