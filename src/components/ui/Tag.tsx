// AI Hunter · 5 色 Tag 组件 (兼容层)
// 说明: 这是旧页面的兼容入口, props 接口保持不变 (color: blue/orange/red/green/gray),
//       底层取值换成设计系统语义色 token, 旧页面不用改调用代码。
// 语义映射 (旧色相 → 设计系统语义色):
//   blue  = 强调 (蓝)
//   orange= 警示 (琥珀)
//   red   = 危险 (红)
//   green = 成功 (绿)
//   gray  = 信息 (青)

import type { ReactNode } from "react";

export type TagColor = "blue" | "orange" | "red" | "green" | "gray";
export type TagSize = "sm" | "md";

const TONE_CLASS: Record<TagColor, string> = {
  blue: "ds-tag--accent",
  orange: "ds-tag--warn",
  red: "ds-tag--danger",
  green: "ds-tag--ok",
  gray: "ds-tag--info",
};

interface TagProps {
  color?: TagColor;
  size?: TagSize;
  children: ReactNode;
  className?: string;
  title?: string;
  onClick?: () => void;
}

export function Tag({
  color = "gray",
  size = "md",
  children,
  className = "",
  title,
  onClick,
}: TagProps) {
  const cls = [
    "ds-tag",
    TONE_CLASS[color],
    size === "sm" ? "ds-tag--sm" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  if (onClick) {
    return (
      <button type="button" className={`${cls} cmp-tag-btn`} onClick={onClick} title={title}>
        {children}
      </button>
    );
  }
  return (
    <span className={cls} title={title}>
      {children}
    </span>
  );
}

// 便利预设 — 业务 stage 颜色
export const STAGE_TAG_COLOR: Record<string, TagColor> = {
  sourced: "gray",      // 已寻访
  recommended: "blue",  // 已推荐
  screened: "blue",     // 已沟通
  interview: "blue",    // 面试中
  offered: "orange",    // Offer 阶段
  hired: "green",       // 已入职
  rejected: "red",      // 已拒
  archived: "gray",     // 归档
  active: "green",      // 活跃
  paused: "gray",       // 暂停
  closed: "gray",       // 关闭
};

// 便利预设 — project status 颜色
export const PROJECT_STATUS_TAG_COLOR: Record<string, TagColor> = {
  active: "green",
  paused: "orange",
  closed: "gray",
  archived: "gray",
};

// 便利预设 — 风险等级颜色
export const RISK_TAG_COLOR: Record<string, TagColor> = {
  high: "red",
  medium: "orange",
  low: "green",
  none: "gray",
};
