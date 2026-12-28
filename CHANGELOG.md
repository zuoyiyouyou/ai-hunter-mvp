# CHANGELOG · 版本决策历史（S7 从代码注释迁出）

> 2026-09-02 迁移。代码内只保留功能性注释，版本历史统一在此维护。

## components/AIToolsBar.tsx

```
// v0.7.15: 维护者 11:44 反馈"智能查重是把人选简历拖进去, 然后查重"
```

## components/ImportResumeCard.tsx

```
// v0.7.20 加 mode 参数:
```

## components/ResumeRedactor.tsx

```
// v0.4 Phase 2: zip 压缩包 icon (批量导出)
// v0.4 Phase 3: 云文档 icon (飞书云文档推送)
// v0.4 Phase 3: 飞书云文档推送状态
// v0.6: 飞书云文档格式切换 (md / txt)
// v0.4 Phase 3 + v0.6 格式切换: 飞书云文档推送 (单候选人, 调 /api/candidates/[id]/export-feishu)
// v0.4 Phase 2: 批量导出 zip (跳候选人列表页做批量选择, 完整 UI 在 v0.5)
// v0.7: 加载历史版本 (redactedText 优先, redacted text 兜底)
```

## components/RoleSwitcher.tsx

```
//   - v0.7.6-v0.8.47: 切 ai-hunter-user-id cookie (u-1/u-7/u-8/u-9/u-10 不同 userId)
//   - v0.8.48+: 切 ai-hunter-active-role cookie (1 个 user 持多 role, 切换 role 不切 user)
// v0.8.48: 5 个 role 的元数据 (名字 + 颜色 + 默认 path)
// v0.8.48: mount 时拉 user 真实多角色列表
// v0.7.7.4: 监听 pathname 变化, 路由真切走时立刻清 switching
// v0.7.7.4 修复: 5s 超时保险
// v0.8.48: 用 activeRole 显示当前角色
```

## components/xiaoyou/XiaoyouChat.tsx

```
// v0.7.56: 显示 tool call 状态 (调用中/完成/失败)
// v0.8.3: 历史消息 DB 持久化 (初次打开拉 history, 点"新对话"调 clear API)
// v0.8.4: 多模态输入 (图片上传 + 预览 + OCR 简历走 minimax vision)
// v0.8.4: 图片附件 (data URI)
// v0.8.3: 首次打开时拉历史 (DB)
// v0.8.4: 上传图片 → 读 base64
// v0.8.4: 清除图片附件
// v0.8.3: 清空历史 (调 DB clear API)
```

## globals.css

```
/* v0.8.29: 删 dark mode 块(维护者 lh 端蓝紫渐变根因,2026-07-31 12:32 发现)
原因: globals.css 之前定义 @media (prefers-color-scheme: dark) { :root { --bg: #0c0a09; } }
macOS Chrome 强制 dark mode (系统设置 / Chrome accent-color) 触发,导致 body 变深色
layout.tsx 已有 <style>!important html, body { background: #ffffff; } 但 cascade 优先级 + 内置表单控件样式干扰
后续如要 dark mode 适配, 用 next-themes 而不是 prefers-color-scheme */
/* v0.7.26: 关键操作按钮主色 (deep indigo), 之前 var(--primary) transparent fallback 看着发白
这是维护者录入简历按钮的硬色源, 不要随便改 */
/* v0.7.28: 候选人状态机 6 色 (OA 字段对齐 路线 A Day 2)
active(在库,绿) / passive(看机会,黄) / interviewing(面试中,蓝)
offered(已 Offer,紫) / placed(已入职,灰) / archived(归档,暗灰) */
/* v0.8.29: 硬编码白底 (之前 background: var(--bg) 受 dark mode 媒体查询影响可能变深色 #0c0a09)
配合 layout.tsx <style>!important html, body { background: #ffffff; } 双保险 */
/* v0.7.28: 候选人状态机 6 色徽章 (OA 字段对齐 路线 A Day 2)
h-status 是基础类, h-status-* 是具体状态 */
/* v0.7.7.9 修: 加显式 width/height, 否则 React 18 + flex container 下 height 不撑满 viewport (实测 110.5px 而不是 636px) */
/* v0.8.29: 删 prefers-color-scheme: dark 块 (维护者 lh 端蓝紫渐变根因)
旧块 (已删):
- .h-calendar-field-auto-filled 暗色变体
- :root { --bg: #0c0a09; --surface: #1c1917; --border: #292524; --divider: #1c1917; --text-1/2/3/4; --brand/success/warn/danger/accent-soft: hex22 }
- .h-card:hover 暗色 (border-color: #44403c)
- .h-card.is-interactive:hover 暗色 (box-shadow 加深)
- ::selection 暗色 (background: var(--brand); color: #fff)
后续如要 dark mode 适配, 用 next-themes 而不是 prefers-color-scheme (维护者 2026-07-31 决策) */
/* v0.8.22.1: wb3-app 统一跟 .h-app 一样透明, 继承 body #fff */
/* v0.8.22.1: wb3-sidebar 跟 .h-sidebar (leader) 统一深色 #0c0a09, 维护者反馈 advisor 浅色不一致 */
/* v0.8.22.1: wb3-main 统一跟 .h-main 一样继承 body #fff, 避免微小色差 (维护者反馈 advisor 浅色不一致) */
/* v0.7.52 · /settings 中心 (参考同类 ATS 风格)        */
```

