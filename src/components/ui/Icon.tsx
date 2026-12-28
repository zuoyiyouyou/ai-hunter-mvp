// AI Hunter · 统一 SVG 图标库 (v0.9.0 P2 整改)
// 规则: 全项目唯一图标来源, 禁止 emoji 作功能图标
// 风格: 24x24 viewBox, 1.8px 统一描边, currentColor, 圆角线帽
// 尺寸: 16 (行内) / 20 (按钮内) / 24 (独立图标)

import React from "react";

export type IconName =
  | "search"
  | "chat"
  | "pin"
  | "money"
  | "building"
  | "check-circle"
  | "alert"
  | "bell"
  | "inbox"
  | "calendar"
  | "sync"
  | "celebrate"
  | "user"
  | "chart"
  | "robot"
  | "target"
  | "memo"
  | "send"
  | "file"
  | "key"
  | "lock"
  | "globe"
  | "clipboard"
  | "download"
  | "eye"
  | "bulb"
  | "sparkles"
  | "x-circle"
  | "rocket"
  | "flame"
  | "zap"
  | "plus"
  | "edit"
  | "trash"
  | "filter"
  | "chevron-down"
  | "chevron-right"
  | "refresh"
  | "link"
  | "external"
  | "folder"
  | "more"
  | "close";

