// 设计系统输入框: 统一标签、控件、提示与错误信息的排布顺序, 解决"表单每个页面一套写法"的问题。
// 排布: 标签在上、控件在下、提示或错误在下; 有错误时根节点加 ds-field--error, 控件边框转为危险色。
// className 作用在原生 input 上, 与原生用法一致。
// 服务端组件: 无内部状态, 受控/非受控都由调用方决定。

import type { InputHTMLAttributes, ReactNode } from "react";

export type InputProps = {
  label?: ReactNode;
  /** 错误信息, 优先于 hint 显示 */
  error?: ReactNode;
  /** 控件下方的补充说明 */
  hint?: ReactNode;
} & InputHTMLAttributes<HTMLInputElement>;

export function Input({ label, error, hint, className = "", ...rest }: InputProps) {
  const fieldCls = ["ds-field", error ? "ds-field--error" : ""].filter(Boolean).join(" ");
  const controlCls = ["ds-field__control", className].filter(Boolean).join(" ");

  const content = (
    <>
      {label ? <span className="ds-field__label">{label}</span> : null}
      <input
        className={controlCls}
        aria-invalid={error ? true : undefined}
        {...rest}
      />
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
