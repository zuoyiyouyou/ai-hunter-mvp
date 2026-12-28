"use client";

// AI Hunter · /tools 入口跳转
// AI 工具集已并入 /advisor 工作台 (单一真值源), /tools 只保留入口:
// 跳转过程中显示简洁加载态, 不做硬跳转。

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { EmptyState } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";

export default function ToolsPage() {
  const router = useRouter();

  useEffect(() => {
    router.replace("/advisor#tools");
  }, [router]);

  return (
    <div className="misc-error-page misc-error-page--panel">
      <div className="misc-error-card">
        <EmptyState
          icon={<Icon name="refresh" size={24} />}
          title="正在打开工作台"
          description="AI 工具集已并入顾问工作台，正在为你跳转…"
        />
      </div>
    </div>
  );
}
