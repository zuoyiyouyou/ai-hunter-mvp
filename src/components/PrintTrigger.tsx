"use client";

// AI Hunter · 打印触发按钮 (2026-12-15)
//
// 打印页是服务端组件, 浏览器打印对话框只能在客户端触发。

export function PrintTrigger() {
  return (
    <button
      type="button"
      className="ds-btn ds-btn--primary ds-btn--md no-print"
      onClick={() => window.print()}
    >
      打印 / 存为 PDF
    </button>
  );
}
