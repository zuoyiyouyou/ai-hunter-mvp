#!/usr/bin/env node
// AI Hunter · lark-contact skill
// 包装 lark-cli contact 子命令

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
    if (stderr) process.stderr.write(`[lark-contact] stderr: ${stderr.slice(0, 200)}\n`);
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

function normalizeUser(u) {
  return {
    userId: u.open_id || u.user_id || u.union_id,
    name: u.name,
    enName: u.en_name,
    email: u.email,
    mobile: u.mobile,
    avatar: u.avatar?.url || u.avatar_url,
    department: Array.isArray(u.department) ? u.department.map((d) => d.name || d) : (u.departments || []),
    title: u.job_title || u.title,
    status: u.status?.is_active === false ? "offboarded" : "active",
  };
}

// ============== Actions ==============
async function actionSearch(params) {
  if (!params?.query) {
    return { ok: false, error: "invalid_args", message: "query 必填" };
  }
  const result = await larkCall([
    "contact", "+search-user",
    "--query", params.query,
    "--limit", String(params.pageSize || 20),
  ]);
  if (!result.ok) return result;
  if (!isLarkErrorOk(result.data)) {
    return { ok: false, error: "lark_cli_error", message: result.data?.error?.message || "lark-cli 返错" };
  }
  const users = (result.data?.data?.users || result.data?.users || []).map(normalizeUser);
  return { ok: true, data: { total: users.length, query: params.query, users } };
}

async function actionMe() {
  const result = await larkCall(["contact", "+get-user"]);
  if (!result.ok) return result;
  if (!isLarkErrorOk(result.data)) {
    return { ok: false, error: "lark_cli_error", message: result.data?.error?.message || "lark-cli 返错" };
  }
  const u = result.data?.data?.user || result.data?.user;
  return { ok: true, data: normalizeUser(u) };
}

async function actionGet(params) {
  if (!params?.userId) {
    return { ok: false, error: "invalid_args", message: "userId 必填" };
  }
  const result = await larkCall(["contact", "+get-user", "--user-id", params.userId]);
  if (!result.ok) return result;
  if (!isLarkErrorOk(result.data)) {
    return { ok: false, error: "lark_cli_error", message: result.data?.error?.message || "lark-cli 返错" };
  }
  const u = result.data?.data?.user || result.data?.user;
  return { ok: true, data: normalizeUser(u) };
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
      case "search": result = await actionSearch(params); break;
      case "me": result = await actionMe(); break;
      case "get": result = await actionGet(params); break;
      default: result = { ok: false, error: "missing_action", message: `未知 action: ${action} (支持: search/me/get)` };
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
