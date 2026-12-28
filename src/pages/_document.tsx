// AI Hunter · v0.8.32 hotfix (D-33 铁律)
// Next 14.2.35 app router 项目 + 无 src/pages/_document → build 阶段
// prerender 默认 /_error /404 /500 报 `<Html> should not be imported outside of pages/_document`
//
// 修法: 加一个空 pages/_document, 让 next.js 14 prerender 默认 error 页
// 走 pages router 路径时不报错。这是 next 14 app router 项目跟旧 pages router
// 残留 prerender 流程兼容的官方推荐兜底。
//
// 注意: 这里只兜底 next 14 内部的 prerender 流程, 实际 app router 业务仍然走
// src/app/layout.tsx 跟 src/app/*/layout.tsx, 不会被这个文件覆盖。
import { Html, Head, Main, NextScript } from "next/document";

export default function Document() {
  return (
    <Html lang="zh-CN">
      <Head />
      <body>
        <Main />
        <NextScript />
      </body>
    </Html>
  );
}
