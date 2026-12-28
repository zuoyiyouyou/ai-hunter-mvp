// 设计系统字段: 标签 + 控件 + 说明 + 错误, 四段固定顺序与间距。
// 服务端组件: 无内部状态。
//
// 无障碍: 与 ds/Input 同法, 只有一个可标注控件时根节点用 <label> 包住标签与控件,
// 点标签可聚焦控件、读屏也能关联。children 里若含按钮 / 嵌套 label / 多个控件
// (按钮组、文件上传 label、带操作按钮的复合字段), 则保守保留 <div> 根节点:
// label 的标注控件是第一个可标注后代, 包起来会让点标签误触发第一个按钮, 或产生嵌套 label。

import { Fragment, isValidElement, type ReactNode } from "react";
import { Button } from "./Button";
import { Input } from "./Input";
import { Select } from "./Select";

export type FieldProps = {
  label: ReactNode;
  /** 控件本体 */
  children: ReactNode;
  /** 控件下方的辅助说明 */
  hint?: ReactNode;
  /** 错误文案, 传了就把整组切成错误态 */
  error?: ReactNode;
  /** 标签右侧的补充说明, 如"选填" */
  aside?: ReactNode;
  /** 整组占满一行 */
  full?: boolean;
  /** 必填: 标签后显示红色星号 */
  required?: boolean;
  className?: string;
};

type WrapScan = { controls: number; unsafe: boolean };

// 递归检查 children 是否适合被根 <label> 包裹: 必须恰好一个可标注控件,
// 且没有会被标签点击误触发的按钮或嵌套 label。
function scanChildren(node: ReactNode, state: WrapScan): void {
  if (node == null || typeof node === "boolean") return;
  if (typeof node === "string" || typeof node === "number" || typeof node === "bigint") return;
  if (Array.isArray(node)) {
    for (const child of node) scanChildren(child, state);
    return;
  }
  if (!isValidElement(node)) return;

  const props = node.props as { children?: ReactNode } & Record<string, unknown>;
  const type = node.type;

  if (type === Input) {
    // Input 传了 label 会自己渲染 <label>, 再套一层就成嵌套 label
    if (props.label) state.unsafe = true;
    if (props.type !== "hidden") state.controls += 1;
    return;
  }
  if (type === Select) {
    if (props.label) state.unsafe = true;
    state.controls += 1;
    return;
  }
  if (type === Button) {
    // button 本身是可标注元素: 放进 label 会抢走标注控件或被标签点击触发
    state.unsafe = true;
    return;
  }
  if (type === Fragment) {
    scanChildren(props.children, state);
    return;
  }
  if (typeof type === "string") {
    switch (type) {
      case "button":
      case "label":
      case "meter":
      case "output":
      case "progress":
        state.unsafe = true;
        return;
      case "input": {
        const inputType = typeof props.type === "string" ? props.type : "text";
        if (inputType === "hidden") return;
        if (
          inputType === "button" ||
          inputType === "submit" ||
          inputType === "reset" ||
          inputType === "image"
        ) {
          state.unsafe = true;
          return;
        }
        state.controls += 1;
        return;
      }
      case "select":
      case "textarea":
        state.controls += 1;
        return;
      default:
        scanChildren(props.children, state);
        return;
    }
  }
  // 无法确认渲染结果的组件 (Icon / Tag / Link / Image 等) 一律保守回退 div,
  // 避免其内部渲染出按钮或控件时被 label 误触发。
  state.unsafe = true;
}

function canWrapInLabel(children: ReactNode): boolean {
  const state: WrapScan = { controls: 0, unsafe: false };
  scanChildren(children, state);
  return !state.unsafe && state.controls === 1;
}

export function Field({
  label,
  children,
  hint,
  error,
  aside,
  full = false,
  required = false,
  className = "",
}: FieldProps) {
  const cls = [
    "ds-field",
    error ? "ds-field--error" : "",
    full ? "ds-field--full" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  const content = (
    <>
      <span className="ds-field__label">
        {label}
        {required ? <span className="ds-field__req" aria-hidden="true">*</span> : null}
        {aside ? <span className="ds-field__aside">{aside}</span> : null}
      </span>
      <div className="ds-field__control">{children}</div>
      {error ? <div className="ds-field__error">{error}</div> : null}
      {!error && hint ? <div className="ds-field__hint">{hint}</div> : null}
    </>
  );

  // 有单一可标注控件时用 label 包住控件, 无需额外生成 id 也能建立关联。
  if (canWrapInLabel(children)) {
    return <label className={cls}>{content}</label>;
  }
  return <div className={cls}>{content}</div>;
}
