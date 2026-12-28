"use client";

// AI Hunter · 候选人详情页「加入项目」入口 (2026-12-14)
//
// 维护者 12-14: 「以这位为例, 两个页面都没有 加入项目 的按钮」
// 详情页原先只有「已加入 N 个项目」这个**数字**, 没有任何可点的东西。
//
// 这个 wrapper 的作用: 详情页是 server component, 而「加入项目」需要 client 侧
// (弹窗 + fetch)。这里把「成功后刷新页面」的逻辑收在 client 里, server 页只管渲染。
//
// 刷新方式用 router.refresh() 而不是 server 的 revalidate():
//   - 本页是 force-dynamic, refresh 一定会重新跑 server 组件, 计数与项目进度都会更新;
//   - revalidate() 在 server component 里传给 client 回调, 类型上是 () => void,
//     但语义上会清整棵路由缓存, 没必要 —— 而且维护者上一个改动 (导航重排)
//     刚部署完, 别把缓存搅乱。

import { useCallback } from "react";
import { useRouter } from "next/navigation";
import { AddToProjectButton } from "@/components/AddToProjectButton";

export function AddToProjectInline({
  candidateId,
  candidateName,
  variant = "primary",
  size = "sm",
  label = "加入项目",
}: {
  candidateId: string;
  candidateName?: string;
  variant?: "default" | "primary" | "ghost";
  size?: "sm" | "md";
  label?: string;
}) {
  const router = useRouter();
  const handleDone = useCallback(() => {
    router.refresh();
  }, [router]);

  return (
    <AddToProjectButton
      candidateId={candidateId}
      candidateName={candidateName}
      onDone={handleDone}
      variant={variant}
      size={size}
      label={label}
    />
  );
}
