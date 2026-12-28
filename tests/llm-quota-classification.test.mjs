// AI Hunter · LLM key 额度错误分类测试 (2026-12-08)
//
// 背景: 生产事故 —— Token Plan 的 429「用量上限」(错误码 2056) 被判成「永久额度耗尽」,
//   导致 key 被永久踢出池且 DB 的 isDead 永不复位; 叠加「库里 isDead 标记与真实可用性相反」,
//   全站 LLM 502 "no active keys", 且没有任何告警。
//
// 官方口径: Token Plan / M Plan 是【5 小时滚动窗口 + 每周窗口】,
//   2056 = 窗口额度用尽, 窗口到期会自愈, 官方明确说不要每几秒就重试。
//
// 测三件事:
//   1. 「用量上限」(2056) 归类为窗口型, 不是永久型
//   2. 「余额不足」(insufficient balance) 才是永久型
//   3. 冷却时长: 窗口型走长冷却 (4.5h), 普通限流走短冷却 (60s)

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const jiti = require(path.join(ROOT, "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti"))(ROOT, {
  interopDefault: true,
  esmResolve: true,
  cache: false,
  alias: { "@": path.join(ROOT, "src") },
});

const pool = jiti(path.join(ROOT, "src/lib/llm-pool.ts"));

const QUOTA_WINDOW_MSG =
  "已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056)";
const RATE_LIMIT_MSG = "请求过于频繁, 请稍后再试 (1002)";
const BALANCE_MSG = "余额不足, 请充值 (1008)";

test("2056 用量上限 = 窗口型, 不是永久型", () => {
  assert.equal(
    pool.isPermanentQuotaError({ message: QUOTA_WINDOW_MSG }),
    false,
    "Token Plan 用量上限不能判成永久耗尽 —— 5 小时窗口到期会自愈",
  );
  assert.equal(
    pool.isWindowQuotaError({ message: QUOTA_WINDOW_MSG }),
    true,
    "2056 必须归到窗口型",
  );
});

test("余额不足 = 永久型", () => {
  assert.equal(pool.isPermanentQuotaError({ message: BALANCE_MSG }), true);
  assert.equal(pool.isWindowQuotaError({ message: BALANCE_MSG }), false);
});

test("普通限流 (1002) 既不是永久型也不是窗口型", () => {
  assert.equal(pool.isPermanentQuotaError({ message: RATE_LIMIT_MSG }), false);
  assert.equal(pool.isWindowQuotaError({ message: RATE_LIMIT_MSG }), false);
});

test("冷却时长: 窗口型走长冷却, 其余走短冷却", () => {
  const windowEntry = { deadReason: QUOTA_WINDOW_MSG };
  const rateEntry = { deadReason: RATE_LIMIT_MSG };
  const noReason = {};

  assert.equal(
    pool.cooldownFor(windowEntry),
    pool.QUOTA_WINDOW_COOLDOWN_MS,
    "窗口型必须用长冷却",
  );
  assert.ok(
    pool.QUOTA_WINDOW_COOLDOWN_MS > pool.DEAD_COOLDOWN_MS * 60,
    "长冷却应显著大于 60s (否则等于每分钟撞一次墙)",
  );
  assert.equal(pool.cooldownFor(rateEntry), pool.DEAD_COOLDOWN_MS);
  assert.equal(pool.cooldownFor(noReason), pool.DEAD_COOLDOWN_MS);
});

test("长冷却时长合理 (略短于 5 小时窗口)", () => {
  const FIVE_HOURS = 5 * 60 * 60 * 1000;
  assert.ok(
    pool.QUOTA_WINDOW_COOLDOWN_MS > FIVE_HOURS * 0.8,
    "应接近 5 小时窗口, 不能太短 (否则窗口没恢复就又去撞)",
  );
  assert.ok(
    pool.QUOTA_WINDOW_COOLDOWN_MS <= FIVE_HOURS,
    "不能超过 5 小时窗口",
  );
});

test("兜底探测接口已导出 (池空时恢复用)", () => {
  assert.equal(
    typeof pool.probeDeadKeysAsync,
    "function",
    "probeDeadKeysAsync 必须导出, 供 liveKeyProvider 在池空时兜底恢复",
  );
});
