# 架构说明

## 总体

- **形态**：Next.js 15 App Router 全栈应用（页面 + API 路由同仓库），生产可 `pnpm build && pnpm start` 部署；也可以打包为 macOS 本地版（standalone + 内置 Node 运行时）。
- **数据库**：Prisma ORM，默认 SQLite（单文件 `prisma/dev.db`），可切换 PostgreSQL。
- **鉴权**：HMAC 签名 session cookie（`ai-hunter-session`）+ 服务端用户解析；多角色（advisor / leader / boss / finance / admin）通过 `UserRole` 关联，一个账号可多角色切换。
- **模型**：任意 OpenAI 兼容端点；支持多 Key 自动 failover（429/401/403 自动切换）；Key 在数据库中使用 `LLM_KEY_ENCRYPTION_KEY` 加密存储。

## 目录

```
src/app/         页面与 API 路由（advisor / leader / boss / admin / settings / jobs 等）
src/components/  UI 组件与设计系统
src/lib/         领域逻辑（解析 / 查重 / 评分 / 脱敏 / 鉴权 / LLM / 飞书 / MCP）
prisma/          schema.prisma 与种子脚本
extension/       Chrome/Edge MV3 浏览器扩展
desktop/mac/     macOS 启动器 / 停止脚本 / 应用图标
scripts/         构建、打包、部署、校验脚本
tests/           Node 原生测试（`node --test`）
docs/            使用与接入文档
```

## 核心流程

```
Client → Project → ProjectCandidate → Communication / Interview / Offer → Invoice / Contract
                       ↑
              Candidate（人才库 / 公共人才库）
```

- `ProjectCandidate` 同时维护 `stage`（流程阶段）与 `outcome`（结局）两层状态，`StageEvent` 记录每次流转
- 沟通记录 `Communication` 可关联 `projectId` / `stage`
- 候选人入职（stage=hired）会写入 `onboardDate` / `probationEndDate` 并回写 Candidate 的当前公司 / 职位 / 薪资
- 发票与 Offer 多对多，支持 `InvoiceAllocation` 业绩分步发放

## AI 能力

- 简历解析：PDF / Word / TXT → 30 字段结构化；批量导入最多 20 份；三维查重；三档脱敏
- JD 解析 → 项目元数据 + 人才画像 + 搜索关键词 + 职位分析草稿
- 5 维画像评分、推荐理由、Offer 决策、面试评估、入职跟进计划
- 小有 AI 助手：对话式查数据 / 工具调用 / 日报周报（可选飞书推送）

## MCP

- 单端点 `/api/mcp`（Streamable HTTP，SSE）
- 20 个工具（12 只读 + 8 写入），工具直接调用领域逻辑 / Prisma
- 写入工具按调用方 session 用户落库，做 workspace 隔离校验；端点要求 admin 角色
- 详见 [mcp-client-setup.md](./mcp-client-setup.md)

## macOS 本地版

- 打包脚本：`scripts/package-local-mac.mjs`
  - `NEXT_OUTPUT_STANDALONE=1` 构建 → 组装 `AI Hunter.app`（内置 Node + app + 空库模板 + 启动脚本）→ 生成 DMG / ZIP
  - 模板库由 `prisma db push` 生成（0 用户 / 0 业务数据），首次启动弹系统向导创建本地管理员
  - 打包时做路径脱敏与隐私门禁（禁止构建机路径、飞书 ID、示例姓名/手机号进入安装包）
- 运行时：`desktop/mac/launcher.sh` 负责首次初始化、配置生成、启动前备份、端口选择、健康检查与打开浏览器；`stop.sh` 停止服务
- 数据目录：`~/.ai-hunter/`（数据库 / 上传 / 备份 / 日志 / config.env）

## 安全

- 登录守卫中间件 + 每路由 session 校验
- 公开投递页 `/jobs/[token]` 仅返回脱敏 JD 与公司展示信息
- 日志不打印凭据；生产端关闭 `x-user-id` 伪鉴权
- 候选人个人信息处理规则见 [SECURITY.md](../SECURITY.md)
