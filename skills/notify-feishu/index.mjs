#!/usr/bin/env node
// AI Hunter · notify-feishu skill
// 包装 src/lib/feishu-notify.ts 的 sendNotify / sendNotifyText / sendNotifyCard
//
// 协议 (跟 skill-tool.ts:callSkillProcess 一致):
//   argv[2]: JSON.stringify({ action, params, ctx })
//   stdout:  JSON.stringify({ ok, data?, error?, message?, latencyMs })
//   stderr:  日志/debug
//
// 凭证: 读环境变量 FEISHU_AI_HUNTER_APP_ID / SECRET / USER_OPEN_ID
//       或退化到 src/lib/feishu-notify.ts 的默认 (cli_0000000000000001 + 维护者 open_id)

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(__dirname, "..", "..");

const FEISHU_BASE = "https://open.feishu.cn/open-apis";
const APP_ID = process.env.FEISHU_AI_HUNTER_APP_ID || "cli_0000000000000001";
const APP_SECRET = process.env.FEISHU_AI_HUNTER_APP_SECRET || "";
const DEFAULT_USER_OPEN_ID =
  process.env.FEISHU_AI_HUNTER_USER_OPEN_ID || "ou_00000000000000000000000000000001";

// ============== Token 缓存 ==============
let tokenCache = { token: "", expiresAt: 0 };
async function getTenantAccessToken() {
  if (tokenCache.token && tokenCache.expiresAt > Date.now() + 60_000) {
    return tokenCache.token;
  }
  if (!APP_SECRET) {
    throw Object.assign(new Error("FEISHU_AI_HUNTER_APP_SECRET not set"), {
      code: "no_app_secret",
    });
  }
  const res = await fetch(`${FEISHU_BASE}/auth/v3/tenant_access_token/internal`, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({ app_id: APP_ID, app_secret: APP_SECRET }),
  });
  const data = await res.json();
  if (data.code !== 0 || !data.tenant_access_token) {
    throw new Error(`get token failed: ${data.code} ${data.msg}`);
  }
  const ttl = (data.expires_in ?? 7200) - 300;
  tokenCache = { token: data.tenant_access_token, expiresAt: Date.now() + ttl * 1000 };
  return tokenCache.token;
}

