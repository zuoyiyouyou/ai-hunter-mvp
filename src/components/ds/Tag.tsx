// 设计系统标签: 统一状态/分类标签的形态, 全部为"浅底 + 深字", 保证小字也清晰可读。
// accent 用强调色浅底 + 强调色深字, 用于需要被看见的关键状态。
// 服务端组件: 无内部状态。

import type { ReactNode } from "react";

export type TagTone = "neutral" | "accent" | "ok" | "warn" | "danger" | "info";
export type TagSize = "sm" | "md";

export type TagProps = {
  tone?: TagTone;
  size?: TagSize;
  children?: ReactNode;
  className?: string;
  title?: string;
};

export function Tag({
  tone = "neutral",
  size = "md",
  children,
  className = "",
  title,
}: TagProps) {
  const cls = [
    "ds-tag",
    `ds-tag--${tone}`,
    size === "sm" ? "ds-tag--sm" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <span className={cls} title={title}>
      {children}
    </span>
  );
}
