// AI Hunter · 导入简历栏里的两个面板 (批量 / 单份) 共用样式
//
// 2026-12-18 维护者: 「界面不太统一，体验就割裂」——
//   批量面板: 手写 border + <b> 标题 + 蓝底虚线拖拽区 + 链接式「选文件（可多选）」;
//   单份面板: .h-card + <h3> 标题 + 灰底虚线 textarea + 按钮式「选文件」+ 额外一条蓝色提示条。
//   同一栏里两套卡片壳、两套标题、两套拖拽区、两套选文件控件 → 看着像两个系统拼起来。
//   → 统一成这一份样式定义: 同一卡片壳 / 同一标题栏 / 同一蓝色虚线拖拽区 / 同一「选文件」小按钮。
//   (纯 inline style, 不新增 CSS 文件, 不硬编码色值, 全部走 --ds-* token)

import type { CSSProperties } from "react";

/** 卡片外壳: 两个面板完全一致 (白底 + 蓝描边 + 16px 内距) */
export const IMPORT_PANEL_STYLE: CSSProperties = {
  border: "1px solid var(--ds-accent-line)",
  borderRadius: 10,
  background: "var(--ds-surface)",
  padding: 16,
  width: "100%",
  boxSizing: "border-box",
};

/** 面板顶栏: 标题在左, 操作小按钮在右 */
export const IMPORT_PANEL_HEAD_STYLE: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 8,
  marginBottom: 12,
};

/** 面板标题 (两个面板同字号/同字重) */
export const IMPORT_PANEL_TITLE_STYLE: CSSProperties = {
  margin: 0,
  fontSize: 14,
  fontWeight: 700,
  color: "var(--ds-text-1)",
};

/** 顶栏右侧的小按钮 (重置 / 清空列表 / 收起 共用) */
export const IMPORT_PANEL_ACTION_STYLE: CSSProperties = {
  fontSize: 11,
  padding: "4px 10px",
};

/** 拖拽区 / 输入区: 同一淡蓝底 + 蓝色虚线框 + 同一最小高度
 *  (2026-12-18 二改: 单份固定 h/批量 2 行文案 → 切换页签时框高差 ~110px。改成两边都用
 *   flex 列 + minHeight 132 的等高区, 单份 textarea 用 flex:1 填满, 批量文案垂直居中) */
export const IMPORT_DROPZONE_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  justifyContent: "center",
  boxSizing: "border-box",
  minHeight: 132,
  padding: "14px 12px",
  border: "1px dashed var(--ds-accent-line)",
  borderRadius: 8,
  background: "var(--ds-accent-softer)",
  marginBottom: 10,
};

/** 拖拽悬停态 (两个面板共用) */
export const IMPORT_DROPZONE_ACTIVE_STYLE: CSSProperties = {
  border: "1px dashed var(--ds-accent)",
  background: "var(--ds-accent-soft)",
};

/** 「选文件」小按钮 (两个面板同一位置: 拖拽区下方右侧) */
export const IMPORT_FILE_BTN_STYLE: CSSProperties = {
  fontSize: 11,
  cursor: "pointer",
  padding: "4px 10px",
  whiteSpace: "nowrap",
};

/** 拖拽区下方那一行辅助说明 */
export const IMPORT_HELPER_ROW_STYLE: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 8,
  flexWrap: "wrap",
  marginBottom: 10,
};

/** 拖拽区下方那一行辅助说明 (文案也共用: 单份/批量同长度, 换行与高度一致) */
export const IMPORT_HELPER_COPY =
  "支持 PDF 文字版 / Word .docx / HTML / TXT / MD · 每次上传 ≤9MB · 一次最多 20 份 · 多份会合并到批量导入 · 扫描件请用截图 + OCR";

export const IMPORT_HELPER_TEXT_STYLE: CSSProperties = {
  fontSize: 11,
  color: "var(--ds-text-3)",
};

/** 面板底部动作栏: 两个面板同高 (单份: 快速解析/查重 + AI 增强; 批量: 下一步提示),
 *  切换页签时整栏高度不跳。32px = .h-btn 默认高度。 */
export const IMPORT_FOOTER_STYLE: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 6,
  minHeight: 32,
  flexWrap: "wrap",
};
