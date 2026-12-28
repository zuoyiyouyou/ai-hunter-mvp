#!/usr/bin/env node
// AI Hunter · minimax-quota-guard skill
// 查 LLM key 配额, 80%/95% 告警
// 复用 src/lib/llm-key-manager.ts: getUsageSnapshot, listLLMKeys, getUsageAggregate
//
// 注意: 这个 skill 走 jiti (运行时 TS loader) 调 src/lib/llm-key-manager.ts
//       jiti 已在项目里 (D-12 refactor 用过), 不加新依赖

import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(__dirname, "..", "..");
const require = createRequire(import.meta.url);

// 用 jiti 加载 TS (跟 tests 用的同款)
const jitiPath = join(PROJECT_ROOT, "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti");
let jiti;
try {
  jiti = require(jitiPath)(PROJECT_ROOT, {
    interopDefault: true,
    esmResolve: true,
    cache: false,
    alias: { "@": join(PROJECT_ROOT, "src") },
  });
} catch (e) {
  // jiti 不在 .pnpm 路径, 试 monorepo 其他位置
  try {
    jiti = require("jiti")(PROJECT_ROOT, {
      interopDefault: true,
      esmResolve: true,
      cache: false,
      alias: { "@": join(PROJECT_ROOT, "src") },
    });
  } catch (e2) {
    jiti = null;
  }
}

if (!jiti) {
  // 没 jiti, 走 prisma 直接查 (避免 hard dep on jiti path)
  console.log(JSON.stringify({
    ok: false,
    error: "jiti_missing",
    message: "jiti 不可用, 没法加载 src/lib/llm-key-manager.ts",
    latencyMs: 0,
  }));
  process.exit(0);
}

let llmKeyManager;
try {
  llmKeyManager = jiti(join(PROJECT_ROOT, "src/lib/llm-key-manager.ts"));
} catch (e) {
  console.log(JSON.stringify({ ok: false, error: "load_failed", message: e?.message || String(e), latencyMs: 0 }));
  process.exit(0);
}

let sendNotifyCard = null;
try {
  const notify = jiti(join(PROJECT_ROOT, "src/lib/feishu-notify.ts"));
  sendNotifyCard = notify.sendNotifyCard;
} catch (e) {
  // feishu-notify 加载失败, trigger_alert action 会返错
}

// ============== Actions ==============
async function actionSnapshot() {
  try {
    const rows = await llmKeyManager.getUsageSnapshot();
    return {
      ok: true,
      data: {
        action: "snapshot",
        total: rows.length,
        keys: rows.map((r) => ({
          keyId: r.keyId,
          keyHint: r.keyHint,
          role: r.role,
          modelName: r.modelName,
          providerName: r.providerName,
          usedTokens: r.usedTokens,
          quota: r.quota,
          percent: Number((r.percent || 0).toFixed(2)),
          alertLevel: r.alertLevel,
          isActive: r.isActive,
          isDead: r.isDead,
          lastUsedAt: r.lastUsedAt,
          lastErrorAt: r.lastErrorAt,
          lastErrorMsg: r.lastErrorMsg,
          note: r.note,
        })),
      },
    };
  } catch (e) {
    const msg = String(e?.message || e);
    if (msg.includes("prisma") || /P\d{4}/.test(msg)) {
      return { ok: false, error: "db_error", message: msg.slice(0, 500) };
    }
    return { ok: false, error: "exception", message: msg };
  }
}

async function actionAlert(params) {
  const threshold = params?.threshold ?? 80;
  if (typeof threshold !== "number" || threshold < 0 || threshold > 100) {
    return { ok: false, error: "invalid_args", message: "threshold 必须是 0-100 数字" };
  }
  const snap = await actionSnapshot();
  if (!snap.ok) return snap;
  const filtered = snap.data.keys.filter((k) => k.percent >= threshold && k.quota);
  return {
    ok: true,
    data: {
      action: "alert",
      threshold,
      total: filtered.length,
      keys: filtered,
    },
  };
}

