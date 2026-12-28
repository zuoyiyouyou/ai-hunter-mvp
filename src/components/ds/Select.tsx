// 设计系统下拉框: 与 Input 共用同一套字段排布(class 名一致), 便于表单内视觉统一。
// 使用原生 select, 不引入任何第三方依赖, 移动端可获得系统原生选择器。
// className 作用在原生 select 上, 与原生用法一致。
// 服务端组件: 无内部状态。

import type { ReactNode, SelectHTMLAttributes } from "react";

export type SelectOption = {
  value: string;
  label: string;
};

export type SelectProps = {
  label?: ReactNode;
  /** 错误信息, 优先于 hint 显示 */
  error?: ReactNode;
  /** 控件下方的补充说明 */
  hint?: ReactNode;
  options: SelectOption[];
} & SelectHTMLAttributes<HTMLSelectElement>;

export function Select({
  label,
  error,
  hint,
  options,
  className = "",
  ...rest
}: SelectProps) {
  const fieldCls = ["ds-field", error ? "ds-field--error" : ""].filter(Boolean).join(" ");
  const controlCls = ["ds-field__control", className].filter(Boolean).join(" ");

  const content = (
    <>
      {label ? <span className="ds-field__label">{label}</span> : null}
      <select
        className={controlCls}
        aria-invalid={error ? true : undefined}
        {...rest}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      {error ? (
        <span className="ds-field__error">{error}</span>
      ) : hint ? (
        <span className="ds-field__hint">{hint}</span>
      ) : null}
    </>
  );

  // 有标签时用 label 包住控件, 无需额外生成 id 也能建立关联。
  if (label) {
    return <label className={fieldCls}>{content}</label>;
  }
  return <div className={fieldCls}>{content}</div>;
}
