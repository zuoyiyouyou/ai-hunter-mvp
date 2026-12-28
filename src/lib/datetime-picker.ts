// AI Hunter · 日期时间输入辅助 (2026-12-24)
//
// 背景 (维护者): 安排面试页的 datetime-local 只有右侧小日历图标能点开选择器,
//   点输入框文字区域只聚焦不弹窗 —— 用户觉得「太隐蔽」。
// 方案: 给 input 挂 onClick, 走 showPicker() 让整块区域都能点开选择器;
//   不支持 showPicker 的浏览器静默降级为原来的聚焦行为, 不报错。

export function openNativePicker(el: HTMLInputElement | null | undefined): void {
  if (!el) return;
  const anyEl = el as HTMLInputElement & { showPicker?: () => void };
  try {
    anyEl.showPicker?.();
  } catch {
    // Safari / 权限不允许 / 非用户手势时会抛错, 退回默认行为即可
  }
}
