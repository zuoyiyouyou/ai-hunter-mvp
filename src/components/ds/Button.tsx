// 设计系统按钮: 统一全站按钮的视觉层级、尺寸与加载态, 替代各页面散落的原生 button 样式。
// 组件只负责输出约定的 class 名, 颜色/圆角/高度全部由 design-system.css 里的 --ds-* 变量决定。
// 服务端组件: 不持有内部状态, 事件处理由调用方透传。

import type { ButtonHTMLAttributes, ReactNode } from "react";

export type ButtonVariant = "primary" | "default" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

export type ButtonProps = {
  /** 视觉层级: primary=主操作, default=次操作, ghost=无边框, danger=破坏性操作 */
  variant?: ButtonVariant;
  /** 尺寸: sm=表格行内, md=常规, lg=页面主行动 */
  size?: ButtonSize;
  /** 文字左侧的图标, 传项目内 Icon 组件的实例即可 */
  icon?: ReactNode;
  /** 加载中: 按钮禁用并只显示旋转指示, 不显示文字 */
  loading?: boolean;
  /** 占满父容器宽度 */
  fullWidth?: boolean;
} & ButtonHTMLAttributes<HTMLButtonElement>;

export function Button({
  variant = "default",
  size = "md",
  icon,
  loading = false,
  fullWidth = false,
  className = "",
  children,
  disabled,
  type = "button",
  ...rest
}: ButtonProps) {
  const cls = [
    "ds-btn",
    `ds-btn--${variant}`,
    `ds-btn--${size}`,
    fullWidth ? "ds-btn--full" : "",
    loading ? "ds-btn--loading" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <button
      type={type}
      className={cls}
      disabled={disabled || loading}
      aria-busy={loading ? true : undefined}
      {...rest}
    >
      {loading ? (
        <span className="ds-spinner" aria-hidden="true" />
      ) : icon ? (
        <span className="ds-btn__icon">{icon}</span>
      ) : null}
      {loading ? null : children}
    </button>
  );
}

export default Button;
