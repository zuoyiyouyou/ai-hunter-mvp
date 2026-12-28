---
name: web-search
description: |
  Web 搜索 (走 DuckDuckGo HTML 接口, 无需 API key)。
  使用场景: (1) 候选人公司背景调查 (2) 行业动态查询 (3) 竞品薪资调研 (4) 公司近期新闻。
  返回: 搜索结果列表 (含 title / url / snippet / source)。
  注意: DuckDuckGo 限流, 不要并发 5+ 次。生产环境建议接付费 API (Serper/Bing)。
  不要用于: 内网/限内文档 (无 web 索引), 隐私敏感查询 (DuckDuckGo 仍会上报 IP)。
license: MIT
metadata:
  author: ai-hunter
  version: 0.1.0
  category: search
allowed-tools: ""
---

# web-search · Web 搜索 skill

## 快速开始

```bash
node skills/web-search/index.mjs '{"action":"search","params":{"query":"字节跳动 AI Lab 招聘 P7 架构师"}}'
```

## 支持的 action

### `search` — Web 搜索
| 参数 | 必填 | 默认 | 说明 |
|------|------|------|------|
| query | ✅ | - | 搜索关键词 |
| limit | ❌ | 10 | ≤ 30 |
| region | ❌ | cn-zh | cn-zh / us-en / wt-wt (区域) |
| safeSearch | ❌ | moderate | strict / moderate / -1 (off) |

## 输出格式

```json
{
  "ok": true,
  "data": {
    "query": "字节跳动 AI Lab",
    "total": 10,
    "results": [
      { "title": "...", "url": "https://...", "snippet": "...", "source": "example.com" },
      ...
    ]
  }
}
```

## 实现

走 DuckDuckGo HTML 接口 (`https://html.duckduckgo.com/html/?q=...`), 解析结果。
无需 API key, 但有 IP 级别限流 (5 req/s 触发 captcha)。
生产环境建议换 Serper / Bing / Brave Search API。

## 风险

低: 只读操作, 但 DuckDuckGo 仍会上报 client IP 给上游。

## 错误码

| error | 说明 |
|-------|------|
| `network_error` | fetch / timeout 失败 |
| `rate_limited` | DuckDuckGo 触发限流 (captcha 页面) |
| `parse_error` | HTML 解析失败 (DuckDuckGo 改版) |
| `invalid_args` | query 缺失 |

## Examples

**例 1: 候选人公司背景**
```js
{ action: "search", params: { query: "字节跳动 AI Lab 团队介绍" } }
```

**例 2: 行业薪资**
```js
{ action: "search", params: { query: "2026 P7 架构师 字节 薪资", limit: 20 } }
```
