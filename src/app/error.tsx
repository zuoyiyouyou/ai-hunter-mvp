"use client";

// AI Hunter · 路由级错误页
// 给终端用户看的友好提示: 不出现任何技术实现细节。

import { useEffect } from "react";
import Link from "next/link";
import { Button, EmptyState } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";

export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    // 上报到自建 error 监控 (/api/error → ErrorLog → 高频时推飞书 P1)
    console.error("[AI Hunter Error]", error);
    fetch("/api/error", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        level: "error",
        source: "client",
        message: error?.message || "Unknown error",
        stack: error?.stack?.slice(0, 4000),
        url: typeof window !== "undefined" ? window.location.href : undefined,
        userAgent: typeof navigator !== "undefined" ? navigator.userAgent : undefined,
      }),
    }).catch((e) => {
      // 上报失败不抛 (不能因为监控加重主问题)
      console.error("[AI Hunter] 上报失败:", e);
    });
  }, [error]);

  return (
    <div className="misc-error-page misc-error-page--panel">
      <div className="misc-error-card">
        <EmptyState
          icon={<Icon name="alert" size={24} />}
          title="出现了一点小问题"
          description="页面加载时遇到了意外错误，工程师已收到通知。可以重试，或返回首页继续操作。"
          action={
            <div className="misc-btn-row">
              <Button variant="primary" size="md" onClick={() => reset()}>
                重试
              </Button>
              <Link href="/" className="ds-btn ds-btn--default ds-btn--md">
                返回首页
              </Link>
            </div>
          }
        />
        {error.digest ? (
          <div className="misc-error-card__digest">错误 ID: {error.digest}</div>
        ) : null}
        <div className="misc-error-card__foot">AI Hunter · 智能猎头管理系统</div>
      </div>
    </div>
  );
}
