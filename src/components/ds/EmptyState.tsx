// 设计系统空态: 统一"没有数据"时的呈现。
// 不使用 emoji 装饰, 图标由调用方通过 icon 传入 <Icon> 节点。
// 服务端组件: 无内部状态。

import type { ReactNode } from "react";

export type EmptyStateProps = {
  title: ReactNode;
  description?: ReactNode;
  /** 操作区, 如"新建""去导入" */
  action?: ReactNode;
  /** 图标节点, 传 <Icon name="inbox" size={24} /> */
  icon?: ReactNode;
  className?: string;
};

export function EmptyState({
  title,
  description,
  action,
  icon,
  className = "",
}: EmptyStateProps) {
  const cls = ["ds-empty", className].filter(Boolean).join(" ");

  return (
    <div className={cls}>
      {icon ? <div className="ds-empty__icon">{icon}</div> : null}
      <div className="ds-empty__title">{title}</div>
      {description ? <div className="ds-empty__desc">{description}</div> : null}
      {action ? <div className="ds-empty__action">{action}</div> : null}
    </div>
  );
}
