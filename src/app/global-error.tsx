"use client";

// AI Hunter · 全局错误页 (global-error)
// next 的全局 500 兜底: 覆盖默认 500 页面, 与 not-found / error 组成三件套,
// 保证生产构建的 prerender 阶段能跑通。
// 这里自己渲染 html / body (global-error 会替换根布局),
// 所以自带设计系统样式, 保证 token 与组件类可用。
// 界面上只给终端用户看友好提示, 不暴露任何技术实现细节。

import "./design-system.css";
import "./pages/settings.css";
import { Icon } from "@/components/ui/Icon";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="zh-CN" className="ge-root">
      <body className="ge-body">
        <div className="ds-card ge-card">
          <div className="ds-empty">
            <div className="ds-empty__icon">
              <Icon name="alert" size={24} />
            </div>
            <div className="ds-empty__title">出现了一点小问题</div>
            <div className="ds-empty__desc">
              页面加载时遇到了意外错误，工程师已收到通知。可以重试，或返回首页继续操作。
            </div>
            <div className="ds-empty__action">
              <div className="ge-actions">
                <button
                  type="button"
                  onClick={() => reset()}
                  className="ds-btn ds-btn--primary ds-btn--md"
                >
                  重试
                </button>
                <a href="/" className="ds-btn ds-btn--default ds-btn--md">
                  返回首页
                </a>
              </div>
            </div>
          </div>
          {error?.digest ? (
            <div className="ge-digest">
              错误 ID: {error.digest}
            </div>
          ) : null}
        </div>
      </body>
    </html>
  );
}
