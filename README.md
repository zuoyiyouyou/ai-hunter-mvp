<p align="center">
  <a href="./README.en.md">English</a> · <b>简体中文</b>
</p>

<h1 align="center">左宜右有 · AI Hunter</h1>

<p align="center">
  面向猎头团队的 AI 原生人才管理系统 —— 客户 / 项目 / 候选人库 / 推荐报告 / 面试 / Offer / 入职跟进，全部在一个系统里。
</p>

<p align="center">
  <a href="https://github.com/zuoyiyouyou/ai-hunter-mvp/blob/main/LICENSE"><img alt="License AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-4B67B4?style=flat-square"></a>
  <a href="./NOTICE.md"><img alt="Dual License" src="https://img.shields.io/badge/license-AGPL--3.0%20%7C%20Commercial-4B67B4?style=flat-square"></a>
  <img alt="Version" src="https://img.shields.io/badge/version-0.8.98.0-4B67B4?style=flat-square">
  <img alt="MCP tools" src="https://img.shields.io/badge/MCP-20%20tools-4B67B4?style=flat-square">
  <img alt="macOS local" src="https://img.shields.io/badge/macOS-11%2B%20arm64-4B67B4?style=flat-square">
  <a href="https://nextjs.org"><img alt="Next.js 15" src="https://img.shields.io/badge/Next.js-15-000?style=flat-square&logo=nextdotjs"></a>
</p>

<p align="center">
  <b>如果这个项目对你有用，欢迎点个 Star 支持一下</b> · <a href="https://github.com/zuoyiyouyou/ai-hunter-mvp/issues/new?template=bug.yml">问题反馈</a>
</p>

<p align="center">
  <img src="./docs/assets/demo.gif" alt="演示：候选人列表悬浮预览 + 新建推荐报告" width="90%">
</p>

<p align="center">
  <img src="./docs/assets/screenshot-home.png" alt="AI Hunter 首页" width="90%">
</p>

> ⚠️ **本项目会处理候选人个人信息（姓名、手机号、邮箱、履历）。使用方需自行履行个人信息保护义务**，禁止把真实简历导入公开演示环境。详见 [SECURITY.md](./SECURITY.md)。

---

## 这是什么

把猎头日常动作串成一条线：

```
客户公司  →  项目（职位）  →  候选人库  →  推荐给客户  →  面试  →  Offer  →  入职跟进
                     ↑                                          ↓
                 AI 寻源 / 简历解析 / 查重                    AI 决策辅助
```

**五个角色**：顾问（日常）/ Leader（团队与业绩）/ Boss（经营与客户拓展）/ 财务（发票与结算）/ 管理员（用户、模型、密钥）。

---

## 功能亮点

| 领域 | 能力 |
| --- | --- |
| 简历处理 | PDF / Word 拖入 → 解析成 30 个结构化字段；支持一次批量导入最多 20 份；三维查重（姓名+手机 / 姓名+公司 / 履历段）；简历脱敏三档（light / standard / aggressive） |
| 招聘管理 | 客户公司、项目（职位）向导、人才画像、项目-候选人匹配度、阶段 + 结局双层状态 |
| AI 工具 | JD 解析、AI 推荐报告（7 段结构 + 画像匹配度 + 面试阶段 + Offer 概率）、简历解析、查重、5 维评分、Offer 决策辅助、面试安排、入职跟进计划、飞书日历查询 |
| 流程闭环 | 沟通记录挂项目/节点、面试记录与面试官、Offer 管理、入职回写候选人信息、保证期跟进 |
| 财务 / 合同 | 发票流转（申请 → 审批 → 开票 → 收款）、Invoice-Offer 关联、业绩分步发放、合同到期提示、客户 / 项目 / 候选人结算 |
| 多角色视图 | 顾问工作台、Leader 团队 Pipeline / 团队周报、Boss 经营总览 / 客户全景、财务发票审批、管理员模型与安全审计；一个账号可切换多角色 |
| AI 助手与扩展 | 小有 AI 助手（对话查数据、日报 / 周报）、浏览器扩展（在猎聘 / 脉脉等简历页一键解析查重入库）、飞书通知 / 日历 / 通讯录（可选） |
| MCP 接口 | 20 个 MCP 工具（12 只读 + 8 写入），任何支持 Streamable HTTP 的 AI 客户端可接入，让 AI 直接操作本系统 |
| 本地版 | macOS DMG，本地双击运行；不需要安装 Node / Docker / 数据库，数据保存在本机 `~/.ai-hunter` |

