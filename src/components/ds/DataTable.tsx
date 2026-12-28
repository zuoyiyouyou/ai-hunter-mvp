// 设计系统数据表格: 统一表格的滚动容器、吸顶表头、单元格不换行与手机端降级。
//
// 契约:
//   1. 表格外层是独立滚动容器(overflow:auto), 不用 hidden —— hidden 会抢走
//      滚动上下文, 导致 position:sticky 的表头吸不住, 顶部留一段空白。
//   2. 表头 th 必须 position:sticky; top:0。
//   3. 表格设 min-width, 窄屏横向滚动而不是把列挤扁。
//   4. 手机端(≤720px)表格降级为卡片: 每个 td 的 data-label 作为行内字段名。
//      调用方需在每个 td 上写 data-label="列名"。
// 服务端组件: 无内部状态。

import type { ReactNode } from "react";

export type DataTableProps = {
  /** 表头单元格 */
  head: ReactNode;
  /** 表体行 */
  children: ReactNode;
  /** 表格最小宽度, 默认 880px */
  minWidth?: number;
  /** 是否去掉外层卡片边框(表格自带外框时用) */
  flush?: boolean;
  /** 底部信息条, 如"共 N 条" */
  footer?: ReactNode;
  className?: string;
};

export function DataTable({
  head,
  children,
  minWidth = 880,
  flush = false,
  footer,
  className = "",
}: DataTableProps) {
  const cls = ["ds-table", flush ? "ds-table--flush" : "", className]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={cls}>
      <div className="ds-table__scroll">
        <table className="ds-table__table" style={{ minWidth }}>
          <thead>
            <tr>{head}</tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      </div>
      {footer ? <div className="ds-table__footer">{footer}</div> : null}
    </div>
  );
}
