// 设计系统卡片: 提供统一的容器表面、头部分区与内容区, 解决"卡片样式各写各的"问题。
// 结构: <Card><CardHeader/><CardBody/></Card>
// 只有 CardBody 带内边距; Card 的 padded=false 会给根节点加 ds-card--flush, 去掉内容区内边距。
// 服务端组件: 无内部状态。

import type { HTMLAttributes, ReactNode } from "react";

export type CardProps = {
  children?: ReactNode;
  /** 内容区默认有内边距, 传 false 去掉 */
  padded?: boolean;
  /** 可点击卡片: 悬停时给出可交互反馈 */
  hoverable?: boolean;
} & HTMLAttributes<HTMLDivElement>;

export type CardHeaderProps = {
  title?: ReactNode;
  description?: ReactNode;
  /** 头部右侧的附加内容, 如按钮或链接 */
  extra?: ReactNode;
  className?: string;
  /** 标题标签层级 (默认 h3; 页面主分区需要与其它分区统一为 h2 时传 "h2") */
  titleLevel?: "h2" | "h3";
};

export type CardBodyProps = {
  children?: ReactNode;
  className?: string;
};

export function Card({
  children,
  className = "",
  padded = true,
  hoverable = false,
  ...rest
}: CardProps) {
  const cls = [
    "ds-card",
    padded ? "" : "ds-card--flush",
    hoverable ? "ds-card--hoverable" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={cls} {...rest}>
      {children}
    </div>
  );
}

export function CardHeader({ title, description, extra, className = "", titleLevel = "h3" }: CardHeaderProps) {
  const cls = ["ds-card__hd", className].filter(Boolean).join(" ");
  const TitleTag = titleLevel;

  return (
    <div className={cls}>
      {/* 标题与说明组成左列, extra 靠右 */}
      <div>
        {title ? <TitleTag className="ds-card__title">{title}</TitleTag> : null}
        {/* 同 PageHeader: description 是 ReactNode, 不能用 <p> 限定为行内内容 */}
        {description ? <div className="ds-card__desc">{description}</div> : null}
      </div>
      {extra ? <div className="ds-card__extra">{extra}</div> : null}
    </div>
  );
}

export function CardBody({ children, className = "" }: CardBodyProps) {
  const cls = ["ds-card__bd", className].filter(Boolean).join(" ");

  return <div className={cls}>{children}</div>;
}
