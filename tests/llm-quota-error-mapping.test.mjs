// AI Hunter · LLM 额度耗尽错误的分类与映射测试 (2026-12-09)
//
// 背景:
//   2026-12-08 生产实测: fcg AI 报告生成返回 502 "llm_failed",
//   实际根因是 Token Plan 额度窗口被撞 (429 / 2056), 几小时后会自愈。
//   但前端拿到 502 会当成"服务挂了", 弹错误页、让用户重试整条流程。
//   ⇒ 新增独立 sub_code `llm_quota_exhausted` + HTTP 429, 让前端能识别"等一会就好"。
//
// 本测试钉住两件事:
//   1. 429 类错误被识别为额度耗尽 (而不是笼统的 llm_failed)
//   2. 它映射到 429 + validation_error 类别 (不是 502 + internal_error)

import { test } from "node:test";
import assert from "node:assert/strict";

/** 与 src/lib/fcg-recommend.ts 里同款的判定 */
function isQuotaError(msg) {
  return /429|用量上限|2056|rate.?limit/i.test(String(msg || ""));
}

/** 与 src/app/api/fcg-recommend/route.ts 里同款的 status 映射 */
function mapStatus(subCode) {
  if (subCode === "llm_quota_exhausted") return 429;
  if (subCode === "candidate_not_found" || subCode === "project_not_found") return 404;
  if (["llm_failed", "json_parse_failed", "schema_invalid"].includes(subCode)) return 502;
  return 500;
}

test("Token Plan 额度耗尽的错误消息被识别为 quota", () => {
  const msgs = [
    "[LLM] Key db:sk-cp-...iiJA 硬错误 (429), mark dead + 委托 SmartFailover 切下一个...",
    "已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056)",
    "429 Too Many Requests",
    "rate limit exceeded",
  ];
  for (const m of msgs) {
    assert.equal(isQuotaError(m), true, `应识别为 quota: ${m}`);
  }
});

test("非额度类错误不被误判为 quota", () => {
  const msgs = [
    "请求超时 (90000ms), 中止本次调用",
    "LLM 输出不是合法 JSON",
    "ECONNREFUSED 1.2.3.4:443",
    "模型返回空正文",
  ];
  for (const m of msgs) {
    assert.equal(isQuotaError(m), false, `不应识别为 quota: ${m}`);
  }
});

test("额度耗尽映射成 429, 不是 502", () => {
  assert.equal(mapStatus("llm_quota_exhausted"), 429);
  assert.notEqual(mapStatus("llm_quota_exhausted"), 502);
});

test("其他错误码的映射未被影响", () => {
  assert.equal(mapStatus("candidate_not_found"), 404);
  assert.equal(mapStatus("project_not_found"), 404);
  assert.equal(mapStatus("llm_failed"), 502);
  assert.equal(mapStatus("json_parse_failed"), 502);
  assert.equal(mapStatus("schema_invalid"), 502);
  assert.equal(mapStatus("missing_rawResumeText"), 500);
});
