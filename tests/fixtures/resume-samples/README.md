# 简历样张 Fixture

> ⚠️ 本目录的样张已**完全虚构化**（2026-12-13 开源前清洗）：
> 原先是一份真实个人简历（含真实姓名、手机号、邮箱、雇主与完整履历），
> 属于个人信息，不适合随代码分发。原始 PDF / PNG 已删除，替换为等结构的虚构样本。

## 文件

- `示例候选人简历-ocr.txt` —— 模拟 macOS Vision OCR 的提取结果（45 行量级，含手机号 / 邮箱 / 年龄 / 期望薪资，用于验证脱敏规则命中）

> 真实的 PDF / PNG 原始件**不再随仓库分发**（含个人信息）。需要验证 OCR 精度时，
> 请自行准备一份**已获授权**的样张，或用上面的虚构文本走纯文本路径。

## OCR 准确度评估（方法论记录）

- 总体：macOS Vision framework 可达 **95%+ 准确**
- 典型误差：年龄「40 岁」误为「140 岁」；邮箱后缀「qq.com」误为「99.com」（不影响 PII 规则命中）

## 简历脱敏 3 档 e2e（用 `src/lib/resume-redactor.ts` 核心 PII regex）

| 档 | 命中字段 | 数量 |
|---|---|---|
| light | PHONE | 1 |
| standard | PHONE + EMAIL | 2 |
| aggressive | PHONE + EMAIL + BIRTH_DATE + EXPECT_SALARY | 4 |

## 实战铁律

- **vision token 会撞上限**：走 API 做 OCR 时可能报「已达到 Token Plan 用量上限」
- **修法**：macOS Vision framework OCR（`qlmanage -t -s 1240` 转 PNG + Swift `VisionRecognizeTextRequest`），零依赖、内置
- OCR 文本里的邮箱后缀可能识别错（`qq.com` → `99.com`），但正则仍能命中

## 端到端验证状态

- [x] macOS Vision OCR 提取（95%+ 准确）
- [x] 简历脱敏 3 档 level 跑通（light / standard / aggressive）
- [x] `src/lib/resume-redactor.ts` 核心 PII regex 实战验证
- [x] batch-export (zip) e2e
- [x] export-feishu（飞书云文档批量推送）e2e
- [x] batch-candidates-ui
- [x] format-switch / batch-status / history-dropdown / sent-list-retry

## 后续

- 需要更多行业/职级样张时，用**已授权**的简历补充
- 简历脱敏 v0.8 深度增强（跨候选人全局历史 + 飞书云文档批量推送 + 脱敏报表）
