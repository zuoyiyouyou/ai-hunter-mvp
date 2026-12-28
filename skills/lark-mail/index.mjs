#!/usr/bin/env node
// AI Hunter · lark-mail skill
// 包装 lark-cli mail 子命令

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const LARK_CLI = process.env.LARK_CLI_BIN || "lark-cli";

async function larkCall(args) {
  try {
    const { stdout, stderr } = await execFileAsync(LARK_CLI, args, {
      timeout: 30_000,
      maxBuffer: 10 * 1024 * 1024,
    });
    if (stderr) process.stderr.write(`[lark-mail] stderr: ${stderr.slice(0, 200)}\n`);
    if (!stdout.trim()) return { ok: false, error: "empty_response", message: "lark-cli 没返 stdout" };
    try {
      return { ok: true, data: JSON.parse(stdout) };
    } catch (e) {
      return { ok: true, data: stdout.trim() };
    }
  } catch (e) {
    const msg = e?.stderr || e?.message || String(e);
    if (e?.killed) return { ok: false, error: "network_error", message: `lark-cli 超时: ${msg}` };
    if (e?.code === "ENOENT") return { ok: false, error: "lark_cli_missing", message: `找不到 lark-cli: ${LARK_CLI}` };
    return { ok: false, error: "lark_cli_error", message: msg.slice(0, 500) };
  }
}

function isLarkErrorOk(data) {
  if (data?.error) return false;
  if (data?.code !== undefined && data.code !== 0) return false;
  return true;
}

// ============== Actions ==============
async function actionSend(params, { draftOnly = false } = {}) {
  if (!params?.to || !params?.subject || !params?.body) {
    return { ok: false, error: "invalid_args", message: "to / subject / body 必填" };
  }
  const args = ["mail", "+send", "--to", params.to, "--subject", params.subject, "--body", params.body];
  if (params.cc) args.push("--cc", params.cc);
  // 走草稿: lark-cli 的 +send 默认就是 draft 模式, --confirm-send 才真发
  if (!draftOnly && params.send === true) {
    args.push("--confirm-send");
  }
  const result = await larkCall(args);
  if (!result.ok) return result;
  const data = result.data;
  if (!isLarkErrorOk(data)) {
    return { ok: false, error: "lark_cli_error", message: data?.error?.message || data?.msg || JSON.stringify(data).slice(0, 300) };
  }
  return {
    ok: true,
    data: {
      action: draftOnly ? "draft" : "send",
      draft: !params.send,
      sent: !!params.send,
      subject: params.subject,
      to: params.to,
      ...(data?.data || {}),
    },
  };
}

async function actionRead(params) {
  if (!params?.messageId) {
    return { ok: false, error: "invalid_args", message: "messageId 必填" };
  }
  const result = await larkCall(["mail", "+message", params.messageId]);
  if (!result.ok) return result;
  if (!isLarkErrorOk(result.data)) {
    return { ok: false, error: "lark_cli_error", message: result.data?.error?.message || "lark-cli 返错" };
  }
  return { ok: true, data: result.data?.data || result.data };
}

async function actionList(params = {}) {
  const folder = params.folder || "inbox";
  const pageSize = params.pageSize || 20;
  const result = await larkCall([
    "mail", "+messages", "--folder", folder, "--limit", String(pageSize),
    ...(params.query ? ["--query", params.query] : []),
  ]);
  if (!result.ok) return result;
  if (!isLarkErrorOk(result.data)) {
    return { ok: false, error: "lark_cli_error", message: result.data?.error?.message || "lark-cli 返错" };
  }
  return {
    ok: true,
    data: {
      folder,
      total: result.data?.data?.messages?.length || 0,
      messages: result.data?.data?.messages || [],
    },
  };
}

async function actionReply(params) {
  if (!params?.messageId || !params?.body) {
    return { ok: false, error: "invalid_args", message: "messageId / body 必填" };
  }
  const args = ["mail", "+reply", "--message-id", params.messageId, "--body", params.body];
  if (params.send === true) args.push("--confirm-send");
  const result = await larkCall(args);
  if (!result.ok) return result;
  if (!isLarkErrorOk(result.data)) {
    return { ok: false, error: "lark_cli_error", message: result.data?.error?.message || "lark-cli 返错" };
  }
  return { ok: true, data: { action: "reply", messageId: params.messageId, sent: !!params.send } };
}

async function actionForward(params) {
  if (!params?.messageId || !params?.to) {
    return { ok: false, error: "invalid_args", message: "messageId / to 必填" };
  }
  const args = ["mail", "+forward", "--message-id", params.messageId, "--to", params.to];
  if (params.comment) args.push("--comment", params.comment);
  if (params.send === true) args.push("--confirm-send");
  const result = await larkCall(args);
  if (!result.ok) return result;
  if (!isLarkErrorOk(result.data)) {
    return { ok: false, error: "lark_cli_error", message: result.data?.error?.message || "lark-cli 返错" };
  }
  return { ok: true, data: { action: "forward", messageId: params.messageId, to: params.to, sent: !!params.send } };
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
      case "send": result = await actionSend(params); break;
      case "draft": result = await actionSend(params, { draftOnly: true }); break;
      case "read": result = await actionRead(params); break;
      case "list": result = await actionList(params); break;
      case "reply": result = await actionReply(params); break;
      case "forward": result = await actionForward(params); break;
      default: result = { ok: false, error: "missing_action", message: `未知 action: ${action} (支持: send/draft/read/list/reply/forward)` };
    }
  } catch (e) {
    const msg = e?.message || String(e);
    if (msg.includes("ECONN") || msg.includes("fetch") || msg.includes("timeout")) {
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
