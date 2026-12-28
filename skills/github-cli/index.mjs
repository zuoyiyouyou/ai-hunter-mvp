#!/usr/bin/env node
// AI Hunter · github-cli skill
// 包装 gh CLI (系统 PATH)

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const GH_BIN = process.env.GH_BIN || "gh";

const WRITE_ACTIONS = new Set(["issue:comment", "pr:create", "pr:merge", "issue:close", "repo:create", "release:create"]);

async function ghCall(args, { allowFail = true } = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(GH_BIN, args, {
      timeout: 30_000,
      maxBuffer: 10 * 1024 * 1024,
    });
    if (stderr) process.stderr.write(`[github-cli] stderr: ${stderr.slice(0, 200)}\n`);
    return { ok: true, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (e) {
    if (e?.killed) return { ok: false, error: "network_error", message: `gh 超时: ${e?.message}` };
    if (e?.code === "ENOENT") return { ok: false, error: "gh_missing", message: `找不到 gh CLI: ${GH_BIN}` };
    const msg = e?.stderr || e?.message || String(e);
    if (msg.includes("not logged") || msg.includes("auth login") || msg.includes("401")) {
      return { ok: false, error: "gh_auth_required", message: msg.slice(0, 500) };
    }
    return { ok: false, error: "gh_error", message: msg.slice(0, 500), exitCode: e?.code };
  }
}

function parseRepo(repo) {
  if (!repo || !repo.includes("/")) {
    return { ok: false, error: "invalid_args", message: "repo 必须是 owner/repo 格式" };
  }
  return { ok: true };
}

// ============== Actions ==============
async function actionIssueList(params) {
  const valid = parseRepo(params?.repo);
  if (!valid.ok) return valid;
  const state = params.state || "open";
  const limit = Math.min(params.limit || 30, 100);
  const args = [
    "issue", "list",
    "--repo", params.repo,
    "--state", state,
    "--limit", String(limit),
    "--json", "number,title,state,labels,author,createdAt,updatedAt,url",
  ];
  if (params.labels) args.push("--label", params.labels);
  const r = await ghCall(args);
  if (!r.ok) return r;
  try {
    const items = JSON.parse(r.stdout);
    return { ok: true, data: { action: "issue:list", repo: params.repo, state, total: items.length, items } };
  } catch (e) {
    return { ok: false, error: "gh_error", message: `JSON 解析失败: ${r.stdout.slice(0, 200)}` };
  }
}

async function actionIssueGet(params) {
  const valid = parseRepo(params?.repo);
  if (!valid.ok) return valid;
  if (!params.issueNumber) return { ok: false, error: "invalid_args", message: "issueNumber 必填" };
  const r = await ghCall([
    "issue", "view", String(params.issueNumber),
    "--repo", params.repo,
    "--json", "number,title,body,state,labels,author,createdAt,updatedAt,comments,url",
  ]);
  if (!r.ok) return r;
  try {
    return { ok: true, data: { action: "issue:get", repo: params.repo, issue: JSON.parse(r.stdout) } };
  } catch (e) {
    return { ok: false, error: "gh_error", message: `JSON 解析失败: ${r.stdout.slice(0, 200)}` };
  }
}

async function actionIssueComment(params) {
  if (params?.write !== true) {
    return { ok: false, error: "write_protected", message: "issue:comment 是写操作, 必须传 write=true" };
  }
  const valid = parseRepo(params?.repo);
  if (!valid.ok) return valid;
  if (!params.issueNumber || !params.body) return { ok: false, error: "invalid_args", message: "issueNumber / body 必填" };
  const r = await ghCall([
    "issue", "comment", String(params.issueNumber),
    "--repo", params.repo,
    "--body", params.body,
  ]);
  if (!r.ok) return r;
  return { ok: true, data: { action: "issue:comment", repo: params.repo, issueNumber: params.issueNumber, posted: true } };
}

async function actionPrList(params) {
  const valid = parseRepo(params?.repo);
  if (!valid.ok) return valid;
  const state = params.state || "open";
  const limit = Math.min(params.limit || 30, 100);
  const r = await ghCall([
    "pr", "list",
    "--repo", params.repo,
    "--state", state,
    "--limit", String(limit),
    "--json", "number,title,state,author,headRefName,baseRefName,createdAt,url,isDraft",
  ]);
  if (!r.ok) return r;
  try {
    const items = JSON.parse(r.stdout);
    return { ok: true, data: { action: "pr:list", repo: params.repo, state, total: items.length, items } };
  } catch (e) {
    return { ok: false, error: "gh_error", message: `JSON 解析失败: ${r.stdout.slice(0, 200)}` };
  }
}

async function actionPrGet(params) {
  const valid = parseRepo(params?.repo);
  if (!valid.ok) return valid;
  if (!params.prNumber) return { ok: false, error: "invalid_args", message: "prNumber 必填" };
  const r = await ghCall([
    "pr", "view", String(params.prNumber),
    "--repo", params.repo,
    "--json", "number,title,body,state,author,headRefName,baseRefName,createdAt,files,additions,deletions,url",
  ]);
  if (!r.ok) return r;
  try {
    return { ok: true, data: { action: "pr:get", repo: params.repo, pr: JSON.parse(r.stdout) } };
  } catch (e) {
    return { ok: false, error: "gh_error", message: `JSON 解析失败: ${r.stdout.slice(0, 200)}` };
  }
}

async function actionPrCreate(params) {
  if (params?.write !== true) {
    return { ok: false, error: "write_protected", message: "pr:create 是写操作, 必须传 write=true" };
  }
  const valid = parseRepo(params?.repo);
  if (!valid.ok) return valid;
  if (!params.title || !params.head || !params.base) {
    return { ok: false, error: "invalid_args", message: "title / head / base 必填" };
  }
  const args = [
    "pr", "create",
    "--repo", params.repo,
    "--title", params.title,
    "--body", params.body || "",
    "--head", params.head,
    "--base", params.base,
  ];
  if (params.draft) args.push("--draft");
  const r = await ghCall(args);
  if (!r.ok) return r;
  // gh 返 URL (例: https://github.com/owner/repo/pull/123)
  const url = r.stdout.split("\n").filter((l) => l.includes("github.com/"))[0] || "";
  const prNumMatch = url.match(/\/pull\/(\d+)/);
  return { ok: true, data: { action: "pr:create", repo: params.repo, url, prNumber: prNumMatch ? Number(prNumMatch[1]) : null } };
}

async function actionRepoClone(params) {
  const valid = parseRepo(params?.repo);
  if (!valid.ok) return valid;
  const args = ["repo", "clone", params.repo];
  if (params.dest) args.push(params.dest);
  const r = await ghCall(args);
  if (!r.ok) return r;
  return { ok: true, data: { action: "repo:clone", repo: params.repo, dest: params.dest || "(cwd)", output: r.stdout } };
}

async function actionRepoView(params) {
  const valid = parseRepo(params?.repo);
  if (!valid.ok) return valid;
  const r = await ghCall([
    "repo", "view", params.repo,
    "--json", "name,description,isPrivate,stargazerCount,defaultBranchRef,pushedAt,url",
  ]);
  if (!r.ok) return r;
  try {
    return { ok: true, data: { action: "repo:view", repo: JSON.parse(r.stdout) } };
  } catch (e) {
    return { ok: false, error: "gh_error", message: `JSON 解析失败: ${r.stdout.slice(0, 200)}` };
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
      case "issue:list": result = await actionIssueList(params); break;
      case "issue:get": result = await actionIssueGet(params); break;
      case "issue:comment": result = await actionIssueComment(params); break;
      case "pr:list": result = await actionPrList(params); break;
      case "pr:get": result = await actionPrGet(params); break;
      case "pr:create": result = await actionPrCreate(params); break;
      case "repo:clone": result = await actionRepoClone(params); break;
      case "repo:view": result = await actionRepoView(params); break;
      default: result = { ok: false, error: "missing_action", message: `未知 action: ${action} (支持: issue:list/get/comment, pr:list/get/create, repo:clone/view)` };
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
