// AI Hunter · 标准化 Button 组件 (兼容层)
// 说明: props 接口保持不变 (variant/size/block/children + 原生 button 属性),
//       底层 class 换成设计系统 ds-btn 系列, 旧页面不用改调用代码。
// variant: primary(主色蓝) / default(白底描边) / danger(红) / ghost(无边框)
// size:    sm / md / lg

import type { ButtonHTMLAttributes, ReactNode } from "react";

export type ButtonVariant = "primary" | "default" | "danger" | "ghost";
export type ButtonSize = "sm" | "md" | "lg";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  block?: boolean;
  children: ReactNode;
}

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary: "ds-btn--primary",
  default: "ds-btn--default",
  danger: "ds-btn--danger",
  ghost: "ds-btn--ghost",
};

const SIZE_CLASS: Record<ButtonSize, string> = {
  sm: "ds-btn--sm",
  md: "",
  lg: "ds-btn--lg",
};

export function Button({
  variant = "default",
  size = "md",
  block = false,
  className = "",
  children,
  ...rest
}: ButtonProps) {
  const cls = [
    "ds-btn",
    SIZE_CLASS[size],
    VARIANT_CLASS[variant],
    block ? "ds-btn--full" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <button className={cls} {...rest}>
      {children}
    </button>
  );
}
