// 设计系统工具栏: 一行放下"搜索 + 筛选入口 + 已选条件 + 操作区"。
//
// 设计意图: 密度花在表格上, 不花在筛选器上。默认只显示搜索框与筛选按钮,
// 展开的筛选面板由调用方自行控制(参考 CandidatesFilter 的 filterOpen 做法)。
// 服务端组件: 无内部状态。

import type { ReactNode } from "react";

export type ToolbarProps = {
  /** 左侧: 搜索框 / 筛选按钮 / 已选条件 chips */
  left?: ReactNode;
  /** 右侧: 批量操作 / 导出 / 新建 */
  right?: ReactNode;
  /** 主体(通常是一个卡片) */
  children?: ReactNode;
  className?: string;
};

export function Toolbar({ left, right, children, className = "" }: ToolbarProps) {
  const cls = ["ds-toolbar", className].filter(Boolean).join(" ");

  return (
    <div className={cls}>
      {left ? <div className="ds-toolbar__left">{left}</div> : null}
      {right ? <div className="ds-toolbar__right">{right}</div> : null}
      {children}
    </div>
  );
}
