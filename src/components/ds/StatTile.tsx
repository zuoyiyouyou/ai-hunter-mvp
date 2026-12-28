// 设计系统指标块: 展示单个关键数字, 解决"每个页面统计卡片长得都不一样"的问题。
// 视觉上保持克制: 数字大而重, 不用彩色底; 只有 accent 的那一个用强调色。
// 服务端组件: 无内部状态。

import type { ReactNode } from "react";

export type StatTone = "neutral" | "ok" | "warn" | "danger" | "info";

export type StatTileProps = {
  /** 指标名称 */
  label: ReactNode;
  /** 指标数值 */
  value: ReactNode;
  /** 数值下方的补充说明, 如同比、环比 */
  hint?: ReactNode;
  /** 语义色, 只影响数值与说明文字, 不影响底色 */
  tone?: StatTone;
  /** 数字用强调色, 全页建议只给一个 */
  accent?: boolean;
  className?: string;
};

export function StatTile({
  label,
  value,
  hint,
  tone = "neutral",
  accent = false,
  className = "",
}: StatTileProps) {
  // 值为 0 时不该报警: "失败 0" 用红色是噪音, 会让人以为出了问题。
  // 只在有实际数量时才用警示/危险色。
  const isZero = value === 0 || value === "0";
  const effTone = isZero && (tone === "warn" || tone === "danger") ? "neutral" : tone;

  const cls = [
    "ds-stat",
    `ds-stat--${effTone}`,
    accent ? "ds-stat--accent" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={cls}>
      <div className="ds-stat__label">{label}</div>
      <div className="ds-stat__value">{value}</div>
      {hint ? <div className="ds-stat__hint">{hint}</div> : null}
    </div>
  );
}
