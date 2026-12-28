# 简历脱敏 v0.2 spec (2026-08-17)

## 0. 背景

简历脱敏 v0.1 已上线 (commit ef28770, M3-3 阶段三, 8/4):
- 3 档 level: light / standard / aggressive
- 8 个脱敏字段: phone / email / idCard / wechat / qq / 籍贯 / 出生日期 / 住址
- LLM 识别公司名 + 学校名 (v0.1 已用 LLM,8/4 实战)
- batch 批量 + UI 适配 + 鉴权放宽 + 审计
- 部署路径: `src/lib/resume-redactor.ts` 474 行 + `src/app/api/resume/redact/{route,batch/route}.ts`

v0.2 目标: 扩字段 + LLM 自动识别 + 性能优化 + 跟 推荐报告 v1.1 集成

## 1. v0.2 改动 (1 天,4 子项)

### 子项 1: 加 12 个脱敏字段 (0.3 天)

**新增字段** (跟 v0.1 同样的 FIELD_RULES 模式 + regex + heuristic):

| 字段 | 类别 | regex / heuristic | v0.1 level 范围 |
|---|---|---|---|
| 银行卡 (bankCard) | 财务敏感 | `/\b\d{16,19}\b/g` (16-19 位) | standard+ |
| 期望薪资 (expectedSalary) | 财务敏感 | `/(?:期望\|期待)?(?:薪资\|月薪\|年薪)(?:[:：]?\s*[\d,，.]+\s*[万千]?)/gi` | standard+ |
| 现薪资 (currentSalary) | 财务敏感 | `/(?:目前\|当前\|现)?(?:薪资\|月薪\|年薪)(?:[:：]?\s*[\d,，.]+\s*[万千]?)/gi` | aggressive |
| 紧急联系人 (emergencyContact) | 关系 | `/(?:紧急联系人\|Emergency)\s*[:：]\s*([\u4e00-\u9fa5]{2,4})/gi` | aggressive |
| 父母/配偶/子女姓名 | 关系 | `/(?:父亲\|母亲\|配偶\|丈夫\|妻子\|儿子\|女儿)\s*[:：]?\s*([\u4e00-\u9fa5]{2,4})/gi` | aggressive |
| 婚姻状况 (maritalStatus) | 关系 | `/(?:婚否\|婚姻状况\|Marital)\s*[:：]?\s*(已婚\|未婚\|离异\|丧偶)/gi` | aggressive |
| 政治面貌 (politicalStatus) | 隐私 | `/(?:政治面貌\|Political)\s*[:：]?\s*(党员\|团员\|群众\|民主党派)/gi` | aggressive |
| 宗教信仰 (religion) | 隐私 | `/(?:宗教\|信仰\|Religion)\s*[:：]?\s*(佛教\|基督教\|伊斯兰教\|天主教\|无)/gi` | aggressive |
| 体检信息 (healthCheck) | 隐私 | `/(?:体检\|血型\|身高\|体重)\s*[:：]?\s*([\d/A-Z]+)/gi` | aggressive |
| 驾驶证 (driverLicense) | 证件 | `/\b\d{18}\b/g` (跟身份证区别靠上下文) | standard+ |
| 护照 (passport) | 证件 | `/\b[A-Z]\d{8}\b/g` (1 字母 + 8 数字) | standard+ |
| 签证 (visa) | 证件 | `/(?:签证\|Visa)\s*[:：]?\s*([A-Z0-9]+)/gi` | aggressive |

### 子项 2: LLM 自动识别敏感信息 (0.3 天)

**目标**: 不用 regex 也能识别"任何形态"的敏感信息 (跟 v0.1 公司名+学校名同一套路)

**改动**:
- `resume-redactor.ts` 加 1 个 SYSTEM_PROMPT: "识别简历里的敏感信息 (含银行账号/薪资/关系/宗教/政治/体检 等非常规字段)"
- 加 `extractSensitiveLlm()` 函数,跟 `extractCompanySchoolLlm()` 并列
- 加 `REDACT_LLM_TYPES` config 控制哪些 type 走 LLM (避免每条都调 LLM,影响成本)
- 默认 LLM 识别: 公司名/学校名/雇主 HR 联系方式/期望薪资/紧急联系人 (5 类)
- 跟 v0.1 公司名+学校名复用同一个 LLM 调用, batch 处理减少 token

