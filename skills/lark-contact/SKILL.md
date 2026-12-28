---
name: lark-contact
description: |
  飞书通讯录按姓名 / open_id / 邮箱 / 手机号 查用户。
  使用场景: (1) HR 说"帮我加张三微信" → 先查 open_id (2) 邮件批量发送前解析收件人 (3) 团队通讯录导出。
  返回: 用户对象 (含 user_id / open_id / name / email / mobile / department / status)。
  不要用于: 候选人查重 (用 dedup-merge), 客户/外部联系人 (用 lark-im)。
license: MIT
metadata:
  author: ai-hunter
  version: 0.1.0
  category: contact
allowed-tools: lark-cli
---

# lark-contact · 飞书通讯录 skill

## 快速开始

```bash
# 按名字查
node skills/lark-contact/index.mjs '{"action":"search","params":{"query":"张伟"}}'

# 取当前用户
node skills/lark-contact/index.mjs '{"action":"me"}'
```

## 支持的 action

### `search` — 搜用户
| 参数 | 必填 | 默认 | 说明 |
|------|------|------|------|
| query | ✅ | - | 关键词 (姓名 / 邮箱 / 手机号 / open_id) |
| pageSize | ❌ | 20 | ≤ 50 |

### `me` — 取当前用户
返回当前 OAuth 用户的 profile。

### `get` — 按 user_id 取用户
| 参数 | 必填 | 说明 |
|------|------|------|
| userId | ✅ | open_id 或 user_id |

## 输出格式

```json
{
  "ok": true,
  "data": {
    "total": 1,
    "users": [
      {
        "userId": "ou_xxx",
        "name": "张伟",
        "email": "sun@example.com",
        "mobile": "+8613800138000",
        "department": ["AI Hunter / 猎头"],
        "title": "CEO",
        "status": "active"
      }
    ]
  }
}
```

## 风险

低: 只读操作, 无副作用。rate limit 60/min/user。

## Examples

**例 1: 按名字查**
```js
{ action: "search", params: { query: "张伟" } }
```

**例 2: 取自己**
```js
{ action: "me" }
```
