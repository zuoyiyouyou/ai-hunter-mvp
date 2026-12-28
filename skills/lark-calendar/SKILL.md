---
name: lark-calendar
description: |
  飞书日历增删改查 (list/create/update/delete/get event), 走 lark-cli 子进程 (飞书 App 视角)。
  使用场景: (1) HR 问"今天/这周有什么会" (2) 帮顾问快速排面试 (3) 拉空闲时段 (4) 改会议时间。
  返回: 飞书日历事件对象 (含 event_id / summary / start / end / attendees / location)。
  前置: 飞书 App 必须有 calendar scope (4 个) — 缺时返 calendar_scope_missing 友好错误。
  不要用于: 跨 calendar 批量同步 (用 multi-calendar-sync.ts), CalDAV 双向 (需 CalDAV 密码)。
license: MIT
metadata:
  author: ai-hunter
  version: 0.1.0
  category: calendar
allowed-tools: lark-cli
---

# lark-calendar · 飞书日历 skill

## 快速开始

```bash
# 查今天事件
node skills/lark-calendar/index.mjs '{"action":"list","params":{"date":"2026-08-01"}}'

# 创建会议
node skills/lark-calendar/index.mjs '{"action":"create","params":{"summary":"面试 张三","start":"2026-08-01T14:00:00+08:00","end":"2026-08-01T15:00:00+08:00"}}'
```

## 支持的 action

### `list` — 列出事件
| 参数 | 必填 | 默认 | 说明 |
|------|------|------|------|
| start | ✅ | - | ISO 8601 (例: `2026-08-01T00:00:00+08:00`) |
| end | ✅ | - | ISO 8601 |
| query | ❌ | - | 关键词搜索 (例: "面试") |
| pageSize | ❌ | 20 | ≤ 100 |

### `create` — 创建事件
| 参数 | 必填 | 默认 | 说明 |
|------|------|------|------|
| summary | ✅ | - | 事件标题 |
| start | ✅ | - | ISO 8601 |
| end | ✅ | - | ISO 8601 |
| description | ❌ | - | 描述 (支持 Markdown) |
| attendees | ❌ | [] | open_id 列表 |
| location | ❌ | - | 地点 |
| reminders | ❌ | [1440, 120] | 提醒分钟数 (24h + 2h) |

### `update` — 更新事件
| 参数 | 必填 | 说明 |
|------|------|------|
| eventId | ✅ | 事件 ID |
| summary / start / end / description / location | ❌ | 改哪个传哪个 |

### `delete` — 删除事件
| 参数 | 必填 | 说明 |
|------|------|------|
| eventId | ✅ | 事件 ID |

### `get` — 取单个事件详情
| 参数 | 必填 | 说明 |
|------|------|------|
| eventId | ✅ | 事件 ID |

## 错误码

| error | 说明 |
|-------|------|
| `calendar_scope_missing` | 飞书 App 缺 calendar scope, 需去飞书开放平台加 |
| `lark_cli_error` | lark-cli 子进程返非 0 |
| `network_error` | fetch / timeout 失败 |
| `invalid_args` | 必填缺失 |

## 风险

中等: 写操作 (create/update/delete) 容易被滥用。已设 rate limit 30/min/user。

## 复用

- `lark-cli` (system PATH): `lark-cli calendar events ...`
- 跟 `src/lib/feishu-calendar.ts: listCalendarEvents` 一致设计思路
- 走飞书 App, 不是 larksuite cli_0000000000000002

## Examples

**例 1: 查今天事件**
```js
{
  action: "list",
  params: {
    start: "2026-08-01T00:00:00+08:00",
    end: "2026-08-01T23:59:59+08:00",
  },
}
```

**例 2: 创建面试**
```js
{
  action: "create",
  params: {
    summary: "面试 - 王晓明 - 字节 P7 架构师",
    start: "2026-08-01T14:00:00+08:00",
    end: "2026-08-01T15:00:00+08:00",
    attendees: ["ou_xxx_candidate", "ou_xxx_advisor"],
    location: "飞书会议室 A",
    description: "技术面, 重点考察: 高并发 / 系统设计",
  },
}
```
