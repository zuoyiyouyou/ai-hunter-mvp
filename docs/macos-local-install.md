# macOS 本地版安装与使用

面向没有 IT 经验的个人猎头 / 小团队：下载 DMG，拖进「应用程序」，双击即可使用；不需要安装 Node、pnpm、Docker 或数据库。

## 一、系统要求

- **macOS 11（Big Sur）或更新**
- **Apple Silicon（M 系列芯片）**；Intel 芯片需要另出 x64 包
- 磁盘：安装包约 75 MB，安装后约 230 MB，建议预留 1 GB 以上（简历附件 + 自动备份）
- 端口：本机 3000–3029 中至少一个空闲端口（被占用会自动往后换）
- 浏览器：Safari / Chrome / Edge 均可
- 模型 API Key（可选）：不填也能使用客户、项目、候选人等基础管理功能

## 二、安装

1. 从 [GitHub Releases](https://github.com/1244289921-web/ai-hunter-mvp/releases/latest) 下载 `AI-Hunter-macOS-arm64-v0.8.83.0.dmg`（版本号以 Releases 最新为准）
2. 打开 DMG，把 `AI Hunter.app` 和 `停止 AI Hunter.app` 一起拖进「应用程序」
3. 推出磁盘映像（不要直接在挂载的 DMG 里长期运行）
4. 首次打开：安装包暂未做苹果公证，若提示「无法验证开发者」→ 右键 App → 打开 → 再点打开；或在终端执行：
   `xattr -dr com.apple.quarantine "/Applications/AI Hunter.app"`

> `停止 AI Hunter.app` 被拦时同样右键 → 打开一次。

## 三、首次启动

1. 双击 `AI Hunter.app`，会弹出系统设置向导：填写称呼、11 位大陆手机号、6–64 位密码
2. 完成后自动创建本地管理员账号并打开浏览器登录页（默认 `http://127.0.0.1:3000`）
3. 之后每次使用双击 `AI Hunter.app` 即可；不用时双击 `停止 AI Hunter.app`
4. 进入「管理后台 → LLM 设置」配置模型服务商与 API Key 后，AI 功能（JD 解析、简历解析、推荐报告等）即可使用

## 四、数据在哪里

全部保存在本机 `~/.ai-hunter/`：

| 路径 | 说明 |
| --- | --- |
| `data/ai-hunter.db` | 主数据库（SQLite 单文件） |
| `uploads/` | 上传的简历、附件 |
| `backups/` | 每次启动前自动备份，保留最近 7 份 |
| `logs/` | 运行日志（`launcher.log` / `server.log`） |
| `config.env` | 本地配置（自动生成，权限 600） |
| `port` | 当前服务端口（端口被占用时会变） |

换电脑或备份：把整个 `~/.ai-hunter` 目录拷走即可。

## 五、MCP（本地版也能用）

`/api/mcp` 在本地版同样可用：

- 地址：`http://127.0.0.1:3000/api/mcp`（实际端口见 `~/.ai-hunter/port`）
- 鉴权：本地登录后的 `ai-hunter-session` Cookie（本地初始用户自带 admin 角色）
- 仅本机可访问（服务只监听 127.0.0.1）；LLM 类工具需先配置模型 API Key
- 完整说明见 [mcp-client-setup.md](./mcp-client-setup.md)

## 六、常见问题

- **页面打不开**：先双击「停止 AI Hunter.app」，再重新双击「AI Hunter.app」
- **忘记密码**：删除 `~/.ai-hunter/data/ai-hunter.db` 会重新进入首次设置（会清空本地数据，请先备份）
- **端口被占用**：系统会自动换端口；地址可在 `~/.ai-hunter/logs/launcher.log` 查看
- **模型功能不可用**：检查「管理后台 → LLM 设置」的 API Key 是否已填
- **想备份 / 换电脑**：拷贝 `~/.ai-hunter` 整个目录
