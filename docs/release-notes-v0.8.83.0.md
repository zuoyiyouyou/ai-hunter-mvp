# v0.8.83.0 发布说明

**左宜右有 · AI Hunter 首个公开版本**

## 这个版本有什么

- **完整猎头流程**：客户 → 项目（职位）→ 候选人 → 推荐 → 面试 → Offer → 入职跟进，含阶段 + 结局双层状态
- **AI 简历处理**：PDF / Word 解析成 30 个字段；批量导入最多 20 份；三维查重；三档简历脱敏
- **AI 推荐报告**：7 段式结构、画像匹配度、面试阶段、Offer 概率；支持导出 Word / MD / TXT / 打印存 PDF
- **财务与合同**：发票流转（申请 → 审批 → 开票 → 收款）、Invoice-Offer 关联、业绩分步发放、合同到期提示
- **入职与保证期**：入职后回写候选人最新公司 / 职位 / 薪资；保证期跟进计划
- **多角色视图**：顾问 / Leader / Boss / 财务 / 管理员；一个账号可切换多角色
- **MCP（20 个工具）**：12 个只读 + 8 个写入，支持 Claude Desktop / Cursor / MiniMax Code 等客户端直接读写系统
- **macOS 本地版**：DMG 双击安装，不需要装 Node / Docker / 数据库；数据保存在本机 `~/.ai-hunter`；本地版同样支持 MCP
- **小有 AI 助手 / 浏览器扩展 / 飞书集成**（可选）

## 界面与品牌

- 品牌升级为「左宜右有」：登录页、侧栏、推荐报告打印页、导出 Word/MD/TXT、职位分享页、邮件草稿页眉、favicon / App 图标、浏览器标题
- 首页快捷入口：我的客户 / 我的项目 / 公共人才库 / AI 寻源 / 批量导入简历 / 录入简历 / 推荐 / 面试记录 / Offer 管理 / 入职跟进

## 安装

- 下载 `AI-Hunter-macOS-arm64-v0.8.83.0.dmg`
- macOS 11+，Apple Silicon（arm64）
- 未做苹果公证：首次打开请右键 → 打开，或执行 `xattr -dr com.apple.quarantine "/Applications/AI Hunter.app"`
- 详细说明见 [docs/macos-local-install.md](./macos-local-install.md)

## 许可

AGPL-3.0（个人 / 内部使用免费，对外提供网络服务或分发衍生作品需开源）或商业授权，见 [NOTICE.md](../NOTICE.md)。
