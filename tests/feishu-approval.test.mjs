// AI Hunter · M2-7 飞书审批集成测试 (≥5 case)
// 运行: node --test tests/feishu-approval.test.mjs
// 全部 mock fetch, 不真打 lh 端

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { getJiti } from "./_jiti-helper.mjs";

let fetchCalls = [];
let fetchMockImpl = null;
globalThis.fetch = async (url, opts) => {
  fetchCalls.push({ url: String(url), opts });
  if (fetchMockImpl) return fetchMockImpl(url, opts);
  return { ok: false, status: 500, json: async () => ({ code: 999, msg: "no mock" }) };
};
function tokenMock() {
  return { ok: true, status: 200, json: async () => ({ code: 0, msg: "ok", tenant_access_token: "mock", expires_in: 7200 }) };
}
function okJson(data) {
  return { ok: true, status: 200, json: async () => ({ code: 0, msg: "ok", data }) };
}
function errJson(code, msg = "err") {
  return { ok: true, status: 200, json: async () => ({ code, msg, data: null }) };
}

process.env.FEISHU_AI_HUNTER_APP_SECRET = "mock_secret_for_test";
const jiti = getJiti();
const approval = await jiti.import("../src/lib/feishu-approval.ts");
const { listMyApprovals, getApprovalDetail, approve, reject, buildApprovalCard, getApprovalConfig } = approval;

afterEach(() => { fetchMockImpl = null; });

// Case 1: list 正常
test("listMyApprovals 返 ok + items (mock 2 条 PENDING)", async () => {
  fetchMockImpl = (url) => {
    if (String(url).includes("/auth/v3/")) return tokenMock();
    if (String(url).match(/approval\/v4\/instances/)) {
      return okJson({
        instance_list: [
          { instance_id: "inst-001", approval_code: "EXPENSE", status: "PENDING", title: "出差申请", user_id: "ou_user_1", start_time: "1700000000" },
          { instance_id: "inst-002", approval_code: "LEAVE", status: "PENDING", title: "请假", user_id: "ou_user_2", start_time: "1700000100" },
        ],
        page: { total: 2, page: 1, page_size: 20, has_more: false },
      });
    }
    return errJson(999);
  };
  const r = await listMyApprovals({ userId: "ou_test_user" });
  assert.equal(r.ok, true);
  assert.equal(r.data.items.length, 2);
  assert.equal(r.data.items[0].instanceId, "inst-001");
  assert.equal(r.data.items[0].status, "PENDING");
  assert.equal(r.data.total, 2);
});

// Case 2: list 飞书返 no_permission
test("listMyApprovals 飞书 99991663 → no_permission", async () => {
  fetchMockImpl = (url) => String(url).includes("/auth/v3/") ? tokenMock() : errJson(99991663, "permission denied");
  const r = await listMyApprovals();
  assert.equal(r.ok, false);
  assert.equal(r.error, "no_permission");
  assert.equal(r.code, 99991663);
});

// Case 3: getDetail 正常
test("getApprovalDetail 返 timeline + status", async () => {
  fetchMockImpl = (url) => {
    if (String(url).includes("/auth/v3/")) return tokenMock();
    if (String(url).includes("instances/inst-X")) {
      return okJson({
        instance_id: "inst-X", approval_code: "EXPENSE", status: "PENDING", title: "测试审批",
        user_id: "ou_user_1", start_time: "1700000000",
        timeline: [
          { type: "START", user_id: "ou_user_1", comment: "发起", timestamp: "1700000000" },
          { type: "APPROVE", user_id: "ou_manager", comment: "同意", timestamp: "1700001000" },
        ],
      });
    }
    return errJson(999);
  };
  const r = await getApprovalDetail("inst-X");
  assert.equal(r.ok, true);
  assert.equal(r.data.instanceId, "inst-X");
  assert.equal(r.data.timeline.length, 2);
  assert.equal(r.data.timeline[1].comment, "同意");
});

// Case 4: approve 成功 + 验证 body
test("approve 返 ok + status=APPROVED (含 body 校验)", async () => {
  fetchMockImpl = (url) => {
    if (String(url).includes("/auth/v3/")) return tokenMock();
    if (String(url).includes("/approve")) return okJson({});
    return errJson(999);
  };
  const r = await approve("inst-Y", { comment: "同意" });
  assert.equal(r.ok, true);
  assert.equal(r.data.status, "APPROVED");
  const c = fetchCalls.find((c) => c.url.includes("/approve"));
  const body = JSON.parse(c.opts.body);
  assert.equal(body.user_id, "ou_00000000000000000000000000000001");
  assert.equal(body.comment, "同意");
});

// Case 5: reject 缺 comment
test("reject 缺 comment → invalid_args 不调 API", async () => {
  fetchMockImpl = (url) => String(url).includes("/auth/v3/") ? tokenMock() : errJson(999);
  const r1 = await reject("inst-Z");
  assert.equal(r1.ok, false);
  assert.equal(r1.error, "invalid_args");
  const r2 = await reject("inst-Z", "  ");
  assert.equal(r2.ok, false);
  const rejectCalls = fetchCalls.filter((c) => c.url.includes("/reject"));
  assert.equal(rejectCalls.length, 0, "缺 comment 不应调 reject");
});

// Case 6: reject 成功
test("reject 返 ok + status=REJECTED", async () => {
  fetchMockImpl = (url) => {
    if (String(url).includes("/auth/v3/")) return tokenMock();
    if (String(url).includes("/reject")) return okJson({});
    return errJson(999);
  };
  const r = await reject("inst-R", { comment: "预算超" });
  assert.equal(r.ok, true);
  assert.equal(r.data.status, "REJECTED");
});

// Case 7: buildApprovalCard
test("buildApprovalCard 纯函数返标准卡片", () => {
  const card = buildApprovalCard({
    userName: "张伟",
    approvals: [{ instanceId: "i1", title: "出差", submitter: "刘洋", submitTime: "2026-08-01 10:00" }],
    url: "https://feishu.cn",
  });
  assert.equal(card.config.wide_screen_mode, true);
  assert.equal(card.header.template, "orange");
  assert.match(card.header.title.content, /张伟/);
  assert.ok(card.elements.some((e) => e.tag === "action"));
});

// Case 8: getApprovalConfig
test("getApprovalConfig 返 appId + hasSecret", () => {
  const cfg = getApprovalConfig();
  assert.equal(cfg.appId, "cli_0000000000000001");
  assert.equal(cfg.hasSecret, true);
  assert.equal(cfg.defaultUserId, "ou_00000000000000000000000000000001");
});

// Case 9: 参数校验
test("listMyApprovals pageSize 超限 → invalid_args", async () => {
  const r1 = await listMyApprovals({ pageSize: 500 });
  assert.equal(r1.ok, false);
  assert.equal(r1.error, "invalid_args");
  assert.match(r1.message, /1-200/);
});

test("getApprovalDetail 缺 instanceId → invalid_args", async () => {
  const r = await getApprovalDetail("");
  assert.equal(r.ok, false);
  assert.equal(r.error, "invalid_args");
});
