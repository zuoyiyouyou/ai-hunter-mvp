# AI Hunter · 工具脚本 (2026-09-03 M5 P4 #4)

## maimai_search.py — 脉脉候选人搜索

按公司 + 职位关键词搜索脉脉候选人, 输出 R1 maimai 端点 JSON 格式。

### 模式

**Mock 模式** (开发/CI 用):
```bash
python3 tools/maimai_search.py \
  --project-id proj-test-001 \
  --mock \
  --output /tmp/maimai.json
# 预置数据: 胜宏科技 (2 人) + 深南电路 (1 人)
```

**真实 API 模式** (待脉脉 API 集成):
```bash
# 1. 准备 cookie 文件 (从浏览器导)
echo "your_maimai_cookie_here" > ~/.maimai_cookies.txt

# 2. 跑搜索
python3 tools/maimai_search.py \
  --project-id proj-test-001 \
  --companies 胜宏科技,深南电路 \
  --role-keyword "HDI 经理" \
  --cookie-file ~/.maimai_cookies.txt \
  --output /tmp/maimai.json
```

### 输出格式

符合 `POST /api/mapping/import/maimai` body 规范:

```json
{
  "projectId": "proj-test-001",
  "companies": [
    {
      "name": "胜宏科技",
      "priority": 1,
      "note": "HDI 一厂, 惠州",
      "targets": [
        {"name": "陈志强", "currentRole": "HDI 生产经理", "contact": "13900000046", "note": "8 年 HDI 经验"}
      ]
    }
  ]
}
```

### TODO (维护者)

真实脉脉 API 集成在 `maimai_search_real()` 函数 (`NotImplementedError`):
- 思路: 调 `https://maimai.cn/api/search/people?keyword=xxx` + 传 cookie
- 解析 HTML/JSON, 抽 `name/title/company/contact`
- 需联系 maimai.cn 申请企业 API 凭证

## maimai_import.py — 批量导入 R1 Mapping

读 maimai_search.py 输出的 JSON, 调 R1 端点 `POST /api/mapping/import/maimai`。

### 用法

**调 lh 公网**:
```bash
python3 tools/maimai_import.py \
  --input /tmp/maimai.json \
  --base-url https://aihunter.example.com \
  --cookie "ai-hunter-user-id=u-9"
```

**调 dev 端 (localhost:3001)**:
```bash
python3 tools/maimai_import.py \
  --input /tmp/maimai.json \
  --base-url http://localhost:3001 \
  --cookie "ai-hunter-user-id=u-9"
```

**干跑** (不发请求):
```bash
python3 tools/maimai_import.py --input /tmp/maimai.json --dry-run
```

### 权限

`--cookie` 需是 R1 Mapping 有写权限的用户 (admin/leader/advisor in project member)。
**重要**: 2026-09-02 #3 R1 RBAC 加严后, 老板/财务/未 member 顾问 写操作会 403.

### 返回

服务端 `summary` 字段:
- `companiesCreated` / `companiesExisted`: 公司新建/已存在数
- `targetsCreated` / `targetsExisted` / `targetsSkipped`: 目标新建/已存在/跳过
- `errors`: 错误列表 (如联系人没 openId 跳过推送等)

## 完整工作流 (维护者 PCB 挖角实战)

```bash
# 1. 搜索 (Mock 模式开发测试)
python3 tools/maimai_search.py --project-id proj-test-001 --mock --output /tmp/maimai.json

# 2. 干跑确认数据
python3 tools/maimai_import.py --input /tmp/maimai.json --dry-run

# 3. 真导入
python3 tools/maimai_import.py --input /tmp/maimai.json --base-url https://aihunter.example.com --cookie "ai-hunter-user-id=u-9"

# 4. 在 AI Hunter 工作台看结果
# 打开 https://aihunter.example.com/projects/proj-test-001/mapping
```
