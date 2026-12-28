"use client";

// AI Hunter · 「岗位适配排序」行内「加入本项目」按钮 (2026-12-14)
//
// 外部 Agent 12-14 反馈: 「岗位适配排序-全库」里每行来源只显示「库内未加入」标签,
// **没有「加入」按钮** ⇒ 这一步卡住, 加不进去。
//
// 这个 wrapper 的作用: fit/page.tsx 是 server component, 而加入动作需要 client 侧
// (fetch + 刷新)。刷新用 router.refresh() —— 本页是 force-dynamic, refresh 一定会
// 重新跑 server 组件, 排序与计数都会更新。

import { useCallback } from "react";
import { useRouter } from "next/navigation";
import { AddToProjectButton } from "@/components/AddToProjectButton";

export function AddToThisProjectButton({
  candidateId,
  candidateName,
  projectId,
  projectTitle,
  label = "加入",
}: {
  candidateId: string;
  candidateName?: string;
  projectId: string;
  projectTitle?: string;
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
      projectId={projectId}
      projectTitle={projectTitle}
      onDone={handleDone}
      variant="default"
      size="sm"
      label={label}
    />
  );
}
