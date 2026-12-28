// AI Hunter Connector · popup 逻辑
//
// 流程: 配置令牌 → 读取当前页简历 → 解析 → 查重 → (不重复: 入库 / 重复: 四个动作)
//
// 铁律:
//   1. 所有写操作 (入库/更新/存附件) 都由**用户点按钮**触发, 扩展不会自动执行
//   2. 令牌存在 chrome.storage.local, 密码不存
//   3. 任何失败都把服务端原话显示出来, 不自作主张

// API 基址。
//   默认 = 生产 (https://aihunter.example.com)。
//   测试版打包时, 构建脚本会往 src/config.js 写 globalThis.AIH_API_BASE = 测试地址,
//   于是同一个包可以指向 lh 上的测试实例 (127.0.0.1:3001), 不用改任何业务代码。
const API = globalThis.AIH_API_BASE || "https://aihunter.example.com";
const TOKEN_KEY = "aihunter_ext_token";
const META_KEY = "aihunter_ext_meta";

const $ = (id) => document.getElementById(id);
const show = (el, on) => el.classList.toggle("hide", !on);

let state = { token: null, meta: null, collected: null, parsed: null, dup: null };

// ============== 令牌 ==============

async function loadToken() {
  const got = await chrome.storage.local.get([TOKEN_KEY, META_KEY]);
  state.token = got[TOKEN_KEY] || null;
  state.meta = got[META_KEY] || null;
  if (state.token) {
    show($("token-setup"), false);
    show($("token-ready"), true);
    $("token-name").textContent = (state.meta && state.meta.name) || "-";
    // 权限一项一个 chip —— 整项折行, 不会被拆成 "candi date:create"
    const scopes = (state.meta && state.meta.scopes) || [];
    $("token-scopes").innerHTML = scopes.length
      ? scopes.map((s) => `<span class="chip">${esc(s)}</span>`).join("")
      : "-";
    $("token-exp").textContent = (state.meta && state.meta.expiresAt) || "-";
    $("token-state").textContent = "已配置";
    $("token-state").className = "tag ok";
  } else {
    show($("token-setup"), true);
    show($("token-ready"), false);
    $("token-state").textContent = "未配置";
    $("token-state").className = "tag";
  }
}

