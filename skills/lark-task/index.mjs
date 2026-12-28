#!/usr/bin/env node
// AI Hunter · lark-task skill
// 包装 lark-cli task 子命令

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
    if (stderr) process.stderr.write(`[lark-task] stderr: ${stderr.slice(0, 200)}\n`);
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

function normalizeTask(t) {
  return {
    taskId: t.task_id || t.id,
    summary: t.summary || t.title,
    description: t.description,
    status: t.status === 2 || t.status === "completed" ? "completed" : "pending",
    due: t.due?.timestamp ? new Date(Number(t.due.timestamp) * 1000).toISOString() : t.due,
    assignees: (t.assignees || []).map((a) => ({ id: a.id || a.user_id, name: a.name })),
    createdAt: t.created_at ? new Date(Number(t.created_at) * 1000).toISOString() : null,
    completedAt: t.completed_at ? new Date(Number(t.completed_at) * 1000).toISOString() : null,
    url: t.url,
  };
}

// ============== Actions ==============
async function actionList(params = {}) {
  const scope = params.scope || "my";
  const cmd = scope === "related" ? "+get-related-tasks" : "+get-my-tasks";
  const limit = Math.min(params.limit || 20, 50);
  const args = ["task", cmd, "--limit", String(limit)];
  if (params.status) args.push("--status", params.status);
  const r = await larkCall(args);
  if (!r.ok) return r;
  if (!isLarkErrorOk(r.data)) {
    return { ok: false, error: "lark_cli_error", message: r.data?.error?.message || "lark-cli 返错" };
  }
  const raw = r.data?.data?.tasks || r.data?.data?.items || r.data?.tasks || [];
  return {
    ok: true,
    data: {
      action: "list",
      scope,
      total: raw.length,
      tasks: raw.map(normalizeTask),
    },
  };
}

async function actionCreate(params) {
  if (!params?.summary) {
    return { ok: false, error: "invalid_args", message: "summary 必填" };
  }
  const args = ["task", "+create", "--summary", params.summary];
  if (params.description) args.push("--description", params.description);
  if (params.due) args.push("--due", String(Math.floor(new Date(params.due).getTime() / 1000)));
  if (params.assignees?.length) args.push("--assignees", params.assignees.join(","));
  const r = await larkCall(args);
  if (!r.ok) return r;
  if (!isLarkErrorOk(r.data)) {
    return { ok: false, error: "lark_cli_error", message: r.data?.error?.message || "lark-cli 返错" };
  }
  const task = r.data?.data?.task || r.data?.task;
  return {
    ok: true,
    data: {
      action: "create",
      task: task ? normalizeTask(task) : { summary: params.summary, status: "pending" },
    },
  };
}

async function actionComplete(params) {
  if (!params?.taskId) return { ok: false, error: "invalid_args", message: "taskId 必填" };
  const r = await larkCall(["task", "+complete", "--task-id", params.taskId]);
  if (!r.ok) return r;
  if (!isLarkErrorOk(r.data)) {
    return { ok: false, error: "lark_cli_error", message: r.data?.error?.message || "lark-cli 返错" };
  }
  return { ok: true, data: { action: "complete", taskId: params.taskId, status: "completed" } };
}

async function actionReopen(params) {
  if (!params?.taskId) return { ok: false, error: "invalid_args", message: "taskId 必填" };
  const r = await larkCall(["task", "+reopen", "--task-id", params.taskId]);
  if (!r.ok) return r;
  if (!isLarkErrorOk(r.data)) {
    return { ok: false, error: "lark_cli_error", message: r.data?.error?.message || "lark-cli 返错" };
  }
  return { ok: true, data: { action: "reopen", taskId: params.taskId, status: "pending" } };
}

async function actionSearch(params) {
  if (!params?.query) return { ok: false, error: "invalid_args", message: "query 必填" };
  const limit = Math.min(params.limit || 20, 50);
  const r = await larkCall(["task", "+search", "--query", params.query, "--limit", String(limit)]);
  if (!r.ok) return r;
  if (!isLarkErrorOk(r.data)) {
    return { ok: false, error: "lark_cli_error", message: r.data?.error?.message || "lark-cli 返错" };
  }
  const raw = r.data?.data?.tasks || r.data?.data?.items || r.data?.tasks || [];
  return {
    ok: true,
    data: {
      action: "search",
      query: params.query,
      total: raw.length,
      tasks: raw.map(normalizeTask),
    },
  };
}

async function actionAssign(params) {
  if (!params?.taskId || !params?.assignees?.length) {
    return { ok: false, error: "invalid_args", message: "taskId / assignees 必填" };
  }
  const r = await larkCall([
    "task", "+assign",
    "--task-id", params.taskId,
    "--assignees", params.assignees.join(","),
  ]);
  if (!r.ok) return r;
  if (!isLarkErrorOk(r.data)) {
    return { ok: false, error: "lark_cli_error", message: r.data?.error?.message || "lark-cli 返错" };
  }
  return { ok: true, data: { action: "assign", taskId: params.taskId, assignees: params.assignees } };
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
      case "list": result = await actionList(params); break;
      case "create": result = await actionCreate(params); break;
      case "complete": result = await actionComplete(params); break;
      case "reopen": result = await actionReopen(params); break;
      case "search": result = await actionSearch(params); break;
      case "assign": result = await actionAssign(params); break;
      default: result = { ok: false, error: "missing_action", message: `未知 action: ${action} (支持: list/create/complete/reopen/search/assign)` };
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
