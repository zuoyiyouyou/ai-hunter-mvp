---
name: lark-mail
description: |
  飞书邮箱草稿/发送/读取/回复/转发, 走 lark-cli mail 子命令。
  使用场景: (1) HR 给候选人发 offer 邮件 (2) 转发简历给客户 (3) 批量读收件箱 (4) 草稿模式避免误发。
  返回: 邮件消息对象 (含 message_id / subject / from / to / body)。
  风险: 高 (发送邮件不可撤销), 默认走草稿模式, --send 标志才真发。
  不要用于: 群发营销 (用 notify-feishu), IM 实时聊天 (用 lark-im)。
license: MIT
metadata:
  author: ai-hunter
  version: 0.1.0
  category: email
allowed-tools: lark-cli
---

# lark-mail · 飞书邮箱 skill

## 快速开始

```bash
# 草稿
node skills/lark-mail/index.mjs '{"action":"draft","params":{"to":"hr@example.com","subject":"面试邀请","body":"..."}}'

# 真发
node skills/lark-mail/index.mjs '{"action":"send","params":{"to":"hr@example.com","subject":"面试邀请","body":"..."}}'
```

## 支持的 action

### `send` — 发送邮件 (默认走草稿, send=true 才真发)
| 参数 | 必填 | 默认 | 说明 |
|------|------|------|------|
| to | ✅ | - | 收件人邮箱, 多个用 `,` 分隔 |
| subject | ✅ | - | 主题 |
| body | ✅ | - | 正文 (HTML, 支持 inline 标签) |
| cc | ❌ | - | 抄送 |
| send | ❌ | false | true 才真发, 默认走草稿 |

### `draft` — 创建草稿 (不发送)
参数同 `send`, 等价于 `send` 但 `send=false`。

### `read` — 读取单封邮件
| 参数 | 必填 | 说明 |
|------|------|------|
| messageId | ✅ | 邮件消息 ID |

### `list` — 列收件箱
| 参数 | 必填 | 默认 | 说明 |
|------|------|------|------|
| folder | ❌ | inbox | inbox / sent / drafts / trash |
| pageSize | ❌ | 20 | ≤ 50 |
| query | ❌ | - | 关键词 |

### `reply` — 回复邮件 (默认草稿)
| 参数 | 必填 | 说明 |
|------|------|------|
| messageId | ✅ | 原邮件 ID |
| body | ✅ | 回复内容 |
| send | ❌ | false = 草稿, true = 真发 |

### `forward` — 转发邮件 (默认草稿)
| 参数 | 必填 | 说明 |
|------|------|------|
| messageId | ✅ | 原邮件 ID |
| to | ✅ | 转发目标 |
| comment | ❌ | 转发时的备注 |
| send | ❌ | false = 草稿, true = 真发 |

## 输出格式

```json
{ "ok": true, "data": { "action": "send", "draft": true, "messageId": "msg_xxx" } }
```

## 错误码

| error | 说明 |
|-------|------|
| `lark_cli_error` | lark-cli 返非 0 |
| `network_error` | fetch / timeout |
| `invalid_args` | 必填缺失 |
| `lark_cli_missing` | 找不到 lark-cli |

## 风险

高 (high): 邮件不可撤销。默认草稿, UI 应提示 send=true 风险。

## Examples

**例 1: 草稿 offer 邮件**
```js
{
  action: "draft",
  params: {
    to: "candidate@example.com",
    subject: "【面试邀请】字节 P7 架构师",
    body: "<p>王晓明 您好,<br>我们想邀请您面试字节 P7 架构师岗位, 时间: 2026-08-05 14:00</p>",
  },
}
```

**例 2: 批量读收件箱**
```js
{ action: "list", params: { folder: "inbox", pageSize: 20, query: "简历" } }
```
