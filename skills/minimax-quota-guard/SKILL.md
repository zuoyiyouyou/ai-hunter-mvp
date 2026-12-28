---
name: minimax-quota-guard
description: |
  查 MiniMax (minimax) LLM key 配额, 80%/95% 告警。
  使用场景: (1) admin 巡检 quota 使用 (2) 配新 key 前的容量评估 (3) 月底对账。
  返回: 配额快照 (keyHint / usedTokens / quota / percent / alertLevel)。
  复用 src/lib/llm-key-manager.ts: getUsageSnapshot + listLLMKeys。
  不要用于: 改配额 (走 admin UI / 改 DB), 实时告警 (trackUsage 已内置)。
license: MIT
metadata:
  author: ai-hunter
  version: 0.1.0
  category: monitoring
allowed-tools: ""
---

# minimax-quota-guard · LLM 配额监控 skill

## 快速开始

```bash
# 查全部 key 快照
node skills/minimax-quota-guard/index.mjs '{"action":"snapshot"}'

# 查 80% 以上的 key
node skills/minimax-quota-guard/index.mjs '{"action":"alert","params":{"threshold":80}}'
```

## 支持的 action

### `snapshot` — 全部 LLM key 配额快照
无参数, 返所有 active key 的 quota 状态。

### `alert` — 查超阈值的 key
| 参数 | 必填 | 默认 | 说明 |
|------|------|------|------|
| threshold | ❌ | 80 | 阈值 (0-100), 返 percent >= threshold 的 key |

### `aggregate` — 用量聚合 (按 provider/model/caller)
| 参数 | 必填 | 默认 | 说明 |
|------|------|------|------|
| startDate | ❌ | - | ISO 8601 (例: 2026-08-01) |
| endDate | ❌ | - | ISO 8601 |
| caller | ❌ | - | 调用方 (例: llmAgentStream) |
| modelName | ❌ | - | 模型名 (例: MiniMax-M3) |

### `trigger_alert` — 手动触发 80%/95% 告警 (走 feishu-notify)
| 参数 | 必填 | 说明 |
|------|------|------|
| keyId | ✅ | LLMKey ID |
| level | ❌ | warning (80%) / critical (95%) |

## 输出格式

### snapshot
```json
{
  "ok": true,
  "data": {
    "action": "snapshot",
    "total": 3,
    "keys": [
      {
        "keyId": "k-1",
        "keyHint": "sk-cp-...iiJA",
        "role": "primary",
        "modelName": "MiniMax-M3",
        "providerName": "minimax",
        "usedTokens": 19_200_000,
        "quota": 24_000_000,
        "percent": 80.0,
        "alertLevel": "warning",
        "isActive": true,
        "isDead": false
      }
    ]
  }
}
```

### alert
```json
{
  "ok": true,
  "data": {
    "action": "alert",
    "threshold": 80,
    "total": 1,
    "keys": [ /* 同上, 只返 percent >= 80 的 */ ]
  }
}
```

## 风险

低: 只读 + 推送消息。已限定仅 admin 可用 (SKILL_REGISTRY)。

## 错误码

| error | 说明 |
|-------|------|
| `db_error` | Prisma 查询失败 |
| `not_found` | keyId 不存在 |
| `feishu_api_error` | trigger_alert 飞书发送失败 |
| `invalid_args` | 必填缺失 |

## 复用

- `src/lib/llm-key-manager.ts: getUsageSnapshot, listLLMKeys, getUsageAggregate`
- `src/lib/feishu-notify.ts: sendNotifyCard` (trigger_alert)
- 告警阈值: `LLM_ALERT_THRESHOLD_80` (默认 80) / `LLM_ALERT_THRESHOLD_95` (默认 95)

## Examples

**例 1: 巡检**
```js
{ action: "snapshot" }
```

**例 2: 查 95% 以上的 key**
```js
{ action: "alert", params: { threshold: 95 } }
```
