---
name: liepin-sync
description: 从外部平台（脉脉 / 猎聘 / PDF 简历）采集候选人 → 查重 → 录入 AI Hunter，并给出重复时的四个后续动作。当用户说「把这个简历录入」「同步到 AI Hunter」「查一下有没有重复」「采一下脉脉上的候选人」时使用。
---

# liepin-sync · 简历采集 → 查重 → 录入

把外部平台上的候选人**采进来**，并在入库前做**查重**，重复时按那套交互给出四个可选动作。

## 一、为什么是这个流程（对照）

的插件是**通用抓取器**（Chrome 扩展，地址栏一个图标，点一下把当前页简历抓下来送进），
系统侧负责查重与录入。我们的分工完全一致：

```
扩展/skill（采集侧）= 抓简历 → 送 API
AI Hunter（系统侧）  = 解析 → 查重 → 给四个动作
```

## 二、前置条件

| 需要 | 怎么确认 | 缺了怎么办 |
|---|---|---|
| `ego-browser` 可用 | `ego-browser skill` 能输出指南 | 装 ego(lite)：见 `~/.agents/skills/ego-browser/references/install-macos.md` |
| 目标站点已登录 | ego(lite) 迁移了浏览器数据，脉脉/猎聘通常直接是登录态 | 人工在 ego(lite) 里登录一次 |
| AI Hunter 账号 | `~/.ai-hunter/.env` 里有 `AI_HUNTER_PHONE` / `AI_HUNTER_PASSWORD` | 补上（脚本只读，不打印） |
| 本技能脚本 | `skills/liepin-sync/scripts/hunter-api.mjs` | 仓库里就有 |

## 三、采集

### 3.1 脉脉（招聘端 · 简历管理）

路径：**首页 → 招人才 → 简历管理** `https://maimai.cn/ent/talents/recruit/resumes/`

「查看在线简历(含附件)」打开的档案在 **iframe** 里（`https://maimai.cn/jobs/jobs_resume?...`），
外层 DOM 只能拿到脉脉的查重面板（"有可能重复的简历 / 再次查重 / 相似人才 / 一句话总结 / 存成附件 / 更新简历"）。

```bash
ego-browser nodejs <<'EOF'
const fs = await import("node:fs/promises");
const task = await taskSpace("maimai collect");
const page = task.page("p1");
await page.goto("https://maimai.cn/ent/talents/recruit/resumes/");
await new Promise(r => setTimeout(r, 7000));
// 点第一个"查看在线简历"（列表首位即目标人选）
await page.evaluate(() => {
  const l = [...document.querySelectorAll("p,span,a")].filter(e => (e.innerText||"").trim().startsWith("查看在线简历"));
  if (l.length) l[0].click();
});
await new Promise(r => setTimeout(r, 9000));
const text = await page.evaluate(() => {
  const f = document.querySelector("iframe");
  try { return f.contentDocument?.body?.innerText || ""; } catch { return ""; }
});
await fs.writeFile("/tmp/liepin-sync/raw.txt", text, "utf8");
console.log("已采集", text.length, "字符");
EOF
```

采集到的是**结构化纯文本**（姓名 / 现任 / 学历 / 手机 / 邮箱 / 求职偏好 / 工作经历 / 职业标签），
再按字段映射成 candidate JSON（见 `skills/liepin-sync/references/field-map.md`）。

### 3.2 PDF / 文本简历

PDF 直接走 `source: "pdf"` + `contentBase64`（系统自己解析，不用先抽文本）。

## 四、录入（脚本）

```bash
# 干跑: 只解析不录入
node skills/liepin-sync/scripts/e2e-sync.mjs <简历路径|PDF> --dry

# 完整: 解析 → 查重 → 录入 → 再查重
node skills/liepin-sync/scripts/e2e-sync.mjs <简历路径|PDF>
```

**录入成功后必须回显人选页面链接**：
`https://aihunter.example.com/advisor/candidates/<候选人 id>`
—— 顾问后续所有动作（查重、处理、加入项目）都在那个页面上做。

底层 API（`scripts/hunter-api.mjs` 已封装鉴权与登录续期）：

| 动作 | API |
|---|---|
| 解析 | `POST /api/resume/parse`（`source`/`content`/`contentBase64`/`mode`） |
| 查重 | `POST /api/extension/check-duplicate` |
| 录入 | `POST /api/extension/ingest`（`mode=create\|update\|ingest-batch`） |

## 五、查重放在人选页上（维护者 2026-12-10 定）

**真实动线**：顾问看到一个候选人，心里没底"是不是已经录过了" ⇒ **跳到这个人选所在的页面**
⇒ 在页面上点「查一下有没有重复」⇒ 看到重复的是谁 ⇒ 再跳过去处理。

所以：

- **采集侧只管采集 + 录入**，不做录入前拦截。
- **查重是 `/advisor/candidates/<id>` 页面上的一个卡片**（`DuplicateCheckCard`），
  调 `/api/extension/check-duplicate`，命中时显示重复人选 + 「打开那个人选去处理 →」。
- 处理动作（更新简历 / 加入项目 / 存成附件 / 不入库）由顾问在那个人选页上决定，**不在采集侧自动执行**。

对应的后端能力（都已存在，扩展/脚本可复用）：

| 动作 | 怎么调 | 语义 |
|---|---|---|
| **更新简历** | `ingest({mode:"update", candidateId})` | 用新简历覆盖旧字段 |
| **加入项目** | 关联 `ProjectCandidate` | 挂到某个在招项目 |
| **存成附件** | `ingest({mode:"ingest-batch", dedupStrategy:"keep-history-only"})` | 新简历只存附件，不建新 candidate（维护者 12:21 拍板） |
| **不入库** | 跳过 | 丢弃本次采集 |

`dedupStrategy` 另有两个：`skip`（重复不入库）、`replace`（替换，原简历存附件）、`keep-both`（并存）。

## 六、边界（违反即事故）

1. **绝不自行发消息 / 加好友 / 标记不合适 / 通过初筛** —— 脉脉页面有这些按钮，一律不点。
   （采集只点「查看在线简历」这种只读入口；`headhunter-agent` 第十章同一原则）
2. **重复候选人不自动动作** —— 采集侧只负责"录进去"和"把页面链接给维护者"；
   查重与处理都在那个页面上由维护者自己点（更新简历会覆盖已有数据，不能自动做）。
3. **不对外发简历** —— 简历只送到 `aihunter.example.com`，不出网。
4. **不编造** —— 采集不到就报"没取到"，不要用简历 PDF 的内容去"补"脉脉上缺失的字段。
5. **脉脉账号权限**：`/api/ent/*` 需要企业版（实测返回 `No right to access`）；
   只能走 UI（简历管理页）。采集限速：脉脉风控严格，批量采集要放慢。

## 七、已知坑（实测）

- 脉脉列表里显示的姓名（"羊年"）可能与查重面板里的姓名字段不同（实测面板显示"任互"）——
  **以简历页正文的姓名为准**，并把这个差异写进备注。
- 简历管理页可能有多个"查看在线简历"元素 ⇒ 必须先定位到**目标候选人所在卡片**再点，别点第一个。
- 招聘端「搜索人才」页的筛选输入框是隐藏弹层（零尺寸）⇒ 不能直接 fill；改用列表页点进去。
- `h-liepin` CLI 的 cookie 可能已过期（会要求扫码）；ego(lite) 的登录态反而是活的 ⇒ **优先用 ego-browser**。
