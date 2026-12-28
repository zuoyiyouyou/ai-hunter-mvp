// 设计系统提示条: 统一页面内的信息 / 警示 / 危险提示。
// 语义色一律"深字 + 浅底"形态, 与蓝色强调色分离。
// 服务端组件: 无内部状态。

import type { ReactNode } from "react";

export type BannerTone = "info" | "warn" | "danger" | "ok" | "accent";

export type BannerProps = {
  tone?: BannerTone;
  title?: ReactNode;
  children?: ReactNode;
  /** 右侧操作区 */
  action?: ReactNode;
  /** 左侧图标节点, 传 <Icon name="alert" size={16} /> */
  icon?: ReactNode;
  className?: string;
};

export function Banner({
  tone = "info",
  title,
  children,
  action,
  icon,
  className = "",
}: BannerProps) {
  const cls = ["ds-banner", `ds-banner--${tone}`, className]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={cls}>
      {icon ? <span className="ds-banner__icon">{icon}</span> : null}
      <div className="ds-banner__body">
        {title ? <div className="ds-banner__title">{title}</div> : null}
        {children ? <div className="ds-banner__text">{children}</div> : null}
      </div>
      {action ? <div className="ds-banner__action">{action}</div> : null}
    </div>
  );
}
