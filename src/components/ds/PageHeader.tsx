// 设计系统页头: 统一每个页面顶部的标题、说明、面包屑与操作区位置。
// 面包屑在最上一行, 标题与描述在左, 操作区在右, 头部建议用网格布局让右列上下对齐。
// 服务端组件: 无内部状态。

import type { ReactNode } from "react";

export type PageHeaderProps = {
  title: ReactNode;
  description?: ReactNode;
  /** 页面级主操作, 如"新建""导出" */
  actions?: ReactNode;
  /** 面包屑, 传 ReactNode */
  breadcrumb?: ReactNode;
  className?: string;
};

export function PageHeader({
  title,
  description,
  actions,
  breadcrumb,
  className = "",
}: PageHeaderProps) {
  const cls = ["ds-pagehead", className].filter(Boolean).join(" ");

  return (
    <header className={cls}>
      {/* 面包屑、标题、说明组成左列, 操作区靠右 */}
      <div>
        {breadcrumb ? <div className="ds-pagehead__crumb">{breadcrumb}</div> : null}
        <h1 className="ds-pagehead__title">{title}</h1>
        {/* 用 <div> 而不是 <p>: description 的契约是 ReactNode,
            调用方可能传块级元素(如 <div className="ai-report__meta">),
            <p> 里塞块级元素是非法嵌套 —— 浏览器会自动闭合 <p>,
            DOM 结构与 React 预期不一致 ⇒ hydration 不匹配(React #418)。 */}
        {description ? <div className="ds-pagehead__desc">{description}</div> : null}
      </div>
      {actions ? <div className="ds-pagehead__actions">{actions}</div> : null}
    </header>
  );
}
