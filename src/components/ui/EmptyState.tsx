// AI Hunter · 统一空状态组件 (兼容层)
// 说明: props 接口保持不变 (title / hint / icon / action),
//       视觉换成设计系统 ds-empty 系列, 线性 SVG 图标取自统一图标库。
// icon: box(默认, 收纳箱) / search(搜索) / error(错误)

import type { ReactNode } from "react";

import { Icon, type IconName } from "@/components/ui/Icon";

type EmptyIcon = "box" | "search" | "error";

const ICON_NAME: Record<EmptyIcon, IconName> = {
  box: "inbox",
  search: "search",
  error: "x-circle",
};

interface EmptyStateProps {
  title: string;
  hint?: string;
  icon?: EmptyIcon;
  /** 操作区 (按钮等) */
  action?: ReactNode;
}

export default function EmptyState({ title, hint, icon = "box", action }: EmptyStateProps) {
  return (
    <div className="ds-empty" role="status">
      <div className="ds-empty__icon">
        <Icon name={ICON_NAME[icon]} size={24} />
      </div>
      <div className="ds-empty__title">{title}</div>
      {hint && <div className="ds-empty__desc">{hint}</div>}
      {action && <div className="ds-empty__action">{action}</div>}
    </div>
  );
}
