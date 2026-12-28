// 设计系统分区: 用于页面内的内容分区, 标题层级低于 PageHeader, 不带外框。
// 结构约定: 标题与描述在左, extra 与 actions 在右, 头部建议用网格布局让右列上下对齐。
// 服务端组件: 无内部状态。

import type { ReactNode } from "react";

export type SectionProps = {
  children?: ReactNode;
  title?: ReactNode;
  description?: ReactNode;
  /** 标题右侧的轻量附加内容, 如数量徽标 */
  extra?: ReactNode;
  /** 头部右侧的操作区, 如按钮组 */
  actions?: ReactNode;
  className?: string;
  /** 锚点 id (外部/Agent 可直接跳转定位到该分区) */
  id?: string;
  /** 无障碍名称 (屏幕阅读器/Agent 识别分区用途) */
  ariaLabel?: string;
};

export function Section({
  children,
  title,
  description,
  extra,
  actions,
  className = "",
  id,
  ariaLabel,
}: SectionProps) {
  const cls = ["ds-section", className].filter(Boolean).join(" ");
  const hasHeader = Boolean(title || description || extra || actions);

  return (
    <section id={id} aria-label={ariaLabel} className={cls}>
      {hasHeader ? (
        <div className="ds-section__hd">
          {/* 标题与说明组成左列, 操作区靠右 */}
          <div>
            {title ? <h2 className="ds-section__title">{title}</h2> : null}
            {/* 同 PageHeader: description 是 ReactNode, 不能用 <p> 限定为行内内容 */}
            {description ? <div className="ds-section__desc">{description}</div> : null}
          </div>
          {extra || actions ? (
            <div className="ds-section__actions">
              {extra}
              {actions}
            </div>
          ) : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}
