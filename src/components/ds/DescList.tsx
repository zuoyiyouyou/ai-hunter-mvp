// 设计系统描述列表: 统一的"标签 / 取值"成对展示, 用于详情页的属性区。
// 服务端组件: 无内部状态。

import type { ReactNode } from "react";

export type DescItem = {
  label: ReactNode;
  value: ReactNode;
  /** 整行显示(长文本时用) */
  full?: boolean;
};

export type DescListProps = {
  items: DescItem[];
  /** 每行列数, 默认 3 */
  columns?: number;
  className?: string;
};

export function DescList({ items, columns = 3, className = "" }: DescListProps) {
  const cls = ["ds-desc", className].filter(Boolean).join(" ");

  return (
    <dl className={cls} style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
      {items.map((item, i) => (
        <div
          key={i}
          className={["ds-desc__item", item.full ? "ds-desc__item--full" : ""]
            .filter(Boolean)
            .join(" ")}
        >
          <dt className="ds-desc__label">{item.label}</dt>
          <dd className="ds-desc__value">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
