// AI Hunter · 报表范围切换条 (2026-12-28 报表优化)
//
// 服务端组件: 渲染 Tabs 链接 (?scope=all|team|mine), 样式沿用 adv-tab-link; 不新增 CSS。
// 只有 1 个可用范围时（纯顾问）不渲染。

import Link from "next/link";
import { Tabs } from "@/components/ds";
import type { ReportScope } from "@/lib/reports-scope";
import { scopeLabel } from "@/lib/reports-scope";

export function ReportScopeSwitch({
  basePath,
  options,
  current,
  query = "",
}: {
  basePath: string;
  options: ReportScope[];
  current: ReportScope;
  /** 需要保留的其它 query (不含前导 ? 与 &), 例: "month=2026-12" */
  query?: string;
}) {
  if (options.length <= 1) return null;
  const suffix = query ? `&${query}` : "";
  return (
    <Tabs
      active={current}
      items={options.map((s) => ({ key: s, label: scopeLabel(s) }))}
      render={(item) => (
        <Link
          href={`${basePath}?scope=${item.key}${suffix}`}
          className="adv-tab-link"
          aria-current={current === item.key ? "page" : undefined}
        >
          {item.label}
        </Link>
      )}
    />
  );
}