**实战铁律**:
- D-101: 失败降级, 返 regex 识别结果 (跟 offerProbability fallback 一致)
- D-32: maxDuration 30s 兜底
- 失败不抛, 返 ok: false + error

### 子项 3: 性能优化 + 批量缓存 (0.2 天)

**目标**: 批量脱敏 (50+ 简历) 在 60s 内完成, 不再因为 50 个 LLM 调用阻塞

**改动**:
- `batchRedactResume()` 改并发 (Promise.all + concurrency=5)
- 加 LLM 结果缓存 (1 小时 TTL, 用 SHA1(text) 做 key), 避免同一简历多次 LLM 调用
- 加 LLM 调用预算 (e.g. 单次 batch ≤ 10 个 LLM 调用, 超出用 regex 降级)

### 子项 4: 跟推荐报告 v1.1 profileMatch 集成 (0.2 天)

**目标**: 脱敏后用 出报告时, 提示客户画像匹配度, 辅助决策

**改动**:
- 详情页 [id]/page.tsx 在 4 评分卡下方加 1 段: "简历已脱敏 (X 个敏感字段, light/standard/aggressive), 脱敏后 profileMatch X/100"
- 导出 md/txt 头部加脱敏标记 + 字段数
- 实战: 当 light 档 + profileMatch 高 (80+), 提示"可考虑 standard 档 + 出详细报告"

## 2. e2e test 加 12 case

1. bankCard regex 识别 12 字段各 1 case (light/standard/aggressive 切换)
2. LLM 识别"雇主 HR 联系方式" (regex 难识)
3. 批量 50 简历, 验证 60s 内完成
4. 同一简历 2 次脱敏, 验证 LLM 缓存命中
5. 跟 推荐报告 v1.1 profileMatch 联动显示

## 3. 风险

| 风险 | 缓解 |
|---|---|
| LLM 误判 (误杀/漏杀) | regex 兜底, light 档只跑 regex, LLM 只在 standard+ 跑 |
| 性能 (50 简历 × 5 LLM = 250 调用) | batch 并发 + 缓存 + 预算 |
| 跟 v0.1 8 字段冲突 (期望薪资 vs 现薪资 vs 文本中"5K"等) | regex 用 lookbehind 限定关键词前缀 |
| lh 端 daemon 死 | dev 端 typecheck + e2e + build 0 错即可, deploy 暂缓 |

## 4. 落地节奏

- 8/19 上午维护者拍简历脱敏 v0.2 方向, 确认 1 天开干
- 8/19 上午: 4 子项顺序干, 每个子项一 commit
- 8/19 晚: dev 端 12/12 e2e 全过 + P1 完成卡片推 (om_xxx)
- 8/20 上午: lh 端 B 方案 deploy (跟 推荐报告 v1.1 同样套路, 等 daemon 复活)

## 5. 跟 8/19 上午候选方向衔接

简历脱敏 v0.2 (1 天) 跟 M4 阶段二 (2 天) 是候选方向之三。如果维护者 8/19 上午拍 v0.2,8/19 跑 1 天 + 0.5 天 deploy,8/20 上午开始 M4 阶段二。

如果 3 个方向维护者想并行, 我 (主 session) 只能串行 (一个人), 建议:
- 8/19 上午拍 1 个方向, 我开干
- 8/20 上午拍下一个, 我接着开干
- 8/22 上午拍最后一个

或者您可以让我用 worker (ai-hunter coder agent) 并行, 但要分清主从 / 风险。

## 6. 落地文档

- 本文件: `docs/resume-redact-v2-spec.md`
- 子项 1 走完 12 字段, commit: `feat(redact-v0.2): 加 12 个脱敏字段 (银行/薪资/关系/隐私/证件)`
- 子项 2 走完 LLM 自动识别, commit: `feat(redact-v0.2): LLM 自动识别 5 类敏感信息 (regex 兜底)`
- 子项 3 走完性能优化, commit: `perf(redact-v0.2): batch 并发 + LLM 缓存 + 预算`
- 子项 4 走完 推荐报告集成, commit: `feat(redact-v0.2): 跟 推荐报告 v1.1 profileMatch 联动显示`
- deploy 走 commit: `chore(redact-v0.2): B 方案 deploy 包装脚本 + P1 完成卡片`