### 界面预览

<p align="center">
  <img src="./docs/assets/screenshot-login.png" alt="登录页" width="46%">
  <img src="./docs/assets/screenshot-home.png" alt="工作台" width="46%">
</p>

> 截图使用本地演示数据（虚构姓名），不含真实候选人信息。

---

## 下载安装（macOS 本地版）

前往 [GitHub Releases](https://github.com/zuoyiyouyou/ai-hunter-mvp/releases/latest) 下载最新 DMG：

- 系统要求：macOS 11+，Apple Silicon（arm64）—— Intel 芯片需要另出 x64 包
- 磁盘：安装包约 75 MB，安装后约 230 MB，建议预留 1 GB 以上空间
- 无需安装 Node、pnpm、Docker 或数据库，组件全部内置于 `AI Hunter.app`
- **第一次打开**：安装包暂未做苹果公证，若提示「无法验证开发者」，右键 App → 打开，或执行  
  `xattr -dr com.apple.quarantine "/Applications/AI Hunter.app"`
- 数据目录：`~/.ai-hunter/`（`data/ai-hunter.db`、`uploads/`、`backups/`、`logs/`、`config.env`）

更详细说明见 [docs/macos-local-install.md](./docs/macos-local-install.md)。

### 本地版里的 MCP 也能用

本地版同样内置 `/api/mcp`：默认地址 `http://127.0.0.1:3000/api/mcp`（端口被占用时自动换，实际端口见 `~/.ai-hunter/port`）。
本地用户默认为 admin，登录后带 Cookie 即可连接本机 AI 客户端；LLM 工具需要先在「管理后台 → LLM 设置」配置模型 API Key。

---

## 从源码运行

环境要求：Node.js **22+**、pnpm **9+**。

```bash
pnpm install
cp .env.example .env
# 至少填 AUTH_SECRET / LLM_KEY_ENCRYPTION_KEY / LLM API Key
# 生成密钥: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

pnpm prisma db push
node scripts/init-db.mjs   # 初始化数据库并创建管理员账号（随机密码会打印在终端）
pnpm dev          # http://localhost:3000
```

> ⚠️ 配置文件必须叫 `.env`（不是 `.env.local`）：Prisma CLI 只读 `.env`，否则 `prisma db push` 会报  
> `Environment variable not found: DATABASE_URL`。

生产部署：`pnpm build && pnpm start`。

`scripts/init-db.mjs` 会创建管理员账号：手机号取 `INIT_ADMIN_PHONE`（留空则使用示例号码），密码取 `INIT_ADMIN_PASSWORD`（留空则每次随机生成并打印在终端）。**首次登录后请立刻修改密码**。

---

## MCP（让 AI 直接操作猎头系统）

系统把 20 个工具包装成标准 MCP tools（MCP Streamable HTTP，单端点 `/api/mcp`）：

- **只读 12 个**：`parse_jd`、`parse_resume`、`check_duplicate`、`recommend`、`score_profile`、`offer_advisor`、`schedule_interview`、`plan_post_hire`、`search_calendar`、`get_llm_config`、`list_invoices`、`list_contracts`
- **写入 8 个**：`create_client`、`create_project`、`ingest_candidate`、`add_candidate_to_project`、`evaluate_interview`、`update_candidate_stage`、`invoice_action`、`allocate_invoice`

可直接接入 Claude Desktop / Cursor / MiniMax Code 等客户端；生产环境要求 admin 的 HMAC session cookie。
完整接入方式、参数与示例见 [docs/mcp-client-setup.md](./docs/mcp-client-setup.md)。

---

## 浏览器扩展

- 目录：`extension/ai-hunter-connector/`（Chrome / Edge MV3，原生 JS，无构建依赖）
- 在猎聘 / 脉脉等人选简历页读取简历 → 解析 → 查重 → 一键入库

---

## 技术栈

| 层 | 选型 |
| --- | --- |
| 框架 | Next.js 15（App Router）+ React 19 + TypeScript |
| 数据库 | SQLite（默认）/ PostgreSQL，Prisma ORM |
| 样式 | 原生 CSS 设计系统，CSS 变量驱动主题 |
| AI | 任意 OpenAI 兼容端点（默认 MiniMax M3）+ 多 Key 自动 failover |
| 扩展 | Chrome / Edge MV3 扩展 |
| 集成 | 飞书开放平台、MCP（Streamable HTTP） |
| 桌面端 | macOS `.app` + DMG（内置 Node 运行时 + Next standalone） |

---

## 目录结构

```
src/
  app/                    # 页面与 API 路由（App Router）
    advisor/              # 顾问端：候选人 / 客户 / 项目
    boss/  leader/        # 经营与团队视图
    admin/                # 用户 / 模型 / 安全审计
    api/
      resume/             # 简历解析 / 批量导入 / 脱敏
      extension/          # 扩展令牌 / 查重 / 入库
      mcp/                # MCP 端点（20 个工具）
      public-pool/        # 公共人才库
  components/             # 可复用 UI
  lib/                    # 领域逻辑（解析 / 查重 / 评分 / 鉴权 / 子表映射）
  middleware.ts           # 登录守卫
extension/
  ai-hunter-connector/    # 浏览器扩展
prisma/
  schema.prisma           # 数据模型
desktop/mac/              # macOS 启动器 / 停止脚本 / 图标
scripts/                  # 构建 / 打包 / 运维脚本
tests/                    # 测试
docs/                     # 使用与接入文档
```

---

## 文档

- [MCP 接入指南](./docs/mcp-client-setup.md)
- [macOS 本地版安装与说明](./docs/macos-local-install.md)
- [架构说明](./docs/architecture.md)
- [发布说明](https://github.com/zuoyiyouyou/ai-hunter-mvp/releases)
- [贡献指南](./CONTRIBUTING.md) · [安全策略](./SECURITY.md) · [第三方声明](./THIRD_PARTY_NOTICES.md)

---

## 隐私与数据合规

- 本项目处理候选人个人信息（姓名、手机号、邮箱、履历），使用方须自行履行《个人信息保护法》/ GDPR 等合规义务
- 不采集与岗位无关的信息：婚育、籍贯、民族、宗教不采不录；年龄、性别可照实记录（岗位筛选需要）
- 内置简历脱敏（三档）只是辅助手段，不能替代合规流程
- 写操作（对候选人 / 客户触达）必须由人点击确认，不做自动外发
- 演示 / 测试请使用虚构数据

---

## 常见问题

- **页面打不开**：先双击「停止 AI Hunter.app」，再重新双击「AI Hunter.app」
- **忘记密码**：本地版删除 `~/.ai-hunter/data/ai-hunter.db` 会重新进入首次设置（会清空本地数据，请先备份）
- **端口被占用**：本地版从 3000 起自动换端口，实际地址见 `~/.ai-hunter/logs/launcher.log`
- **AI 功能不可用**：在「管理后台 → LLM 设置」配置模型 API Key；不配也能使用客户、项目、候选人等基础功能

---

## 贡献

欢迎提交 Issue 反馈问题与建议；PR 请先开 Issue 沟通后再提交，详见 [CONTRIBUTING.md](./CONTRIBUTING.md)。
安全问题请走 [SECURITY.md](./SECURITY.md) 的私密报告通道。

---

## 许可

本项目采用 **双许可（Dual License）**，完整说明见 [NOTICE.md](./NOTICE.md)：

| 路线 | 适用 | 条件 |
| --- | --- | --- |
| **A · AGPL-3.0**（[LICENSE](./LICENSE)） | 个人使用、内部部署、修改学习 | 免费；对外提供网络服务或分发衍生作品时，须公开对应衍生作品源码 |
| **B · 商业授权** | 想把二开成果闭源 / 白标分发 | 需书面授权并付费，授权范围内免源码公开义务 |

> 个人学习、自用、内部工具 —— 走 A，**完全免费**。商业授权咨询请通过仓库 Issues 联系维护者。

第三方依赖许可见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)；**依赖树不含 GPL / AGPL / LGPL 传染性许可**。  
「左宜右有」名称与标识不在 AGPL 授权范围内，二次分发请更换自己的名称与素材。

---

<p align="center"><sub>AI Hunter 是独立开源项目，与任何模型厂商或招聘平台无官方关联。</sub></p>