const PATHS: Record<IconName, React.ReactNode> = {
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </>
  ),
  chat: (
    <path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5c-1.5 0-3-.4-4.2-1.1L3 20l1.1-5.3A8.5 8.5 0 1 1 21 11.5Z" />
  ),
  pin: (
    <>
      <path d="M12 21s-7-5.3-7-11a7 7 0 0 1 14 0c0 5.7-7 11-7 11Z" />
      <circle cx="12" cy="10" r="2.5" />
    </>
  ),
  money: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M15 9.5c-.6-1-1.7-1.5-3-1.5-1.8 0-3 .9-3 2.2 0 2.9 6 1.5 6 4.4 0 1.3-1.2 2.2-3 2.2-1.3 0-2.4-.5-3-1.5" />
      <path d="M12 6.5v11" />
    </>
  ),
  building: (
    <>
      <rect x="5" y="3" width="14" height="18" rx="1.5" />
      <path d="M9 7h2M13 7h2M9 11h2M13 11h2M9 15h2M13 15h2" />
      <path d="M10 21v-3h4v3" />
    </>
  ),
  "check-circle": (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m8.5 12.2 2.4 2.4 4.6-4.8" />
    </>
  ),
  alert: (
    <>
      <path d="M12 3.5 21 19.5H3L12 3.5Z" />
      <path d="M12 10v4" />
      <path d="M12 16.8v.2" />
    </>
  ),
  bell: (
    <>
      <path d="M18 9.5a6 6 0 1 0-12 0c0 5-2 6-2 6h16s-2-1-2-6" />
      <path d="M10 19.5a2.2 2.2 0 0 0 4 0" />
    </>
  ),
  inbox: (
    <>
      <path d="M3 13.5 5.2 5.4A1.5 1.5 0 0 1 6.6 4.3h10.8a1.5 1.5 0 0 1 1.4 1.1L21 13.5" />
      <path d="M3 13.5V18a1.5 1.5 0 0 0 1.5 1.5h15A1.5 1.5 0 0 0 21 18v-4.5h-5.2a3.8 3.8 0 0 1-7.6 0H3Z" />
    </>
  ),
  calendar: (
    <>
      <rect x="4" y="5.5" width="16" height="15" rx="1.5" />
      <path d="M8 3.5v4M16 3.5v4M4 10.5h16" />
    </>
  ),
  sync: (
    <>
      <path d="M20 12a8 8 0 0 1-14.2 5M4 12a8 8 0 0 1 14.2-5" />
      <path d="M18.5 3.5v3.7h-3.7M5.5 20.5v-3.7h3.7" />
    </>
  ),
  celebrate: (
    <>
      <path d="M5.5 15.5 4 21l5.5-1.5L5.5 15.5Z" />
      <path d="m9 15 7.5-7.5" />
      <path d="M14 4.5c.8 1.5 2 2.5 3.5 3M18 8c1.2.8 2 1.4 2.5 2M12 8c.8-1.2 1.4-2 2-2.5" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8.5" r="3.8" />
      <path d="M4.5 20.5a7.5 7.5 0 0 1 15 0" />
    </>
  ),
  chart: (
    <>
      <path d="M4 4v15.5A1.5 1.5 0 0 0 5.5 21H21" />
      <path d="M8.5 15.5v-4M12.5 15.5V8M16.5 15.5v-6.5" />
    </>
  ),
  robot: (
    <>
      <rect x="5" y="8.5" width="14" height="10" rx="2" />
      <path d="M12 8.5V5M12 5a1.3 1.3 0 1 0-.1 0" />
      <path d="M9.5 13h.2M14.5 13h.2" />
      <path d="M2.5 12.5v3M21.5 12.5v3" />
    </>
  ),
  target: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="4.8" />
      <circle cx="12" cy="12" r="1.2" />
    </>
  ),
  memo: (
    <>
      <path d="M14.5 3.5H6.5A1.5 1.5 0 0 0 5 5v14a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19V8l-4.5-4.5Z" />
      <path d="M14 3.5V8.5H19" />
      <path d="M8.5 12.5h7M8.5 16h5" />
    </>
  ),
  send: (
    <path d="M20.5 3.5 10 14M20.5 3.5 14 20.5l-4-6.5-6.5-4 17-6.5Z" />
  ),
  file: (
    <>
      <path d="M14.5 3.5H6.5A1.5 1.5 0 0 0 5 5v14a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19V8l-4.5-4.5Z" />
      <path d="M14 3.5V8.5H19" />
    </>
  ),
  key: (
    <>
      <circle cx="8.5" cy="14.5" r="4.5" />
      <path d="m11.8 11.2 8.2-8.2M17 6.5l2.5 2.5M14 9.5l2 2" />
    </>
  ),
  lock: (
    <>
      <rect x="5.5" y="10.5" width="13" height="9.5" rx="1.5" />
      <path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17M12 3.5c2.5 2.3 3.8 5.2 3.8 8.5s-1.3 6.2-3.8 8.5c-2.5-2.3-3.8-5.2-3.8-8.5s1.3-6.2 3.8-8.5Z" />
    </>
  ),
  clipboard: (
    <>
      <rect x="5.5" y="5" width="13" height="16" rx="1.5" />
      <path d="M9 5a3 3 0 0 1 6 0" />
      <path d="M9 3.5h6V6H9z" />
    </>
  ),
  download: (
    <>
      <path d="M12 4v10.5M12 14.5 7.5 10M12 14.5 16.5 10" />
      <path d="M4.5 19.5h15" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 12S6 5.8 12 5.8 21.5 12 21.5 12 18 18.2 12 18.2 2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="2.8" />
    </>
  ),
  bulb: (
    <>
      <path d="M9.5 18h5M10.5 20.8h3" />
      <path d="M12 3.5a5.5 5.5 0 0 1 3.3 9.9c-.7.5-1 1.2-1 2v.6h-4.6v-.6c0-.8-.3-1.5-1-2A5.5 5.5 0 0 1 12 3.5Z" />
    </>
  ),
  sparkles: (
    <>
      <path d="M12 4.5 13.6 9 18 10.5 13.6 12 12 16.5 10.4 12 6 10.5 10.4 9 12 4.5Z" />
      <path d="M18.5 15.5l.8 1.7 1.7.8-1.7.8-.8 1.7-.8-1.7-1.7-.8 1.7-.8.8-1.7Z" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6 6 18" />,
  "x-circle": (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m9.2 9.2 5.6 5.6M14.8 9.2l-5.6 5.6" />
    </>
  ),
  rocket: (
    <>
      <path d="M12 3.5c3 2.2 4.5 5.2 4.5 8.5l-2 4h-5l-2-4c0-3.3 1.5-6.3 4.5-8.5Z" />
      <circle cx="12" cy="10" r="1.8" />
      <path d="M9.5 16.5 7 21l3-1 3 1-2.5-4.5M14.5 16.5 17 21l-3-1" />
    </>
  ),
  flame: (
    <path d="M12 21c3.6 0 6-2.3 6-5.6 0-4-3.2-5.9-3.2-9.4-2 1.4-2.6 3-2.6 4.6 0 1.3-1 2-1.7 1.2-.6-.7-.9-1.7-.9-2.8C8 10.6 6 12.8 6 15.4 6 18.7 8.4 21 12 21Z" />
  ),
  zap: <path d="M13.5 3.5 5.5 13.5h5l-.5 7 8-10h-5l.5-7Z" />,
  plus: <path d="M12 5v14M5 12h14" />,
  edit: (
    <>
      <path d="M4.5 19.5h4L19 9a2.1 2.1 0 0 0-3-3L5.5 16.5l-1 3Z" />
      <path d="m14.5 7 2.5 2.5" />
    </>
  ),
  trash: (
    <>
      <path d="M4.5 6.5h15M9.5 6.5V4.8A1.3 1.3 0 0 1 10.8 3.5h2.4a1.3 1.3 0 0 1 1.3 1.3v1.7" />
      <path d="M6.5 6.5 7.4 20a1.5 1.5 0 0 0 1.5 1.4h6.2a1.5 1.5 0 0 0 1.5-1.4l.9-13.5" />
      <path d="M10.5 10.5v6.5M13.5 10.5v6.5" />
    </>
  ),
  filter: <path d="M4 5.5h16l-6.2 7.2v5.8l-3.6 2v-7.8L4 5.5Z" />,
  "chevron-down": <path d="m6.5 9.5 5.5 5.5 5.5-5.5" />,
  "chevron-right": <path d="m9.5 6.5 5.5 5.5-5.5 5.5" />,
  refresh: (
    <>
      <path d="M20 12a8 8 0 1 1-2.3-5.6" />
      <path d="M20 4v4h-4" />
    </>
  ),
  link: (
    <>
      <path d="M10.5 13.5a4 4 0 0 0 5.7 0l2.6-2.6a4 4 0 0 0-5.7-5.7l-1.4 1.4" />
      <path d="M13.5 10.5a4 4 0 0 0-5.7 0l-2.6 2.6a4 4 0 0 0 5.7 5.7l1.4-1.4" />
    </>
  ),
  external: (
    <>
      <path d="M14 4.5h5.5V10" />
      <path d="M19.5 4.5 11 13" />
      <path d="M18 14v5.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 19.5v-11A1.5 1.5 0 0 1 5.5 7H11" />
    </>
  ),
  folder: (
    <path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h4l2 2.5h8a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 19 19.5H5A1.5 1.5 0 0 1 3.5 18V7.5Z" />
  ),
  more: (
    <>
      <circle cx="6" cy="12" r="1.4" />
      <circle cx="12" cy="12" r="1.4" />
      <circle cx="18" cy="12" r="1.4" />
    </>
  ),
};

export function Icon({
  name,
  size = 16,
  className,
  style,
  title,
}: {
  name: IconName;
  size?: 16 | 20 | 24 | number;
  className?: string;
  style?: React.CSSProperties;
  title?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={["uim-icon", className].filter(Boolean).join(" ")}
      style={style}
      role={title ? "img" : "presentation"}
      aria-hidden={title ? undefined : true}
      aria-label={title}
    >
      {PATHS[name]}
    </svg>
  );
}
