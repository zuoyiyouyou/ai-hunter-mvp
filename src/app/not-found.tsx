"use client";

// AI Hunter · 404 页
// 给终端用户看的友好提示: 不出现任何技术实现细节。

import Link from "next/link";
import { EmptyState } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";

export default function NotFound() {
  return (
    <div className="misc-error-page misc-error-page--panel">
      <div className="misc-error-card">
        <div className="misc-error-card__code">404</div>
        <EmptyState
          icon={<Icon name="search" size={24} />}
          title="页面找不到了"
          description="您访问的页面可能已被移除，或链接已过期。可以返回工作台继续操作。"
          action={
            <div className="misc-btn-row">
              <Link href="/" className="ds-btn ds-btn--primary ds-btn--md">
                返回首页
              </Link>
              <Link href="/advisor" className="ds-btn ds-btn--default ds-btn--md">
                进入工作台
              </Link>
            </div>
          }
        />
        <div className="misc-error-card__foot">AI Hunter · 智能猎头管理系统</div>
      </div>
    </div>
  );
}
