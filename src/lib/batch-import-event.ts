// AI Hunter · 单份录入卡片 → 批量导入卡片 的跨组件转交 (2026-12-18)
//
// 起因 (维护者): 「批量录入简历入口太隐蔽, 太难找, 而且试了, 不能多份录入」。
// 单份录入卡片的拖拽区 / 选文件只取第一份 (files[0]) —— 用户把多份简历拖到单份卡片,
// 剩下的会被静默丢掉, 看起来就是"不能多份录入"。
//
// 现在单份卡片一旦收到多份文件, 不再自己硬吃, 直接把文件转交给同页的批量导入卡片
// (批量导入组件监听这个事件, 自动展开并上传)。

export const BATCH_IMPORT_EVENT = "aihunter:batch-import-files";

export function dispatchBatchImport(files: File[]): void {
  if (typeof window === "undefined" || !files || files.length === 0) return;
  window.dispatchEvent(new CustomEvent(BATCH_IMPORT_EVENT, { detail: { files } }));
}
