---
name: lark-task
description: |
  飞书任务/清单管理 (create/list/complete/search/assign), 走 lark-cli task 子命令。
  使用场景: (1) HR 给自己加待办 (例: "今天下午 2 点联系王晓明") (2) 团队任务分派 (3) 已完成任务打卡 (4) 任务查询。
  返回: 任务对象 (含 task_id / summary / status / due / assignees)。
  不要用于: 团队日程 (用 lark-calendar), IM 实时通知 (用 notify-feishu)。
license: MIT
metadata:
  author: ai-hunter
  version: 0.1.0
  category: task
allowed-tools: lark-cli
---

# lark-task · 飞书任务 skill

## 快速开始

```bash
# 我的任务
node skills/lark-task/index.mjs '{"action":"list","params":{"scope":"my"}}'

# 创建任务
node skills/lark-task/index.mjs '{"action":"create","params":{"summary":"联系王晓明","due":"2026-08-02T14:00:00+08:00"}}'
```

## 支持的 action

### `list` — 列任务
| 参数 | 必填 | 默认 | 说明 |
|------|------|------|------|
| scope | ❌ | my | my (我的任务) / related (相关任务) |
| status | ❌ | - | pending / completed (空 = 全部) |
| limit | ❌ | 20 | ≤ 50 |

### `create` — 创建任务
| 参数 | 必填 | 说明 |
|------|------|------|
| summary | ✅ | 任务标题 (≤ 1000 字) |
| description | ❌ | 详细描述 |
| due | ❌ | ISO 8601 截止时间 |
| assignees | ❌ | open_id 列表 |

### `complete` — 完成任务
| 参数 | 必填 | 说明 |
|------|------|------|
| taskId | ✅ | 任务 ID |

### `reopen` — 重开任务
| 参数 | 必填 | 说明 |
|------|------|------|
| taskId | ✅ | 任务 ID |

### `search` — 搜任务
| 参数 | 必填 | 说明 |
|------|------|------|
| query | ✅ | 关键词 |
| limit | ❌ | 默认 20, ≤ 50 |

### `assign` — 分派任务
| 参数 | 必填 | 说明 |
|------|------|------|
| taskId | ✅ | 任务 ID |
| assignees | ✅ | open_id 列表 (覆盖) |

## 输出格式

```json
{ "ok": true, "data": { "action": "list", "total": 5, "tasks": [...] } }
```

## 风险

中: 写操作 (create/complete/reopen/assign) 改他人任务时需谨慎。已设 rate limit 20/min/user。

## 错误码

| error | 说明 |
|-------|------|
| `lark_cli_error` | lark-cli 返非 0 |
| `lark_cli_missing` | 找不到 lark-cli |
| `network_error` | fetch / timeout |
| `invalid_args` | 必填缺失 |

## Examples

**例 1: 今天的待办**
```js
{ action: "list", params: { scope: "my", status: "pending" } }
```

**例 2: 给顾问分派任务**
```js
{
  action: "create",
  params: {
    summary: "联系王晓明 - 字节 P7 面试确认",
    description: "候选人对薪酬 60-80W 感兴趣, 确认下周一面试时间",
    due: "2026-08-02T18:00:00+08:00",
    assignees: ["ou_xxx_advisor"],
  },
}
```