## layout.tsx

```
// v0.8.7: 动态 metadata — 短名/logo 从 CompanySetting 读
// v0.8.20.4: 强制 light scheme, 阻止 macOS Chrome 强制暗色渲染
// v0.7.7.5: 这些路径不强制登录 (公开或登录页本身)
// v0.7.50.3: layout 用了 cookies() + prisma, 必须 force dynamic, build 时不预渲染
// v0.7.7.5: 登录守卫 — 没 session_token 且没 ai-hunter-user-id cookie → 跳 /login
// v0.7.50.3: 拿进行中项目 (5 条) 给 WorkbuddyShell sidebar 用
/* v0.8.29: 增强白底兜底, 加 background-image: none 防 Chrome 暗色模式渐变注入
(D1 #8 v0.8.20.3 已有 background: #ffffff !important, 仍被 macOS Chrome 强制暗色污染) */
```

## login-page/page.tsx

```
// - v0.8.18.2 (2026-07-30): 去掉右半屏轮播, 登录整屏居中
// v0.8.20.1: 背景硬编码白底, 不走 var(--bg) (受 dark mode 媒体查询影响可能变深色)
```

## S8 深水区修复批次 (2026-09-02, 对应优化方案第五章 D1-D11)
- S8-a Dashboard: 删私有 topbar (第三套壳漏网, 视角硬链接曾绕过 navForRole 权限过滤); 删 userId="u-9" 伪鉴权改 cookie; 8 工具卡 href 加 ?tool= 深链参数; Dashboard.module.css 删 topbar/brand 死样式 88 行
- S8-b ResumeRedactor: 删 userId="u-9" 死 prop (含 Trigger 透传); 头部注释与 v1.0 代码统一 (level 字段后端已接受, cookie 鉴权); ResumeOcr: 复制成功改 notice 绿色通道 (之前走 setError 显示成红色错误)
- S8-c ImportResumeCard: 录入按钮换 .h-btn-cta (var(--primary) 三件套, 删硬编码 hex + JS hover; 原注释"globals.css 没 --primary"前提错误); PDF/Word 选择时即拦截 (功能未上线), 补 TXT/MD 直读; 错误文案去内部版本号/技术细节
- S8-d UnifiedSearch 重构: 删 dropdown 内嵌第二输入框 (焦点打架); 意图正则猜测改显式 [关键字/AI 搜索] 模式开关 ("架构师"等关键词不再误走 LLM); fillSuggestion 直接传 query (删 setTimeout(50) 赌 state); 推荐 query 换 PCB 行业示例
- S8-e 死代码: 删 ui/Button.tsx + ui/Tag.tsx (零引用); globals.css 的 v740-*/wb3-* 区块加"待确认"标记 (对应页面未在导出包内, 不能断定死代码); AIToolsBar 支持 ?tool= 深链自动展开 (与 Dashboard 工具卡打通)
- S8-f MyProjectsSummary: 删 STAGE_COLOR 死常量 (实际色值由 API 下发), var(--warning) 误用改 --warn; 登录/改密页表单抽 components/AuthForm.tsx (FormField/FormError/SubmitButton), 两页各减约 60 行; globals.css 追加 .h-btn-cta; var(--warning-soft) 2 处改 --warn-soft
