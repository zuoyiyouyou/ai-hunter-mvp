// 设计系统骨架屏: 数据加载期间占位, 避免页面出现空白跳动。
// 微光动画写在同目录 ds.css 里, 这里只负责输出 class 与可选的宽高。
// 服务端组件: 无内部状态。

import type { CSSProperties } from "react";

import "./ds.css";

export type SkeletonVariant = "text" | "title" | "block" | "avatar" | "circle";

export type SkeletonProps = {
  variant?: SkeletonVariant;
  width?: number | string;
  height?: number | string;
  style?: CSSProperties;
  className?: string;
};

export function Skeleton({
  variant = "text",
  width,
  height,
  style,
  className = "",
}: SkeletonProps) {
  const cls = ["ds-skel", `ds-skel--${variant}`, className].filter(Boolean).join(" ");

  return (
    <span
      className={cls}
      aria-hidden="true"
      style={{ width, height, ...style }}
    />
  );
}
