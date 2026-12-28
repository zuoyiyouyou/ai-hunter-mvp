#!/usr/bin/env node
// AI Hunter · web-search skill
// 走 DuckDuckGo HTML 接口, 无需 API key
// 生产环境建议换 Serper / Bing / Brave Search API

// 简单的 HTML 解析: 用正则匹配 DuckDuckGo HTML 搜索结果块
// 格式参考: <a class="result__a" href="...">title</a> <a class="result__snippet">snippet</a>

const USER_AGENTS = [
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
];
function pickUA() {
  return USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
}

const REGION_MAP = {
  "cn-zh": "cn-zh",
  "us-en": "us-en",
  "wt-wt": "wt-wt",
};

async function ddgSearch(query, { limit = 10, region = "cn-zh", safeSearch = "moderate" } = {}) {
  const params = new URLSearchParams({
    q: query,
    kl: REGION_MAP[region] || "cn-zh",
   kp: safeSearch === "strict" ? "1" : safeSearch === "-1" ? "-2" : "-1",
  });
  const url = `https://html.duckduckgo.com/html/?${params.toString()}`;
  const res = await fetch(url, {
    headers: {
      "User-Agent": pickUA(),
      "Accept": "text/html,application/xhtml+xml",
      "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    if (res.status === 429) {
      throw Object.assign(new Error("DuckDuckGo 触发限流 (429)"), { code: "rate_limited" });
    }
    throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  }
  const html = await res.text();
  // 限流 / captcha 检测
  if (html.includes("captcha") || html.includes("Anomaly") || html.includes("rate limit")) {
    throw Object.assign(new Error("DuckDuckGo 触发 captcha"), { code: "rate_limited" });
  }
  return parseResults(html, limit);
}

/**
 * 解析 DuckDuckGo HTML 结果
 * 2025 格式: <div class="result ...">...<a class="result__a" href="...">title</a>...<a class="result__snippet">snippet</a>...</div>
 * 旧格式 fallback:  <h2 class="result__title"><a href="...">title</a></h2><a class="result__snippet">snippet</a>
 */
function parseResults(html, limit) {
  const results = [];
  // 匹配 <a class="result__a" href="URL">TITLE</a>
  const linkRe = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  // 匹配 <a class="result__snippet">SNIPPET</a>
  const snippetRe = /<a[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
  const links = [];
  let m;
  while ((m = linkRe.exec(html)) !== null) {
    const url = decodeURIComponent(m[1].replace(/&amp;/g, "&").replace(/^\/\/duckduckgo\.com\/l\/\?uddg=/, ""));
    const title = m[2].replace(/<[^>]+>/g, "").trim();
    links.push({ url, title });
  }
  const snippets = [];
  while ((m = snippetRe.exec(html)) !== null) {
    const snippet = m[1].replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
    snippets.push(snippet);
  }
  for (let i = 0; i < Math.min(links.length, limit); i++) {
    let url = links[i].url;
    // DuckDuckGo 跳转型 URL 清理
    if (url.startsWith("//")) url = "https:" + url;
    if (url.startsWith("/l/?") || url.includes("uddg=")) {
      const m2 = url.match(/uddg=([^&]+)/);
      if (m2) url = decodeURIComponent(m2[1]);
    }
    let source = "";
    try { source = new URL(url).hostname.replace(/^www\./, ""); } catch {}
    results.push({
      title: links[i].title,
      url,
      snippet: snippets[i] || "",
      source,
    });
  }
  return results;
}

// ============== Actions ==============
async function actionSearch(params) {
  if (!params?.query || typeof params.query !== "string") {
    return { ok: false, error: "invalid_args", message: "query 必填且是非空字符串" };
  }
  const limit = Math.min(params.limit || 10, 30);
  const results = await ddgSearch(params.query, {
    limit,
    region: params.region || "cn-zh",
    safeSearch: params.safeSearch || "moderate",
  });
  return {
    ok: true,
    data: {
      query: params.query,
      total: results.length,
      limit,
      results,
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
      case "search": result = await actionSearch(params); break;
      default: result = { ok: false, error: "missing_action", message: `未知 action: ${action} (支持: search)` };
    }
  } catch (e) {
    const msg = e?.message || String(e);
    if (e?.code === "rate_limited" || msg.includes("rate limit") || msg.includes("captcha")) {
      result = { ok: false, error: "rate_limited", message: msg };
    } else if (msg.includes("ECONN") || msg.includes("fetch") || msg.includes("timeout") || msg.includes("abort")) {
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
