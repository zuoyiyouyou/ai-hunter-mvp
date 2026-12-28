"use client";

// AI Hunter · 报表导出按钮 (2026-12-28 报表优化项 9 / 12)
//
// 把当前页面主内容区 (#main-content) 里的表格序列化为 CSV 并下载:
//   - 取 thead th 作为表头, tbody td 文本作为数据行; 多张表之间空一行
//   - 带 UTF-8 BOM, Excel 直接打开不乱码
//   - 纯客户端实现: 不新增接口、不复制各报表页的查询口径, 导出的就是屏幕上看到的数据
//
// 使用: 页面 PageHeader 的 actions 里放 <ExportCsvButton filename="项目统计" />

import { useState } from "react";
import { Button } from "@/components/ds";

function csvCell(v: string): string {
  const s = v.replace(/\s+/g, " ").trim();
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function ExportCsvButton({
  filename,
  label = "导出 CSV",
}: {
  filename: string;
  label?: string;
}) {
  const [done, setDone] = useState(false);

  function handleClick() {
    const scope =
      document.querySelector("#main-content") ||
      document.querySelector("main") ||
      document.body;
    const tables = Array.from(scope.querySelectorAll("table"));
    const blocks: string[] = [];
    for (const table of tables) {
      const rows: string[] = [];
      const headCells = Array.from(table.querySelectorAll("thead th")).map((th) =>
        (th.textContent || "").trim(),
      );
      if (headCells.length > 0) rows.push(headCells.map(csvCell).join(","));
      for (const tr of Array.from(table.querySelectorAll("tbody tr"))) {
        const cells = Array.from(tr.querySelectorAll("td")).map((td) =>
          (td.textContent || "").trim(),
        );
        if (cells.length > 0) rows.push(cells.map(csvCell).join(","));
      }
      if (rows.length > 0) blocks.push(rows.join("\n"));
    }
    const csv = "\uFEFF" + blocks.join("\n\n") + "\n";
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename.endsWith(".csv") ? filename : `${filename}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setDone(true);
    window.setTimeout(() => setDone(false), 1500);
  }

  return (
    <Button
      variant="default"
      size="md"
      onClick={handleClick}
      title="把当前页面的表格导出为 CSV 文件"
    >
      {done ? "已导出" : label}
    </Button>
  );
}
