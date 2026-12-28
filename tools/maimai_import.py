#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
AI Hunter · 脉脉采集结果 → R1 Mapping 批量导入 (2026-09-03 M5 P4 #4)
读取 maimai_search.py 输出的 JSON, 调 R1 maimai 端点 POST /api/mapping/import/maimai

用法:
  # 1) 调 R1 端点 (lh 公网域名)
  python3 tools/maimai_import.py --input /tmp/maimai.json --base-url https://aihunter.example.com --cookie "ai-hunter-user-id=u-9"

  # 2) 调 dev 端 (localhost:3001)
  python3 tools/maimai_import.py --input /tmp/maimai.json --base-url http://localhost:3001 --cookie "ai-hunter-user-id=u-9"

  # 3) 干跑模式 (不发请求, 只打印将要发的 payload)
  python3 tools/maimai_import.py --input /tmp/maimai.json --dry-run

返回: 服务端 summary { companiesCreated, companiesExisted, targetsCreated, targetsExisted, targetsSkipped, errors }
"""

import argparse
import json
import sys
import urllib.error
import urllib.request
from pathlib import Path


def import_to_r1(payload: dict, base_url: str, cookie: str) -> dict:
    """调 R1 maimai 端点 POST /api/mapping/import/maimai"""
    url = f"{base_url.rstrip('/')}/api/mapping/import/maimai"
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")

    req = urllib.request.Request(
        url,
        data=data,
        method="POST",
        headers={
            "Content-Type": "application/json; charset=utf-8",
            "Cookie": cookie,
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        return {"ok": False, "error": f"HTTP {e.code}", "message": e.read().decode("utf-8", errors="replace")}
    except urllib.error.URLError as e:
        return {"ok": False, "error": "url_error", "message": str(e.reason)}


def main():
    parser = argparse.ArgumentParser(
        description="脉脉采集结果 → R1 Mapping 批量导入",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__,
    )
    parser.add_argument("--input", required=True, help="maimai_search.py 输出的 JSON 文件路径")
    parser.add_argument("--base-url", default="https://aihunter.example.com",
                        help="AI Hunter 根 URL (默认 lh 公网)")
    parser.add_argument("--cookie", default="ai-hunter-user-id=u-9",
                        help="登录 cookie (默认 u-9 admin, 需有 R1 Mapping 写权限)")
    parser.add_argument("--dry-run", action="store_true",
                        help="干跑模式: 只打印 payload, 不发请求")
    args = parser.parse_args()

    # 1) 读 JSON
    input_path = Path(args.input)
    if not input_path.exists():
        print(f"❌ 文件不存在: {args.input}", file=sys.stderr)
        sys.exit(1)
    payload = json.loads(input_path.read_text(encoding="utf-8"))

    # 2) 简单校验
    if "projectId" not in payload or "companies" not in payload:
        print("❌ JSON 格式不对: 缺 projectId 或 companies 字段", file=sys.stderr)
        sys.exit(1)

    company_count = len(payload["companies"])
    target_count = sum(len(c.get("targets", [])) for c in payload["companies"])
    print(f"📦 准备导入: {company_count} 家公司, {target_count} 个候选人 (项目 {payload['projectId']})")

    # 3) 干跑
    if args.dry_run:
        print("\n--- DRY RUN payload ---")
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        return

    # 4) 调 R1 端点
    print(f"🚀 调 R1 端点: {args.base_url}/api/mapping/import/maimai")
    result = import_to_r1(payload, args.base_url, args.cookie)

    # 5) 打印结果
    print("\n--- 服务端响应 ---")
    print(json.dumps(result, ensure_ascii=False, indent=2))

    if result.get("ok") or (result.get("summary") and not result.get("error")):
        summary = result.get("summary", {})
        print(f"\n✓ 导入完成:")
        print(f"  公司: 新建 {summary.get('companiesCreated', 0)}, 已存在 {summary.get('companiesExisted', 0)}")
        print(f"  目标: 新建 {summary.get('targetsCreated', 0)}, 已存在 {summary.get('targetsExisted', 0)}, 跳过 {summary.get('targetsSkipped', 0)}")
        if result.get("errors"):
            print(f"  ⚠️ 错误 {len(result['errors'])} 个 (见上面 errors 字段)")
    else:
        print(f"\n❌ 失败: {result.get('error')} - {result.get('message')}")
        sys.exit(1)


if __name__ == "__main__":
    main()
