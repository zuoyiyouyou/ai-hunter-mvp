// AI Hunter · M2-7 飞书任务集成测试 (≥5 case)
// 运行: node --test tests/feishu-task.test.mjs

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
const mod = await jiti.import("../src/lib/feishu-task.ts");
const { createTask, listTasks, updateTask, completeTask, uncompleteTask, deleteTask, getTask, getTaskConfig } = mod;

afterEach(() => { fetchMockImpl = null; });

// Case 1: createTask 正常
test("createTask 返 ok + taskId + 验证 body", async () => {
  fetchMockImpl = (url, opts) => {
    if (String(url).includes("/auth/v3/")) return tokenMock();
    if (String(url).includes("/task/v2/tasks") && opts.method === "POST" && !String(url).match(/tasks\/[^/]+/)) {
      return okJson({ task: { id: "t_new_1", task_list_id: "tl_1", summary: "测试任务", status: "todo", priority: 2, due: { timestamp: "1735689600" } } });
    }
    return okJson({});
  };
  const r = await createTask({ taskListId: "tl_1", title: "测试任务", priority: 2, due: "2026-01-01T00:00:00Z" });
  assert.equal(r.ok, true);
  assert.equal(r.data.taskId, "t_new_1");
  assert.equal(r.data.title, "测试任务");
  assert.equal(r.data.status, "todo");
  const c = fetchCalls.find((c) => c.url.includes("/task/v2/tasks") && c.opts.method === "POST");
  const body = JSON.parse(c.opts.body);
  assert.equal(body.task_list_id, "tl_1");
  assert.equal(body.summary, "测试任务");
  assert.equal(body.priority, 2);
});

// Case 2: createTask 缺参数
test("createTask 缺 title/taskListId → invalid_args", async () => {
  const r1 = await createTask({ taskListId: "tl_1" });
  assert.equal(r1.ok, false);
  assert.equal(r1.error, "invalid_args");
  assert.match(r1.message, /title/);
  const r2 = await createTask({ title: "x" });
  assert.equal(r2.ok, false);
  assert.match(r2.message, /taskListId/);
});

// Case 3: listTasks 归一化 (timestamp 秒 → ISO)
test("listTasks 返 items + 归一化 (timestamp 1735689600 → 2025-01-01)", async () => {
  fetchMockImpl = (url) => {
    if (String(url).includes("/auth/v3/")) return tokenMock();
    if (String(url).match(/tasks\?/)) {
      const lastCall = fetchCalls[fetchCalls.length - 1];
      assert.match(lastCall.url, /task_list_id=tl_1/);
      const items = [
        { id: "t_1", task_list_id: "tl_1", summary: "任务1", status: "todo", priority: 1, due: { timestamp: "1735689600" }, creator_id: "ou_1" },
        { id: "t_2", task_list_id: "tl_1", summary: "任务2", status: "todo", priority: 0 },
      ];
      const page = { total: 2, page: 1, page_size: 10, has_more: false };
      return okJson({ items, page });
    }
    return okJson({});
  };
  const r = await listTasks({ taskListId: "tl_1", pageSize: 10 });
  assert.equal(r.ok, true);
  assert.equal(r.data.items.length, 2);
  assert.equal(r.data.items[0].taskId, "t_1");
  assert.equal(r.data.items[0].due, "2025-01-01T00:00:00.000Z");
  assert.equal(r.data.total, 2);
});

// Case 4: updateTask 0 字段
test("updateTask 0 字段 → invalid_args", async () => {
  const r = await updateTask("t_1", {});
  assert.equal(r.ok, false);
  assert.equal(r.error, "invalid_args");
});

// Case 5: updateTask 正常
test("updateTask 正常 + 验证 body.update_fields", async () => {
  fetchMockImpl = (url, opts) => {
    if (String(url).includes("/auth/v3/")) return tokenMock();
    if (String(url).match(/tasks\/t_1/) && opts.method === "PATCH") {
      return okJson({ task: { id: "t_1", task_list_id: "tl_1", summary: "新标题", status: "todo", priority: 3 } });
    }
    return okJson({});
  };
  const r = await updateTask("t_1", { title: "新标题", priority: 3 });
  assert.equal(r.ok, true);
  assert.equal(r.data.title, "新标题");
  const c = fetchCalls.find((c) => String(c.url).match(/tasks\/t_1/));
  const body = JSON.parse(c.opts.body);
  assert.equal(body.update_fields.summary, "新标题");
  assert.equal(body.update_fields.priority, 3);
});

// Case 6: completeTask
test("completeTask 返 status=done + completedAt 归一化", async () => {
  fetchMockImpl = (url) => {
    if (String(url).includes("/auth/v3/")) return tokenMock();
    if (String(url).match(/tasks\/t_1\/complete/)) {
      return okJson({ task: { id: "t_1", task_list_id: "tl_1", summary: "任务1", status: "done", completed_at: "1700000000" } });
    }
    return okJson({});
  };
  const r = await completeTask("t_1");
  assert.equal(r.ok, true);
  assert.equal(r.data.status, "done");
  assert.match(r.data.completedAt, /^2023-/);
});

// Case 7: uncompleteTask
test("uncompleteTask 返 status=todo", async () => {
  fetchMockImpl = (url) => {
    if (String(url).includes("/auth/v3/")) return tokenMock();
    if (String(url).match(/tasks\/t_1\/uncomplete/)) {
      return okJson({ task: { id: "t_1", task_list_id: "tl_1", summary: "任务1", status: "todo" } });
    }
    return okJson({});
  };
  const r = await uncompleteTask("t_1");
  assert.equal(r.ok, true);
  assert.equal(r.data.status, "todo");
});

// Case 8: listTasks pageSize 超限
test("listTasks pageSize 超 100 → invalid_args", async () => {
  const r = await listTasks({ taskListId: "tl_1", pageSize: 200 });
  assert.equal(r.ok, false);
  assert.equal(r.error, "invalid_args");
  assert.match(r.message, /1-100/);
});

// Case 9: getTask 找不到
test("getTask 飞书 230001 → not_found", async () => {
  fetchMockImpl = (url) => String(url).includes("/auth/v3/") ? tokenMock() : errJson(230001, "not found");
  const r = await getTask("t_xxx");
  assert.equal(r.ok, false);
  assert.equal(r.error, "not_found");
});

// Case 10: deleteTask 成功
test("deleteTask 返 deleted=true", async () => {
  fetchMockImpl = (url, opts) => {
    if (String(url).includes("/auth/v3/")) return tokenMock();
    if (String(url).match(/tasks\/t_1/) && opts.method === "DELETE") return okJson({});
    return okJson({});
  };
  const r = await deleteTask("t_1");
  assert.equal(r.ok, true);
  assert.equal(r.data.deleted, true);
});

// Case 11: getTaskConfig
test("getTaskConfig 返配置", () => {
  const cfg = getTaskConfig();
  assert.equal(cfg.appId, "cli_0000000000000001");
  assert.equal(cfg.hasSecret, true);
  assert.equal(cfg.defaultUserId, "ou_00000000000000000000000000000001");
});

// Case 12: listTasks 缺 taskListId
test("listTasks 缺 taskListId → invalid_args", async () => {
  const r = await listTasks({});
  assert.equal(r.ok, false);
  assert.equal(r.error, "invalid_args");
});
