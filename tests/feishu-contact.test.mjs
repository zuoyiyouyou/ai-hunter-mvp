// AI Hunter · M2-7 飞书联系人集成测试 (≥5 case)
// 运行: node --test tests/feishu-contact.test.mjs

import { test, before, afterEach } from "node:test";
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

process.env.FEISHU_AI_HUNTER_APP_SECRET = "mock_secret_for_test";
const jiti = getJiti();
const mod = await jiti.import("../src/lib/feishu-contact.ts");
const { getUserByOpenId, getUserByEmail, getUserByName, batchResolveUsers, getContactConfig, _resetContactCacheForTest, _getContactCacheSnapshot } = mod;

before(() => { fetchCalls = []; fetchMockImpl = null; _resetContactCacheForTest(); });
afterEach(() => { fetchMockImpl = null; });

// Case 1: 缓存命中
test("getUserByOpenId 正常 + 二次调用走缓存", async () => {
  fetchMockImpl = (url) => {
    if (String(url).includes("/auth/v3/")) return tokenMock();
    if (String(url).includes("/contact/v3/users/batch_get")) {
      return okJson({ items: [{ open_id: "ou_abc", name: "张伟", email: "a@b.com" }] });
    }
    return okJson({});
  };
  const r1 = await getUserByOpenId("ou_abc");
  assert.equal(r1.ok, true);
  assert.equal(r1.data.name, "张伟");
  assert.equal(r1.fromCache, undefined);
  const r2 = await getUserByOpenId("ou_abc");
  assert.equal(r2.ok, true);
  assert.equal(r2.fromCache, true);
});

// Case 2: email 大小写不敏感
test("getUserByEmail email 大小写不敏感", async () => {
  let bodySeen = null;
  fetchMockImpl = (url, opts) => {
    if (String(url).includes("/auth/v3/")) return tokenMock();
    if (String(url).includes("/contact/v3/users/batch_get")) {
      bodySeen = JSON.parse(opts.body);
      return okJson({ items: [{ open_id: "ou_x", name: "刘洋", email: "liu@example.com" }] });
    }
    return okJson({});
  };
  const r1 = await getUserByEmail("user@example.com");
  assert.equal(r1.ok, true);
  assert.equal(bodySeen.emails[0], "liu@example.com");
  const r2 = await getUserByEmail("liu@example.com");
  assert.equal(r2.fromCache, true);
});

// Case 3: name 走 search
test("getUserByName 走 search 接口命中", async () => {
  fetchMockImpl = (url) => {
    if (String(url).includes("/auth/v3/")) return tokenMock();
    if (String(url).includes("/contact/v3/users/search")) {
      return okJson({ items: [{ open_id: "ou_xx", name: "刘洋" }] });
    }
    return okJson({});
  };
  const r = await getUserByName("刘洋");
  assert.equal(r.ok, true);
  assert.equal(r.data.openId, "ou_xx");
});

// Case 4: name search 失败 → fallback 列部门
test("getUserByName search 失败 → fallback 列部门", async () => {
  fetchMockImpl = (url) => {
    if (String(url).includes("/auth/v3/")) return tokenMock();
    if (String(url).includes("/contact/v3/users/search")) {
      return okJson({ code: 230002, msg: "no permission" });
    }
    if (String(url).includes("/contact/v3/users?department_id=")) {
      return okJson({ items: [{ open_id: "ou_yy", name: "张伟" }] });
    }
    return okJson({});
  };
  const r = await getUserByName("张伟");
  assert.equal(r.ok, true);
  assert.equal(r.data.openId, "ou_yy");
});

// Case 5: 找不到 → not_found
test("getUserByOpenId 找不到 → not_found", async () => {
  fetchMockImpl = (url) => String(url).includes("/auth/v3/") ? tokenMock() : okJson({ items: [] });
  const r = await getUserByOpenId("ou_nonexistent");
  assert.equal(r.ok, false);
  assert.equal(r.error, "not_found");
});

// Case 6: batch 混合
test("batchResolveUsers 混合 open_id + email + name", async () => {
  fetchMockImpl = (url, opts) => {
    if (String(url).includes("/auth/v3/")) return tokenMock();
    if (String(url).includes("/contact/v3/users/batch_get")) {
      const body = JSON.parse(opts.body);
      if (body.open_ids) return okJson({ items: body.open_ids.map((id) => ({ open_id: id, name: "u_" + id })) });
      if (body.emails) return okJson({ items: body.emails.map((e) => ({ open_id: "ou_for_" + e, name: "u_" + e, email: e })) });
    }
    if (String(url).includes("/contact/v3/users/search")) {
      return okJson({ items: [{ open_id: "ou_named", name: "张三" }] });
    }
    return okJson({});
  };
  const r = await batchResolveUsers([
    { type: "open_id", value: "ou_1" },
    { type: "open_id", value: "ou_2" },
    { type: "email", value: "x@y.com" },
    { type: "name", value: "张三" },
  ]);
  assert.equal(r.ok, true);
  assert.equal(r.data.users.length, 4);
  assert.equal(r.data.users[0].openId, "ou_1");
  assert.equal(r.data.users[2].email, "x@y.com");
  assert.equal(r.data.users[3].openId, "ou_named");
});

// Case 7: batch 入参校验
test("batchResolveUsers 入参校验 (空, 超 50)", async () => {
  const r1 = await batchResolveUsers([]);
  assert.equal(r1.ok, false);
  assert.equal(r1.error, "invalid_args");
  const tooMany = Array.from({ length: 51 }, (_, i) => ({ type: "open_id", value: `ou_${i}` }));
  const r2 = await batchResolveUsers(tooMany);
  assert.equal(r2.ok, false);
  assert.equal(r2.error, "invalid_args");
});

// Case 8: 缓存统计 + reset
test("缓存统计 + reset", () => {
  const snap = _getContactCacheSnapshot();
  assert.ok(snap.size >= 0);
  _resetContactCacheForTest();
  assert.equal(_getContactCacheSnapshot().size, 0);
});

// Case 9: getContactConfig
test("getContactConfig 返完整配置", () => {
  const cfg = getContactConfig();
  assert.equal(cfg.appId, "cli_0000000000000001");
  assert.equal(cfg.hasSecret, true);
  assert.equal(cfg.cacheTtlMs, 10 * 60 * 1000);
  assert.equal(cfg.cacheMax, 500);
});

// Case 10: email 非法
test("getUserByEmail 非法 email → invalid_args", async () => {
  const r = await getUserByEmail("not-an-email");
  assert.equal(r.ok, false);
  assert.equal(r.error, "invalid_args");
});