async function actionAggregate(params = {}) {
  try {
    const agg = await llmKeyManager.getUsageAggregate({
      ...(params.startDate ? { startDate: new Date(params.startDate) } : {}),
      ...(params.endDate ? { endDate: new Date(params.endDate) } : {}),
      ...(params.caller ? { caller: params.caller } : {}),
      ...(params.modelName ? { modelName: params.modelName } : {}),
    });
    return {
      ok: true,
      data: {
        action: "aggregate",
        ...agg,
      },
    };
  } catch (e) {
    const msg = String(e?.message || e);
    if (msg.includes("prisma") || /P\d{4}/.test(msg)) {
      return { ok: false, error: "db_error", message: msg.slice(0, 500) };
    }
    return { ok: false, error: "exception", message: msg };
  }
}

async function actionTriggerAlert(params) {
  if (!params?.keyId) return { ok: false, error: "invalid_args", message: "keyId 必填" };
  if (!sendNotifyCard) {
    return { ok: false, error: "feishu_notify_unavailable", message: "feishu-notify 加载失败, 不能推 P1" };
  }
  try {
    // 取 key 信息
    const keys = await llmKeyManager.listLLMKeys({ includeInactive: true });
    const k = keys.find((x) => x.id === params.keyId);
    if (!k) return { ok: false, error: "not_found", message: `keyId 不存在: ${params.keyId}` };
    const quota = k.quotaMonthlyTokens;
    if (!quota || quota <= 0) {
      return { ok: false, error: "invalid_args", message: "该 key 没设 quotaMonthlyTokens, 触发不了" };
    }
    const percent = (k.usedTokens / quota) * 100;
    const level = params.level === "critical" || percent >= 95 ? "critical" : "warning";
    const card = {
      config: { wide_screen_mode: true },
      header: {
        template: level === "critical" ? "red" : "orange",
        title: { tag: "plain_text", content: `⚠️ LLM 用量 ${level === "critical" ? "已超 95%" : "已达 80%"}` },
      },
      elements: [
        { tag: "div", text: { tag: "lark_md", content: `**Key** · \`${k.keyHint}\` (${k.role})${k.note ? ` · ${k.note}` : ""}` } },
        { tag: "hr" },
        { tag: "div", text: { tag: "lark_md", content: `**用量** · ${k.usedTokens.toLocaleString()} / ${quota.toLocaleString()} tokens\n**占比** · **${percent.toFixed(1)}%**` } },
        { tag: "note", elements: [{ tag: "plain_text", content: "AI Hunter · 手动触发配额告警 (skill: minimax-quota-guard)" }] },
      ],
    };
    const result = await sendNotifyCard(card);
    if (!result.ok) {
      return { ok: false, error: "feishu_api_error", message: result.error || "飞书发送失败" };
    }
    return {
      ok: true,
      data: {
        action: "trigger_alert",
        keyId: params.keyId,
        level,
        percent: Number(percent.toFixed(2)),
        messageId: result.messageId,
      },
    };
  } catch (e) {
    const msg = String(e?.message || e);
    return { ok: false, error: "exception", message: msg.slice(0, 500) };
  }
}

// ============== Main ==============
async function main() {
  const start = Date.now();
  const inputJson = process.argv[2];
  if (!inputJson) {
    console.log(JSON.stringify({ ok: false, error: "invalid_args", message: "缺少 argv[2]", latencyMs: 0 }));
    return;
  }
  let input;
  try {
    input = JSON.parse(inputJson);
  } catch (e) {
    console.log(JSON.stringify({ ok: false, error: "invalid_args", message: "argv[2] 不是合法 JSON", latencyMs: 0 }));
    return;
  }
  const { action, params } = input;
  if (!action) {
    console.log(JSON.stringify({ ok: false, error: "missing_action", message: "action 必填", latencyMs: 0 }));
    return;
  }
  let result;
  try {
    switch (action) {
      case "snapshot": result = await actionSnapshot(); break;
      case "alert": result = await actionAlert(params); break;
      case "aggregate": result = await actionAggregate(params); break;
      case "trigger_alert": result = await actionTriggerAlert(params); break;
      default: result = { ok: false, error: "missing_action", message: `未知 action: ${action} (支持: snapshot/alert/aggregate/trigger_alert)` };
    }
  } catch (e) {
    const msg = e?.message || String(e);
    result = { ok: false, error: "exception", message: msg };
  }
  console.log(JSON.stringify({ ...result, latencyMs: Date.now() - start }));
}

main().catch((e) => {
  console.log(JSON.stringify({ ok: false, error: "exception", message: e?.message || String(e), latencyMs: 0 }));
});
