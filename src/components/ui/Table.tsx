// AI Hunter · 统一表格组件 (兼容层)
// 说明: props 接口保持不变 (columns / rows / rowKey / sort / onRowClick / 空态),
//       底层换成设计系统 DataTable: 吸顶表头 + 手机端降级成卡片 + 统一间距。
// 服务端/客户端组件均可用 (无 hooks)。

import type { ReactNode } from "react";

import { DataTable } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import EmptyState from "./EmptyState";

export interface TableColumn<T> {
  /** 列 key (排序用, 唯一) */
  key: string;
  /** 表头文案 */
  title: ReactNode;
  /** 单元格渲染 */
  render: (row: T, index: number) => ReactNode;
  /** 列宽 (CSS 值, 可选) */
  width?: string;
  /** 是否可排序 (为 true 时表头可点击, 配合 sortKey/onSort) */
  sortable?: boolean;
  /** 对齐 */
  align?: "left" | "center" | "right";
}

interface TableProps<T> {
  columns: TableColumn<T>[];
  rows: T[];
  /** 行唯一 key */
  rowKey: (row: T) => string;
  /** 当前排序列/方向 (受控) */
  sortKey?: string;
  sortDir?: "asc" | "desc";
  onSort?: (key: string) => void;
  onRowClick?: (row: T) => void;
  /** 空状态文案 (传了则在 rows 为空时渲染 EmptyState) */
  emptyTitle?: string;
  emptyHint?: string;
}

export default function Table<T>({
  columns,
  rows,
  rowKey,
  sortKey,
  sortDir,
  onSort,
  onRowClick,
  emptyTitle,
  emptyHint,
}: TableProps<T>) {
  if (rows.length === 0 && emptyTitle) {
    return <EmptyState title={emptyTitle} hint={emptyHint} />;
  }

  // 手机端降级成卡片时, td 的 data-label 当字段名用
  const labelOf = (col: TableColumn<T>) =>
    typeof col.title === "string" ? col.title : col.key;

  return (
    <DataTable
      head={
        <>
          {columns.map((col) => {
            const active = sortKey === col.key;
            return (
              <th
                key={col.key}
                className="uim-tbl-th"
                style={{
                  textAlign: col.align || "left",
                  width: col.width,
                  cursor: col.sortable && onSort ? "pointer" : "default",
                }}
                onClick={col.sortable && onSort ? () => onSort(col.key) : undefined}
              >
                {col.title}
                {col.sortable && (
                  <span
                    className="uim-tbl-sorticon"
                    style={{
                      color: active ? "var(--ds-accent-ink)" : "var(--ds-text-4)",
                      transform: active && sortDir === "asc" ? "rotate(180deg)" : "none",
                    }}
                  >
                    <Icon name="chevron-down" size={12} />
                  </span>
                )}
              </th>
            );
          })}
        </>
      }
    >
      {rows.map((row, i) => (
        <tr
          key={rowKey(row)}
          onClick={onRowClick ? () => onRowClick(row) : undefined}
          style={{ cursor: onRowClick ? "pointer" : "default" }}
        >
          {columns.map((col) => (
            <td key={col.key} data-label={labelOf(col)} style={{ textAlign: col.align || "left" }}>
              {col.render(row, i)}
            </td>
          ))}
        </tr>
      ))}
    </DataTable>
  );
}
