---
name: notify-feishu
description: |
  发送飞书 P1 卡片通知到指定用户/群, 走飞书 App (cli_0000000000000001) 的 OpenAPI。
  使用场景: (1) 系统异常告警 (例: LLM quota 95% 告警) (2) 业务关键节点通知 (例: 候选人 offer 接受) (3) 团队日报/进度推送 (4) deploy 完成后通知维护者。
  返回: { ok, messageId, error? }。
  注意: 不传 receiveId 默认发给维护者 (ou_00000000000000000000000000000001)。
  不要用于: 群发营销 (用邮件), 候选人沟通 (用 lark-mail), 实时高频推送 (rate limit 20/min)。
license: MIT
metadata:
  author: ai-hunter
  version: 0.1.0
  category: notification
allowed-tools: ""
---

# notify-feishu · 飞书通知 skill

## 快速开始

```bash
echo '{"action":"text","params":{"text":"hello"}}' | node skills/notify-feishu/index.mjs
```

通过 skill-tool 包装后, 在 LLM 侧只需要传:
```
skill:notify-feishu  { action: "text", params: { text: "..." } }
```

## 支持的 action

### `text` — 发送纯文本
| 参数 | 必填 | 默认 | 说明 |
|------|------|------|------|
| text | ✅ | - | 文本内容 (≤4000 字符) |
| receiveId | ❌ | 维护者 open_id | 接收人 open_id / chat_id / email |
| receiveIdType | ❌ | open_id | open_id / chat_id / email |

### `card` — 发送互动卡片
| 参数 | 必填 | 默认 | 说明 |
|------|------|------|------|
| card | ✅ | - | 飞书卡片 JSON 对象 (header + elements) |
| receiveId | ❌ | 维护者 open_id | 接收人 |
| receiveIdType | ❌ | open_id | 同上 |

### `progress` — 发送项目进度卡片 (v0.8.20+ 内置模板)
| 参数 | 必填 | 默认 | 说明 |
|------|------|------|------|
| title | ✅ | - | 卡片标题 (例: "M2-1 Skills 接入") |
| status | ✅ | - | done / doing / block / next |
| summary | ✅ | - | 1 句话描述 |
| bullets | ❌ | [] | bullet 列表 (≤ 10 项) |
| receiveId | ❌ | 维护者 open_id | 接收人 |

## 输出格式

```json
{
  "ok": true,
  "data": {
    "messageId": "om_abc123",
    "action": "text",
    "receiveId": "ou_00000000000000000000000000000001"
  }
}
```

失败时:
```json
{ "ok": false, "error": "no_app_secret", "message": "FEISHU_AI_HUNTER_APP_SECRET 未配置" }
```

## 凭证

读环境变量:
- `FEISHU_AI_HUNTER_APP_ID` (默认 `cli_0000000000000001`)
- `FEISHU_AI_HUNTER_APP_SECRET` (必填, 没配返错误)
- `FEISHU_AI_HUNTER_USER_OPEN_ID` (默认 `ou_00000000000000000000000000000001`)

## 错误码

| error | 说明 |
|-------|------|
| `no_app_secret` | FEISHU_AI_HUNTER_APP_SECRET 未配置 |
| `feishu_api_error` | 飞书 API 返非 0 (含具体 code + msg) |
| `network_error` | 网络/超时/fetch 失败 |
| `invalid_args` | 必填参数缺失 |

## 风险

中等 (medium): 写操作, 容易被滥用刷飞书。已设 rate limit 20/min/user。

## 复用

- `src/lib/feishu-notify.ts: sendNotify / sendNotifyText / sendNotifyCard`
- 走 `https://open.feishu.cn/open-apis/im/v1/messages`
- 内部 token 缓存 (2h TTL)

## Examples

**例 1: 推 P1 告警**
```js
{
  action: "card",
  params: {
    card: {
      config: { wide_screen_mode: true },
      header: { template: "red", title: { tag: "plain_text", content: "⚠️ LLM 用量超 95%" } },
      elements: [
        { tag: "div", text: { tag: "lark_md", content: "**key** · sk-cp-...iiJA\n**用量** · 24.1M / 24M tokens" } },
      ],
    },
  },
}
```

**例 2: 推项目进度**
```js
{ action: "progress", params: { title: "M2-1 Skills 接入", status: "doing", summary: "8 个 skill 全部完成, 等 e2e" } }
```
