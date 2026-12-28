#!/usr/bin/env node
// AI Hunter API 客户端 —— 供「简历采集 → 查重 → 录入」链路使用
//
// 职责 (只做这三件事, 不越界):
//   1. 登录 / 续期 session (HMAC cookie), 带缓存
//   2. 解析简历      POST /api/resume/parse
//   3. 查重 / 录入   POST /api/extension/check-duplicate | /api/extension/ingest
//
// 身份:
//   读 ~/.ai-hunter/.env 的 AI_HUNTER_PHONE / AI_HUNTER_PASSWORD (与既有 CRON_SECRET 同处),
//   登录后把 cookie 缓存在 ~/.liepin-cli/ai-hunter-session.json (600),
//   过期自动重登。**不把凭据写进任何代码或日志**。
//
// 边界 (与 headhunter-agent 第十章一致):
//   - 本模块只做「读」和「入库」; 重复候选人**不自动覆盖**, 由调用方显式选策略。
//   - 不做任何对外发送 (打招呼/加好友/邮件)。

import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const BASE = process.env.AI_HUNTER_BASE || "https://aihunter.example.com";
const ENV_FILE = path.join(os.homedir(), ".ai-hunter", ".env");
const CACHE_DIR = path.join(os.homedir(), ".liepin-cli");
const CACHE_FILE = path.join(CACHE_DIR, "ai-hunter-session.json");

/** 读 ~/.ai-hunter/.env (KEY=VALUE, 不整体 export, 只取需要的) */
export function readEnvFile(file = ENV_FILE) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

function envValue(key) {
  if (process.env[key]) return process.env[key];
  return readEnvFile()[key];
}

async function login() {
  const phone = envValue("AI_HUNTER_PHONE");
  const password = envValue("AI_HUNTER_PASSWORD");
  if (!phone || !password) {
    throw new Error(
      `缺少 AI_HUNTER_PHONE / AI_HUNTER_PASSWORD —— 请写入 ${ENV_FILE}（格式: AI_HUNTER_PHONE=... / AI_HUNTER_PASSWORD=...）`,
    );
  }
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone, password }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`登录失败 http=${r.status} ${JSON.stringify(j).slice(0, 200)}`);
  // 从 set-cookie 取 session
  const raw = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  const hit = raw.find((c) => c.startsWith("ai-hunter-session="));
  if (!hit) throw new Error("登录响应里没有 ai-hunter-session cookie");
  const cookie = hit.split(";")[0];
  const userId = raw.find((c) => c.startsWith("ai-hunter-user-id="));
  const full = userId ? `${cookie}; ${userId.split(";")[0]}` : cookie;
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true, mode: 0o700 });
    fs.writeFileSync(CACHE_FILE, JSON.stringify({ cookie: full, at: Date.now() }), { mode: 0o600 });
  } catch {}
  return full;
}

/** 取一个可用的 session cookie (缓存优先, 失败自动重登一次) */
export async function ensureCookie(force = false) {
  if (!force) {
    try {
      const c = JSON.parse(fs.readFileSync(CACHE_FILE, "utf8"));
      if (c?.cookie) {
        // ⚠️ 探针必须直接用 fetch, 不能走 api() —— api() 在没有 cookie 时会回调
        //    ensureCookie(), 而 ensureCookie 又调 api() ⇒ 无限递归 (实测报
        //    "Maximum call stack size exceeded")。
        const probe = await fetch(`${BASE}/api/extension/check-duplicate`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: c.cookie },
          body: JSON.stringify({ name: "__probe__", email: "", phone: "" }),
        });
        if (probe.status !== 401) return c.cookie;
      }
    } catch {}
  }
  return await login();
}

async function api(pathname, { method = "GET", body, cookie } = {}) {
  const c = cookie || (await ensureCookie());
  const headers = { Cookie: c };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const r = await fetch(`${BASE}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 400) }; }
  return { status: r.status, ok: r.ok, body: json };
}

/** 解析简历。pdf/docx 传 contentBase64, 其它传 content 文本。 */
export async function parseResume({ source = "manual", content, contentBase64, sourceUrl, mode = "auto" }) {
  return await api("/api/resume/parse", {
    method: "POST",
    body: { source, content, contentBase64, sourceUrl, mode },
  });
}

/**
 * 查重: 精确 / 公司 / LLM 履历段三维
 *
 * excludeCandidateId: 排除调用方自己。
 *   2026-12-10 实测踩坑: 顾问在人选详情页上查重时, 拿的就是这个人选自己 ——
 *   不排除必然命中自己 (confidence 0.85), 页面永远显示"重复", 功能等于不可用。
 *   这个参数**必须透传**, 漏了就会命中自己。
 */
export async function checkDuplicate({
  name, email, phone, currentCompany, currentPosition, workExperiences, excludeCandidateId,
}) {
  return await api("/api/extension/check-duplicate", {
    method: "POST",
    body: { name, email, phone, currentCompany, currentPosition, workExperiences, excludeCandidateId },
  });
}

/**
 * 录入。
 * mode: create | update | ingest-batch
 * dedupStrategy (ingest-batch 命中重复时): skip | replace | keep-both | keep-history-only
 */
export async function ingest({ candidate, mode = "create", candidateId, dedupStrategy }) {
  return await api("/api/extension/ingest", {
    method: "POST",
    body: { candidate, mode, candidateId, dedupStrategy },
  });
}

/** 把 PDF 读成 base64 (给 parseResume 用) */
export function pdfToBase64(file) {
  return fs.readFileSync(file).toString("base64");
}

export const HUNTER_BASE = BASE;
