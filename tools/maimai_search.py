#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
AI Hunter · 脉脉候选人搜索脚本 (2026-09-03 M5 P4 #4)
对接 maimai.cn 公开 search API, 按公司 + 职位关键词, 输出 JSON 给 R1 maimai 端点导入

用法:
  # 1) Mock 模式 (开发/CI 用, 生成 2 公司 3 候选人假数据)
  python3 tools/maimai_search.py --project-id proj-test-001 --mock --output /tmp/maimai.json

  # 2) 真实脉脉 API (需 cookie, 暂未实现, 见 TODO)
  python3 tools/maimai_search.py --project-id proj-test-001 --companies 胜宏科技,深南电路 --output /tmp/maimai.json

输出格式 (符合 POST /api/mapping/import/maimai body 规范):
  {
    "projectId": "proj-test-001",
    "companies": [
      {
        "name": "胜宏科技",
        "priority": 1,
        "note": "HDI 一厂, 惠州",
        "targets": [
          {"name": "张三", "currentRole": "HDI 生产经理", "contact": "13900000046", "note": "5年+"}
        ]
      }
    ]
  }

下一步: 配合 tools/maimai_import.py 把这个 JSON 灌进 R1 maimai 端点.
"""

import argparse
import json
import sys
from pathlib import Path


# 真实脉脉 API 调用占位 (TODO: 维护者填入 maicai.com 实际 search API)
def maimai_search_real(company: str, role_keyword: str = "", cookie: str = "") -> list:
    """
    调脉脉 search API, 返回候选人列表 (每位候选人 dict 包含 name/currentRole/contact/note)
    TODO: 替换为真实 API
    思路:
      - URL: https://maimai.cn/api/search/people?keyword=xxx
      - Header: Cookie: $cookie (从 .maimai_cookies.json 读)
      - 解析 HTML/JSON, 抽 name/title/company/contact
    """
    raise NotImplementedError(
        "脉脉 API 集成待维护者填入 — 请联系 maimai.cn 申请企业 API 凭证, "
        "或用 mock 模式调试 R1 maimai 端点."
    )


# Mock 数据生成器 (开发用)
MOCK_COMPANIES = {
    "胜宏科技": {
        "priority": 1,
        "note": "HDI 一厂, 惠州",
        "targets": [
            {"name": "陈志强", "currentRole": "HDI 生产经理", "contact": "13900000046", "note": "8 年 HDI 经验"},
            {"name": "林伟杰", "currentRole": "品质总监", "contact": "13900000047", "note": "台资背景"},
        ],
    },
    "深南电路": {
        "priority": 1,
        "note": "PCB 龙头, 深圳",
        "targets": [
            {"name": "王晓东", "currentRole": "工艺经理", "contact": "13900000048", "note": "10 年工艺"},
        ],
    },
}


def maimai_search_mock(company: str) -> dict:
    """Mock 模式: 返回 MOCK_COMPANIES 中的预置数据"""
    if company not in MOCK_COMPANIES:
        return {"priority": 2, "note": f"Mock 模式: {company} 无预置数据", "targets": []}
    return MOCK_COMPANIES[company]


def main():
    parser = argparse.ArgumentParser(
        description="脉脉候选人搜索 → R1 maimai 端点 JSON",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__,
    )
    parser.add_argument("--project-id", required=True, help="R1 Mapping 项目 ID (如 proj-test-001)")
    parser.add_argument("--companies", default="", help="公司名列表 (逗号分隔, 如 胜宏科技,深南电路). Mock 模式有 2 家公司预置")
    parser.add_argument("--role-keyword", default="", help="职位关键词 (如 'HDI 经理')")
    parser.add_argument("--output", default="", help="输出 JSON 文件路径 (默认 stdout)")
    parser.add_argument("--mock", action="store_true", help="Mock 模式 (开发/CI 用)")
    parser.add_argument("--cookie-file", default="", help="脉脉 cookie 文件路径 (真实 API 模式必填)")

    args = parser.parse_args()

    companies = [c.strip() for c in args.companies.split(",") if c.strip()] if args.companies else []
    if not args.mock and not companies:
        print("❌ 真实 API 模式必须传 --companies (逗号分隔). 或加 --mock 用预置数据.", file=sys.stderr)
        sys.exit(1)

    # 1) 搜索 (Mock / 真实)
    output_companies = []
    if args.mock:
        # Mock 模式: 用预置数据 (或自定义 companies 列表存在性检查)
        for c in (companies or list(MOCK_COMPANIES.keys())):
            data = maimai_search_mock(c)
            output_companies.append({"name": c, **data})
    else:
        # 真实 API 模式
        cookie = ""
        if args.cookie_file:
            cookie = Path(args.cookie_file).read_text().strip()
        for c in companies:
            targets = maimai_search_real(c, args.role_keyword, cookie)
            output_companies.append({"name": c, "priority": 2, "targets": targets})

    output = {"projectId": args.project_id, "companies": output_companies}

    # 2) 输出
    output_str = json.dumps(output, ensure_ascii=False, indent=2)
    if args.output:
        Path(args.output).write_text(output_str, encoding="utf-8")
        print(f"✓ 已写入 {args.output} ({len(output_companies)} 家公司, "
              f"{sum(len(c.get('targets', [])) for c in output_companies)} 个候选人)")
    else:
        print(output_str)


if __name__ == "__main__":
    main()