async function issueToken() {
  const phone = $("in-phone").value.trim();
  const password = $("in-pass").value;
  show($("token-err"), false);
  if (!phone || !password) {
    $("token-err").textContent = "请填写手机号与密码";
    show($("token-err"), true);
    return;
  }
  $("btn-issue").disabled = true;
  $("btn-issue").textContent = "签发中...";
  try {
    const r = await fetch(`${API}/api/extension/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // 显式申请扩展自己需要的 5 项权限。
      //   服务端默认只发 3 项 (dup:check / resume:parse / candidate:create) ⇒
      //   重复人选的「更新简历」「存成附件」两个动作会 403 forbidden_scope。
      //   这里拿不到 admin / cron 等任何越界能力, 令牌随时可撤销。
      body: JSON.stringify({
        phone,
        password,
        name: "ego(lite) AI Hunter Connector",
        scopes: ["dup:check", "resume:parse", "candidate:create", "candidate:update", "attachment:save"],
      }),
    });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.message || `http ${r.status}`);
    await chrome.storage.local.set({
      [TOKEN_KEY]: j.token,
      [META_KEY]: { name: "ego(lite) AI Hunter Connector", scopes: j.scopes, expiresAt: j.expiresAt, id: j.id },
    });
    $("in-pass").value = "";
    await loadToken();
  } catch (e) {
    $("token-err").textContent = String(e.message || e);
    show($("token-err"), true);
  } finally {
    $("btn-issue").disabled = false;
    $("btn-issue").textContent = "换取扩展令牌";
  }
}

async function revokeToken() {
  if (!state.token || !state.meta || !state.meta.id) return;
  if (!confirm("撤销后扩展将无法再录入简历，确定？")) return;
  try {
    const r = await fetch(`${API}/api/extension/token/${state.meta.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${state.token}` },
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.message || `http ${r.status}`);
  } catch (e) {
    $("token-err").textContent = String(e.message || e);
    show($("token-err"), true);
  } finally {
    await chrome.storage.local.remove([TOKEN_KEY, META_KEY]);
    await loadToken();
  }
}

// ============== API 调用 ==============

async function api(path, body, method = "POST") {
  if (!state.token) throw new Error("还没有配置令牌");
  const r = await fetch(`${API}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${state.token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({ error: "bad_json", message: `http ${r.status}` }));
  if (!r.ok) throw new Error(j.message || j.error || `http ${r.status}`);
  return j;
}

// ============== 采集 ==============

async function collect() {
  show($("collect-err"), false);
  $("btn-collect").disabled = true;
  $("btn-collect").textContent = "读取中...";
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) throw new Error("拿不到当前标签页");
    const res = await chrome.tabs.sendMessage(tab.id, { type: "collect_resume" });
    if (!res || !res.ok) throw new Error((res && res.error) || "页面没有响应 (请确认该页已加载完简历)");
    state.collected = res;
    $("collect-state").textContent = res.platformLabel || "已读取";
    $("collect-state").className = "tag ok";
    $("cv-platform").textContent = `${res.platformLabel || res.platform}${res.frameCount ? ` (含 ${res.frameCount} 个内嵌文档)` : ""}`;
    $("cv-name").textContent = res.name || "（交给服务端解析）";
    $("cv-phone").textContent = res.phone || "未取到";
    $("cv-email").textContent = res.email || "未取到";
    $("cv-len").textContent = `${res.textLength} 字`;
    show($("collect-empty"), false);
    show($("collect-done"), true);
  } catch (e) {
    $("collect-err").textContent = String(e.message || e);
    show($("collect-err"), true);
  } finally {
    $("btn-collect").disabled = false;
    $("btn-collect").textContent = "读取当前页面简历";
  }
}

// ============== 解析 + 查重 ==============

async function parseAndCheck() {
  show($("result-err"), false);
  $("btn-parse").disabled = true;
  $("btn-parse").textContent = "解析中...";
  try {
    const c = state.collected;
    if (!c || !c.text) throw new Error("先读取当前页面简历");
    if (c.textLength < 200) throw new Error(`抓到的文本太少 (${c.textLength} 字), 可能在错误页面`);

    const parsed = await api("/api/resume/parse", {
      source: "manual",
      content: c.text.slice(0, 100000),
      sourceUrl: c.url,
      mode: "auto",
    });
    state.parsed = parsed.candidate || {};

    const cand = state.parsed;
    const dup = await api("/api/extension/check-duplicate", {
      name: cand.name,
      email: cand.email,
      phone: cand.phone,
      currentCompany: cand.currentCompany,
      currentPosition: cand.currentPosition,
    });
    state.dup = dup;

    renderResult();
    show($("card-result"), true);
  } catch (e) {
    $("result-err").textContent = String(e.message || e);
    show($("result-err"), true);
    show($("card-result"), true);
  } finally {
    $("btn-parse").disabled = false;
    $("btn-parse").textContent = "解析并查重";
  }
}

function renderResult() {
  const cand = state.parsed || {};
  const dup = state.dup || {};
  const box = $("result-body");
  const actions = $("result-actions");
  actions.innerHTML = "";

  // 学历可能是字符串 ("本科")、数组, 也可能是**一串 JSON 文本** ——
  // 服务端解析器产出的 education 就是 JSON.stringify(array) ⇒ 不解开就是一屏 JSON。
  const parseMaybeJsonArray = (v) => {
    if (Array.isArray(v)) return v;
    if (typeof v === "string" && v.trim().startsWith("[")) {
      try {
        const p = JSON.parse(v);
        return Array.isArray(p) ? p : null;
      } catch (e) {
        return null;
      }
    }
    return null;
  };

  const fmtEdu = (c) => {
    const arr = parseMaybeJsonArray(c.educations) || parseMaybeJsonArray(c.education);
    if (arr) {
      const txt = arr
        .map((e) => [e.school, e.degree, e.major].filter(Boolean).join(" · "))
        .filter(Boolean)
        .join(" / ");
      return txt || "-";
    }
    return c.education || "-";
  };

  const rows = [
    ["姓名", cand.name || "-"],
    ["现任", `${cand.currentCompany || "-"}${cand.currentPosition ? " · " + cand.currentPosition : ""}`],
    ["年限", cand.totalWorkYears != null ? cand.totalWorkYears + " 年" : "-"],
    ["城市", cand.location || "-"],
    ["学历", fmtEdu(cand)],
    ["手机", cand.phone || "-"],
    ["邮箱", cand.email || "-"],
    ["技能", Array.isArray(cand.skills) ? cand.skills.slice(0, 12).join(", ") : "-"],
  ];

  let html = `<div class="res-box"><h4>解析结果</h4>` +
    rows.map(([k, v]) => `<div class="kv"><span>${k}</span><b>${esc(v)}</b></div>`).join("") +
    `</div>`;

  if (dup.isDuplicate && dup.candidate) {
    const hit = dup.candidate;
    html += `<div class="res-box"><h4>发现重复人选</h4>` +
      `<div class="kv"><span>命中</span><b>${esc(hit.name || "-")}</b></div>` +
      `<div class="kv"><span>现任</span><b>${esc(hit.currentCompany || "-")}</b></div>` +
      `<div class="kv"><span>置信度</span><b>${dup.confidence != null ? dup.confidence : "-"}</b></div>` +
      `<div class="line">重复原因: ${esc(dup.reason || "-")}</div>` +
      `<div class="line"><a href="https://aihunter.example.com/advisor/candidates/${hit.id}" target="_blank">打开那个人选去处理 →</a></div>` +
      `</div>`;
    $("result-state").textContent = "重复";
    $("result-state").className = "tag warn";

    const mk = (label, cls, fn) => {
      const b = document.createElement("button");
      b.className = "btn " + (cls || "");
      b.textContent = label;
      b.onclick = fn;
      actions.appendChild(b);
    };
    mk("存成附件", "", () => doIngest("attachment"));
    mk("更新简历", "", () => doIngest("update"));
    mk("加入项目", "", () => {
      // ⚠️ 必须指向**命中的重复人选** (hit.id)。原来用的是 state.parsed.id ——
      //   重复场景下解析出的候选人根本还没入库, 没有 id ⇒ 链接是空的, 点开是 404。
      window.open(`${API}/advisor/candidates/${hit.id}`, "_blank");
      $("result-err").textContent = "请在人选页点击「加入项目」完成 (扩展不做项目选择)";
      show($("result-err"), true);
    });
    mk("不入库", "danger", () => {
      $("result-state").textContent = "已跳过";
      $("result-state").className = "tag";
      actions.innerHTML = "";
    });
  } else {
    html += `<div class="res-box"><h4>未发现重复</h4><div class="line">可以安全入库。</div></div>`;
    $("result-state").textContent = "无重复";
    $("result-state").className = "tag ok";
    const b = document.createElement("button");
    b.className = "btn primary";
    b.textContent = "录入 AI Hunter";
    b.onclick = () => doIngest("create");
    actions.appendChild(b);
  }
  box.innerHTML = html;
}

/**
 * 入库前把「JSON 字符串形态」的字段规整成真正的数组。
 * 服务端解析器产出的是 education / workExperiences / projectExperiences 的 JSON 文本,
 * 子表那边能自己解, 但统一成数组更稳 (也避免 education 落到主表时是一坨 JSON)。
 */
function normalizeForIngest(cand) {
  const out = Object.assign({}, cand);
  const j = (v) => {
    if (Array.isArray(v)) return v;
    if (typeof v === "string" && v.trim().startsWith("[")) {
      try {
        const p = JSON.parse(v);
        return Array.isArray(p) ? p : null;
      } catch (e) {
        return null;
      }
    }
    return null;
  };
  const edu = j(cand.educations) || j(cand.education);
  if (edu) {
    out.educations = edu;
    out.education = edu;
  }
  const we = j(cand.workExperiences) || j(cand.workExperience);
  if (we) out.workExperiences = we;
  const pe = j(cand.projectExperiences);
  if (pe) out.projectExperiences = pe;
  return out;
}

/**
 * ⚠️ 这里**不做任何字段删减**。
 *
 * 2026-12-10 拍板 (维护者): 「不要剥离, 很多岗位是卡年龄和性别的」。
 * ⇒ 年龄、性别、院校层次这些字段**照常保留、照常入库**, 供岗位筛选直接用。
 *
 * 早先这里有一版"合规剥离" (剔 age/gender/school_tier), 已按上面的决定整体撤掉 ——
 * 扩展只做两件事: ① 把 JSON 字符串形态的字段规整成数组; ② 补上平台来源链接。
 * 其余字段**原样透传**, 解析器抽到什么就是什么。
 */

async function doIngest(kind) {
  show($("result-err"), false);
  const cand = normalizeForIngest(state.parsed || {});
  // 把平台来源链接带上 (服务端落的是 sourceUrl = candidate.rawUrl)。
  // 不带的话人选页没有"回看原简历"的入口 —— 采集来源就断了。
  if (state.collected && state.collected.url && !cand.rawUrl) {
    cand.rawUrl = state.collected.url;
    cand.source = state.collected.platform || cand.source;
  }
  try {
    if (kind === "create") {
      const r = await api("/api/extension/ingest", { candidate: cand, mode: "create" });
      $("result-state").textContent = "已入库";
      $("result-state").className = "tag ok";
      $("result-body").insertAdjacentHTML(
        "beforeend",
        `<div class="res-box"><h4>已录入</h4><div class="line">候选人 id: ${esc(r.id || "-")}</div>` +
        `<div class="line"><a href="https://aihunter.example.com/advisor/candidates/${r.id}" target="_blank">打开人选页 →</a></div></div>`,
      );
    } else if (kind === "attachment") {
      const r = await api("/api/extension/ingest", {
        candidate: cand,
        mode: "ingest-batch",
        dedupStrategy: "keep-history-only",
      });
      $("result-state").textContent = "已存为附件";
      $("result-state").className = "tag ok";
      $("result-body").insertAdjacentHTML(
        "beforeend",
        `<div class="res-box"><h4>已存成附件</h4><div class="line">未新建候选人, 原简历保留</div>` +
        `<div class="line">结果: ${esc(JSON.stringify(r.results || r).slice(0, 200))}</div></div>`,
      );
    } else if (kind === "update") {
      const hit = state.dup && state.dup.candidate;
      if (!hit) throw new Error("没有可更新的重复人选");
      const r = await api("/api/extension/ingest", { candidate: cand, mode: "update", candidateId: hit.id });
      $("result-state").textContent = "已更新";
      $("result-state").className = "tag ok";
      $("result-body").insertAdjacentHTML(
        "beforeend",
        `<div class="res-box"><h4>已更新</h4><div class="line">候选人 id: ${esc(r.id || hit.id)}</div></div>`,
      );
    }
  } catch (e) {
    $("result-err").textContent = String(e.message || e);
    show($("result-err"), true);
  }
}

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
}

// ============== 启动 ==============

document.addEventListener("DOMContentLoaded", async () => {
  await loadToken();
  $("btn-issue").onclick = issueToken;
  $("btn-reissue").onclick = async () => {
    await chrome.storage.local.remove([TOKEN_KEY, META_KEY]);
    await loadToken();
  };
  $("btn-revoke").onclick = revokeToken;
  $("btn-collect").onclick = collect;
  $("btn-recollect").onclick = collect;
  $("btn-parse").onclick = parseAndCheck;
});
