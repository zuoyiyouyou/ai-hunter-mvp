#!/usr/bin/env node
// AI Hunter · lark-calendar skill
// 包装 lark-cli calendar 命令

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const LARK_CLI = process.env.LARK_CLI_BIN || "lark-cli";

const SCOPE_MISSING_HINT = {
  code: "calendar_scope_missing",
  message: "飞书 App 缺 calendar scope, 请去 https://open.feishu.cn/app/cli_0000000000000001/auth?q=calendar 加 4 个 scope 并重新 OAuth",
  requiredScopes: [
    "calendar:calendar",
    "calendar:calendar:readonly",
    "calendar:calendar.event:create",
    "calendar:calendar.event:read",
  ],
};

// ============== lark-cli wrapper ==============
async function larkCall(args) {
  try {
    const { stdout, stderr } = await execFileAsync(LARK_CLI, args, {
      timeout: 30_000,
      maxBuffer: 10 * 1024 * 1024,
    });
    if (stderr) process.stderr.write(`[lark-calendar] stderr: ${stderr.slice(0, 200)}\n`);
    if (!stdout.trim()) return { ok: false, error: "empty_response", message: "lark-cli 没返 stdout" };
    try {
      const data = JSON.parse(stdout);
      return { ok: true, data };
    } catch (e) {
      return { ok: true, data: stdout.trim() };
    }
  } catch (e) {
    const msg = e?.stderr || e?.message || String(e);
    if (e?.killed) return { ok: false, error: "network_error", message: `lark-cli 超时: ${msg}` };
    if (e?.code === "ENOENT") return { ok: false, error: "lark_cli_missing", message: `找不到 lark-cli: ${LARK_CLI}` };
    // scope missing 检测
    if (msg.includes("scope") || msg.includes("99991663") || msg.includes("99991664")) {
      return { ok: false, error: "calendar_scope_missing", message: msg.slice(0, 500), details: SCOPE_MISSING_HINT };
    }
    return { ok: false, error: "lark_cli_error", message: msg.slice(0, 500) };
  }
}

function isoToUnix(iso) {
  return Math.floor(new Date(iso).getTime() / 1000);
}

// ============== Actions ==============
async function actionList(params) {
  if (!params?.start || !params?.end) {
    return { ok: false, error: "invalid_args", message: "start / end 必填" };
  }
  const startUnix = isoToUnix(params.start);
  const endUnix = isoToUnix(params.end);
  const result = await larkCall([
    "calendar", "events", "instance_view",
    "--params", JSON.stringify({
      calendar_id: "primary",
      start_time: String(startUnix),
      end_time: String(endUnix),
      ...(params.query ? { keyword: params.query } : {}),
      ...(params.pageSize ? { limit: String(params.pageSize) } : {}),
    }),
  ]);
  if (!result.ok) return result;
  // 飞书返 { code, msg, data: { items: [...], has_more } }
  const data = result.data?.data || result.data || {};
  const events = (data.items || []).map((e) => ({
    eventId: e.event_id,
    summary: e.summary || "",
    startTime: e.start_time ? new Date(Number(e.start_time) * 1000).toISOString() : null,
    endTime: e.end_time ? new Date(Number(e.end_time) * 1000).toISOString() : null,
    location: e.location?.name || "",
    attendees: (e.attendees || []).map((a) => ({ id: a.user_id, type: a.type })),
    status: e.status,
  }));
  return {
    ok: true,
    data: {
      total: events.length,
      hasMore: !!data.has_more,
      events,
    },
  };
}

async function actionCreate(params) {
  if (!params?.summary || !params?.start || !params?.end) {
    return { ok: false, error: "invalid_args", message: "summary / start / end 必填" };
  }
  const eventData = {
    summary: params.summary,
    description: params.description || "",
    start_time: { timestamp: String(isoToUnix(params.start)), timezone: "Asia/Shanghai" },
    end_time: { timestamp: String(isoToUnix(params.end)), timezone: "Asia/Shanghai" },
    need_notification: true,
    ...(params.attendees?.length ? { attendees: params.attendees.map((id) => ({ id, type: "user" })) } : {}),
    ...(params.location ? { location: { name: params.location } } : {}),
  };
  const result = await larkCall([
    "calendar", "events", "create",
    "--data", JSON.stringify({ calendar_id: "primary", event: eventData }),
  ]);
  if (!result.ok) return result;
  const data = result.data?.data || result.data || {};
  return {
    ok: true,
    data: {
      eventId: data.event?.event_id,
      summary: params.summary,
      start: params.start,
      end: params.end,
    },
  };
}

async function actionUpdate(params) {
  if (!params?.eventId) {
    return { ok: false, error: "invalid_args", message: "eventId 必填" };
  }
  const patch = {};
  if (params.summary) patch.summary = params.summary;
  if (params.description !== undefined) patch.description = params.description;
  if (params.start) patch.start_time = { timestamp: String(isoToUnix(params.start)), timezone: "Asia/Shanghai" };
  if (params.end) patch.end_time = { timestamp: String(isoToUnix(params.end)), timezone: "Asia/Shanghai" };
  if (params.location) patch.location = { name: params.location };
  if (Object.keys(patch).length === 0) {
    return { ok: false, error: "invalid_args", message: "至少传一个要改的字段" };
  }
  const result = await larkCall([
    "calendar", "events", "patch",
    "--params", JSON.stringify({ calendar_id: "primary", event_id: params.eventId }),
    "--data", JSON.stringify({ event: patch }),
  ]);
  if (!result.ok) return result;
  return { ok: true, data: { eventId: params.eventId, updated: Object.keys(patch) } };
}

async function actionDelete(params) {
  if (!params?.eventId) {
    return { ok: false, error: "invalid_args", message: "eventId 必填" };
  }
  const result = await larkCall([
    "calendar", "events", "delete",
    "--params", JSON.stringify({ calendar_id: "primary", event_id: params.eventId }),
  ]);
  if (!result.ok) return result;
  return { ok: true, data: { eventId: params.eventId, deleted: true } };
}

async function actionGet(params) {
  if (!params?.eventId) {
    return { ok: false, error: "invalid_args", message: "eventId 必填" };
  }
  const result = await larkCall([
    "calendar", "events", "get",
    "--params", JSON.stringify({ calendar_id: "primary", event_id: params.eventId }),
  ]);
  if (!result.ok) return result;
  const data = result.data?.data || result.data || {};
  const e = data.event || {};
  return {
    ok: true,
    data: {
      eventId: e.event_id,
      summary: e.summary,
      description: e.description,
      startTime: e.start_time ? new Date(Number(e.start_time) * 1000).toISOString() : null,
      endTime: e.end_time ? new Date(Number(e.end_time) * 1000).toISOString() : null,
      location: e.location?.name || "",
      attendees: (e.attendees || []).map((a) => ({ id: a.user_id })),
      status: e.status,
    },
  };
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
      case "update": result = await actionUpdate(params); break;
      case "delete": result = await actionDelete(params); break;
      case "get": result = await actionGet(params); break;
      default: result = { ok: false, error: "missing_action", message: `未知 action: ${action} (支持: list/create/update/delete/get)` };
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
