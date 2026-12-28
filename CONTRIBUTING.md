# 贡献指南

感谢参与 AI Hunter。

## 开发环境

```bash
# Node 22+ / pnpm
pnpm install
cp .env.example .env.local     # 填自己的值
pnpm prisma db push             # 建表 (SQLite)
pnpm dev                        # http://localhost:3000
```

## 提交前的自查（必做）

```bash
pnpm exec tsc --noEmit -p tsconfig.json   # 类型检查 (项目屏蔽了 next build 的类型检查, 必须单独跑)
node scripts/preflight.mjs               # 界面门禁
node --test tests/                        # 测试
```

> ⚠️ `next build` **不做**类型检查（为了构建速度），所以 `tsc --noEmit` 是必须的。

## 代码约定

- **TypeScript 严格模式**，不用 `any` 兜底（确需时写注释说明）。
- **写操作必须有人工确认**：涉及对候选人/客户发触达的动作，一律走「人点确认」路径，不做自动触发。
- **不采集与岗位无关的个人信息**：婚育、籍贯、民族、宗教不采不录；年龄、性别可照实记录（岗位筛选要用）。
- **数据库改动**：改 `prisma/schema.prisma` 后必须跑 `pnpm prisma db push`；生产部署由部署器自动 `prisma generate`。
- **日志不要打印凭据**：session、API key、密码一律不进日志。
- **注释写「为什么」，不写「做了什么」**——尤其那些踩过坑才定下来的规则，必须写清坑在哪。

## 提交信息

用中文或英文都可以，格式：

```
<type>(<scope>): <简短描述>

<为什么改 / 影响什么>
```

type：`feat` / `fix` / `refactor` / `chore` / `docs` / `test` / `perf`

## Pull Request

1. 从 `main` 切分支：`feat/xxx` / `fix/xxx`
2. 改动尽量单一职责
3. PR 描述里写清：**改了什么、为什么、怎么验证的**
4. 涉及界面改动的，请附截图（桌面 + 移动端）
5. 涉及数据结构改动的，说明**数据迁移**方式

## 许可

贡献即表示你同意你的代码按本仓库的 LICENSE 发布。