// ============== Send ==============
async function sendNotify(opts) {
  const token = await getTenantAccessToken();
  const receiveIdType = opts.receiveIdType ?? "open_id";
  const res = await fetch(`${FEISHU_BASE}/im/v1/messages?receive_id_type=${receiveIdType}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      receive_id: opts.receiveId,
      msg_type: opts.msgType,
      content: JSON.stringify(opts.content),
    }),
  });
  const data = await res.json();
  if (data.code === 0) {
    return { ok: true, messageId: data.data?.message_id };
  }
  return { ok: false, error: `feishu_api_error: ${data.code} ${data.msg}` };
}

// ============== Card builder ==============
function buildProgressCard({ title, status, summary, bullets = [] }) {
  const colorMap = { done: "green", doing: "blue", block: "red", next: "orange" };
  const statusText = { done: "✅ 完成", doing: "🔵 进行中", block: "🔴 阻塞", next: "🟡 下一步" };
  return {
    config: { wide_screen_mode: true },
    header: {
      template: colorMap[status] || "blue",
      title: { tag: "plain_text", content: title },
    },
    elements: [
      { tag: "div", text: { tag: "lark_md", content: `**状态** · ${statusText[status] || status}\n**摘要** · ${summary}` } },
      ...(bullets.length > 0 ? [{ tag: "hr" }, { tag: "div", text: { tag: "lark_md", content: bullets.map((b) => `• ${b}`).join("\n") } }] : []),
      { tag: "hr" },
      { tag: "note", elements: [{ tag: "plain_text", content: "AI Hunter · 进度通知" }] },
    ],
  };
}

// ============== Action handlers ==============
async function actionText(params) {
  if (!params?.text || typeof params.text !== "string") {
    return { ok: false, error: "invalid_args", message: "text 必填" };
  }
  if (params.text.length > 4000) {
    return { ok: false, error: "invalid_args", message: `text 过长 (${params.text.length}/4000)` };
  }
  const result = await sendNotify({
    receiveId: params.receiveId || DEFAULT_USER_OPEN_ID,
    receiveIdType: params.receiveIdType,
    msgType: "text",
    content: { text: params.text },
  });
  if (!result.ok) return { ok: false, error: "feishu_api_error", message: result.error };
  return {
    ok: true,
    data: {
      messageId: result.messageId,
      action: "text",
      receiveId: params.receiveId || DEFAULT_USER_OPEN_ID,
      length: params.text.length,
    },
  };
}

async function actionCard(params) {
  if (!params?.card || typeof params.card !== "object") {
    return { ok: false, error: "invalid_args", message: "card 必填且是 object" };
  }
  const result = await sendNotify({
    receiveId: params.receiveId || DEFAULT_USER_OPEN_ID,
    receiveIdType: params.receiveIdType,
    msgType: "interactive",
    content: params.card,
  });
  if (!result.ok) return { ok: false, error: "feishu_api_error", message: result.error };
  return {
    ok: true,
    data: {
      messageId: result.messageId,
      action: "card",
      receiveId: params.receiveId || DEFAULT_USER_OPEN_ID,
    },
  };
}

async function actionProgress(params) {
  if (!params?.title || !params?.status || !params?.summary) {
    return { ok: false, error: "invalid_args", message: "title / status / summary 必填" };
  }
  if (!["done", "doing", "block", "next"].includes(params.status)) {
    return { ok: false, error: "invalid_args", message: `status 必须是 done/doing/block/next, 当前 ${params.status}` };
  }
  const card = buildProgressCard(params);
  const result = await sendNotify({
    receiveId: params.receiveId || DEFAULT_USER_OPEN_ID,
    receiveIdType: params.receiveIdType,
    msgType: "interactive",
    content: card,
  });
  if (!result.ok) return { ok: false, error: "feishu_api_error", message: result.error };
  return {
    ok: true,
    data: {
      messageId: result.messageId,
      action: "progress",
      status: params.status,
      title: params.title,
    },
  };
}

// ============== Main ==============
async function main() {
  const start = Date.now();
  const inputJson = process.argv[2];
  if (!inputJson) {
    console.log(JSON.stringify({ ok: false, error: "invalid_args", message: "缺少 argv[2]", latencyMs: 0 }));
    process.exit(0);
  }
  let input;
  try {
    input = JSON.parse(inputJson);
  } catch (e) {
    console.log(JSON.stringify({ ok: false, error: "invalid_args", message: "argv[2] 不是合法 JSON", latencyMs: 0 }));
    process.exit(0);
  }
  const { action, params } = input;
  if (!action) {
    console.log(JSON.stringify({ ok: false, error: "missing_action", message: "action 必填", latencyMs: 0 }));
    process.exit(0);
  }
  let result;
  try {
    switch (action) {
      case "text":
        result = await actionText(params);
        break;
      case "card":
        result = await actionCard(params);
        break;
      case "progress":
        result = await actionProgress(params);
        break;
      default:
        result = { ok: false, error: "missing_action", message: `未知 action: ${action} (支持: text/card/progress)` };
    }
  } catch (e) {
    const msg = e?.message || String(e);
    if (e?.code === "no_app_secret") {
      result = { ok: false, error: "no_app_secret", message: msg };
    } else if (msg.includes("ECONN") || msg.includes("fetch") || msg.includes("timeout")) {
      result = { ok: false, error: "network_error", message: msg };
    } else {
      result = { ok: false, error: "exception", message: msg };
    }
  }
  console.log(JSON.stringify({ ...result, latencyMs: Date.now() - start }));
}

main().catch((e) => {
  console.log(JSON.stringify({ ok: false, error: "exception", message: e?.message || String(e), latencyMs: 0 }));
});
