// 设计系统标签页: 统一的横向分栏导航。
// 纯展示型(非受控): 每个 tab 的 active 状态由调用方传入。
// 服务端组件: 无内部状态。

import type { ReactNode } from "react";

export type TabItem = {
  key: string;
  label: ReactNode;
  /** 右侧计数等附加信息 */
  badge?: ReactNode;
};

export type TabsProps = {
  items: TabItem[];
  /** 当前激活项的 key */
  active: string;
  /** 每个 tab 的渲染入口, 通常是链接 */
  render?: (item: TabItem) => ReactNode;
  className?: string;
};

export function Tabs({ items, active, render, className = "" }: TabsProps) {
  const cls = ["ds-tabs", className].filter(Boolean).join(" ");

  return (
    <nav className={cls}>
      {items.map((item) => {
        const isActive = item.key === active;
        const inner = (
          <>
            <span>{item.label}</span>
            {item.badge != null ? (
              <span className="ds-tabs__badge">{item.badge}</span>
            ) : null}
          </>
        );
        const itemCls = [
          "ds-tabs__item",
          isActive ? "ds-tabs__item--active" : "",
        ]
          .filter(Boolean)
          .join(" ");

        if (render) {
          return (
            <span key={item.key} className={itemCls}>
              {render(item)}
            </span>
          );
        }
        return (
          <span key={item.key} className={itemCls}>
            {inner}
          </span>
        );
      })}
    </nav>
  );
}
