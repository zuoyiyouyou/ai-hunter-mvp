---
name: github-cli
description: |
  GitHub CLI 包装, 走 gh 命令 (系统 PATH, 需先 `gh auth login`)。
  使用场景: (1) 查 PR 状态 (2) 列 issue (3) clone repo (4) 写 issue comment (5) 创建 PR。
  返回: gh 命令的 JSON 输出 (按 gh 命令的 --json 能力)。
  风险: 高 (写操作可改仓库), 默认只读, write=true 才执行写操作。
  不要用于: 改 secret (用 ai-hunter-tat-deployer), 跑 build (CI 自动化)。
license: MIT
metadata:
  author: ai-hunter
  version: 0.1.0
  category: devops
allowed-tools: gh
---

# github-cli · GitHub CLI skill

## 快速开始

```bash
# 查 issue
node skills/github-cli/index.mjs '{"action":"issue:list","params":{"repo":"anthropics/skills","state":"open"}}'

# 创建 PR (写操作, 需 write=true)
node skills/github-cli/index.mjs '{"action":"pr:create","params":{"repo":"ai-hunter/ai-hunter","title":"M2-1 skills","body":"...","head":"m2-full-version","base":"main","write":true}}'
```

## 支持的 action

### `issue:list` — 列 issue
| 参数 | 必填 | 默认 | 说明 |
|------|------|------|------|
| repo | ✅ | - | owner/repo |
| state | ❌ | open | open / closed / all |
| limit | ❌ | 30 | ≤ 100 |
| labels | ❌ | - | 标签过滤 (逗号分隔) |

### `issue:get` — 取单个 issue
| 参数 | 必填 | 说明 |
|------|------|------|
| repo | ✅ | owner/repo |
| issueNumber | ✅ | issue 编号 |

### `issue:comment` — 写 issue comment
| 参数 | 必填 | 说明 |
|------|------|------|
| repo | ✅ | owner/repo |
| issueNumber | ✅ | issue 编号 |
| body | ✅ | 评论内容 |
| write | ✅ | true 才真写 (防误操作) |

### `pr:list` — 列 PR
| 参数 | 必填 | 默认 | 说明 |
|------|------|------|------|
| repo | ✅ | - | owner/repo |
| state | ❌ | open | open / closed / merged / all |
| limit | ❌ | 30 | ≤ 100 |

### `pr:get` — 取 PR 详情
| 参数 | 必填 | 说明 |
|------|------|------|
| repo | ✅ | owner/repo |
| prNumber | ✅ | PR 编号 |

### `pr:create` — 创建 PR
| 参数 | 必填 | 说明 |
|------|------|------|
| repo | ✅ | owner/repo |
| title | ✅ | PR 标题 |
| body | ✅ | PR 描述 |
| head | ✅ | source 分支 |
| base | ✅ | target 分支 |
| write | ✅ | true 才真创建 |

### `repo:clone` — clone repo
| 参数 | 必填 | 默认 | 说明 |
|------|------|------|------|
| repo | ✅ | - | owner/repo |
| dest | ❌ | cwd | 目标路径 |
| write | ❌ | false | clone 不算写, 但仍需显式 |

### `repo:view` — 查 repo 信息
| 参数 | 必填 | 说明 |
|------|------|------|
| repo | ✅ | owner/repo |

## 输出格式

```json
{ "ok": true, "data": { "action": "issue:list", "total": 5, "items": [...] } }
```

## 风险

高: 写操作 (issue:comment / pr:create) 可改仓库, 默认拒绝, write=true 才执行。
仅 admin/leader 可用 (SKILL_REGISTRY 限定)。

## 错误码

| error | 说明 |
|-------|------|
| `gh_missing` | 找不到 gh CLI |
| `gh_auth_required` | 未 `gh auth login` |
| `write_protected` | 写操作但 write=false |
| `gh_error` | gh 返非 0 (含 stderr) |
| `network_error` | fetch / timeout |
| `invalid_args` | 必填缺失 |

## Examples

**例 1: 查 ai-hunter PR 状态**
```js
{ action: "pr:list", params: { repo: "anthropics/skills", state: "open" } }
```

**例 2: 创建 PR**
```js
{
  action: "pr:create",
  params: {
    repo: "anthropics/skills",
    title: "feat: add notify-feishu skill",
    body: "Implements Anthropic Agent Skills standard with feishu notify",
    head: "feature/notify-feishu",
    base: "main",
    write: true,
  },
}
```
