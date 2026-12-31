# AI Hunter · MCP 接入指南

> 把 AI Hunter 的能力包装成 20 个标准 MCP tools，让 Claude Desktop / Cursor / MiniMax Code / Cline 等 AI 客户端可以直接读写猎头系统。

## 1. 连接信息

| 项 | 值 |
| --- | --- |
| 端点 | 线上：`https://<你的域名>/api/mcp`；本地版：`http://127.0.0.1:3000/api/mcp`（端口被占用时见 `~/.ai-hunter/port`） |
| 协议 | MCP Streamable HTTP（GET / POST / DELETE，SSE 流式，单端点） |
| 鉴权 | `Cookie: ai-hunter-session=<session>; ai-hunter-user-id=<userId>`（**admin 或 leader 角色**） |
| 权限 | admin / boss 可用全部 20 个工具；leader 只能用 14 个业务工具（财务、模型配置、飞书日历不给）；其他角色 403 |
| 服务端超时 | 单次 tool 调用最长 300 秒 |
| 客户端超时 | 建议 ≥ 150 秒（LLM 类工具通常 20~120 秒） |

`x-user-id` 请求头只在 `NODE_ENV=development` 下有效；生产环境/本地安装版（`NODE_ENV=production`）只认 HMAC session cookie。

### 获取 session cookie

```bash
curl -i -X POST 'https://<你的域名>/api/auth/login' \
  -H 'Content-Type: application/json' \
  -d '{"phone":"<手机号>","password":"<密码>","remember":false}'
# 响应 set-cookie 里取 ai-hunter-session 与 ai-hunter-user-id
```

本地版同理，把地址换成 `http://127.0.0.1:3000`；或在浏览器 DevTools → Application → Cookies 里复制。

> 安全建议：给外部 Agent 单独建一个 admin 账号，用完随时撤销；不要把 URL 和 Cookie 发到公开的 MCP 注册市场。

## 2. 客户端配置

Cursor（`~/.cursor/mcp.json`）、Claude Desktop（`claude_desktop_config.json`）、MiniMax Code 等通用配置：

```json
{
  "mcpServers": {
    "ai-hunter": {
      "url": "https://<你的域名>/api/mcp",
      "headers": {
        "Cookie": "ai-hunter-session=<session>; ai-hunter-user-id=<userId>"
      }
    }
  }
}
```

本地版只需把 `url` 换成 `http://127.0.0.1:3000/api/mcp`（仅本机可访问）。

## 3. 工具清单（按角色可见）

> 2026-12-31 起按角色裁剪：**admin → 全部 20 个**；**leader → 14 个业务工具**（下表「leader 可用」列为「是」的项）；advisor / finance / boss 接入会被 403 拒。
> 客户端 `tools/list` 只会返回你有权限的工具，看不到的调也调不到（返回 `Tool xxx not found`）。

### 只读（12 个）

| Tool | 用途 | 是否走 LLM | leader 可用 |
| --- | --- | --- | --- |
| `parse_jd` | JD → 项目元数据 + 人才画像 + 搜索关键词 + 职位分析草稿 `jobBrief` | 是 | 是 |
| `parse_resume` | 简历文本 → 30 字段结构化数据 | 是 | 是 |
| `check_duplicate` | 候选人查重（姓名+手机 / 姓名+公司 / 履历段模糊） | 部分 | 是 |
| `recommend` | 按维度生成推荐理由（含 evidence + confidence） | 是 | 是 |
| `score_profile` | 5 维评分（技能/经验/技术深度/学历/潜力）+ 硬性条件校验 | 是 | 是 |
| `offer_advisor` | Offer 决策：薪酬 gap、Offer 锚点、入职概率、议价策略 | 是 | 是 |
| `schedule_interview` | 自然语言解析面试时间，可落库 | 是 | 是 |
| `plan_post_hire` | 入职后 3 个月跟进计划 + 风险升级 | 是 | 是 |
| `search_calendar` | 查询飞书日历事件 | 否 | 否（仅 admin） |
| `get_llm_config` | 查看 LLM 配置与用量（不返回明文 Key） | 否 | 否（仅 admin） |
| `list_invoices` | 按客户 / 状态筛发票（含业绩分配） | 否 | 否（仅 admin） |
| `list_contracts` | 按客户 / 状态筛合同 | 否 | 否（仅 admin） |

### 写入（8 个）

写入工具一律以**调用者身份**落库：workspace / owner / createdById 取当前 session 用户，`workspaceId` 可选且只能填自己的 workspace。

| Tool | 用途 | leader 可用 |
| --- | --- | --- |
| `create_client` | 建客户（名称必填；行业 / 规模 / 标签等可选） | 是 |
| `create_project` | 建项目（title 必填；可带 clientId、jdText、salary、dateNeeded、jobBrief） | 是 |
| `ingest_candidate` | 录候选人（先查重，命中返回 `duplicate: true` 不写库） | 是 |
| `add_candidate_to_project` | 候选人加入项目（校验项目审核状态与 Offer 锁定） | 是 |
| `evaluate_interview` | 面试纪要评估：硬性条件 pass/fail、红线、能力评分、下一轮必问 | 是 |
| `update_candidate_stage` | 推进项目阶段；入职时写 onboardDate / probationEndDate 并回写候选人最新信息 | 是 |
| `invoice_action` | 发票流转：`approve` / `issue` / `mark-paid` / `cancel`（带状态机校验） | 否（仅 admin） |
| `allocate_invoice` | 发票业绩分配：新增分配 / 登记发放 / 清空发放日期 | 否（仅 admin） |

完整参数与字段以客户端 `tools/list` 返回的 `inputSchema` 为准。

## 4. 调用示例

在支持 MCP 的客户端里直接用自然语言串多步任务，例如：

> 「解析这份 JD 建个项目，把张三加进去，做 5 维评分，给我推荐理由，再推到已推荐阶段。」

Agent 会自动串联：`parse_jd` → `create_project` → `ingest_candidate` → `add_candidate_to_project` → `score_profile` → `recommend` → `update_candidate_stage`。

## 5. 常见问题

- **返回 401**：没有带 Cookie，或 session 已过期；重新登录获取。
- **返回 403**：当前账号既不是 admin 也不是 leader（advisor / finance / boss 都不能接入 MCP）。
- **返回 `Tool xxx not found`**：该工具不在你的角色白名单里。leader 只有 14 个业务工具，财务类与模型配置类归 admin。
- **LLM 工具超时 / 失败**：确认「管理后台 → LLM 设置」已配置模型 API Key，并把客户端超时设到 150 秒以上。
- **本地版连不上**：确认 `AI Hunter.app` 正在运行，端口以 `~/.ai-hunter/port` 为准；本地服务只监听 127.0.0.1，其他设备无法访问。
- **工具数量和参数变了**：以 `tools/list` 返回为准；本文档随版本更新。
