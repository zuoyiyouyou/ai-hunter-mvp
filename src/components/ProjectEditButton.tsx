"use client";

// AI Hunter · 「编辑项目」入口按钮 (2026-12-14)
//
// 背景: 生产反馈「项目缺少编辑入口」—— PATCH /api/advisor/projects/[id] 早就可用,
//   但没有任何界面调用它。按钮只负责跳转到 /advisor/projects/[id]/edit,
//   表单与保存逻辑都在那个页面里, 这里不重复实现。
// 用 router.push 而不是 <Link>: 与详情页头部其它操作用同一套设计系统 Button。
//
// 2026-12-14 (晚): 维护者「职位详情页好像没有编辑入口」→ 顺查发现
//   岗位适配排序页 / 项目 Pipeline 页 / 项目看板页 三处确实都没有编辑入口,
//   于是把这个组件从详情页目录提到 components/ 共享, 四处复用同一实现
//   (不要各写一份 <Link>, 否则文案/跳转目标/权限口径迟早走散)。
//
// ⚠️ 不要按角色隐藏这个按钮: canManage 排除 admin, 而后端 checkProjectEditor
//   **明确允许 admin**。照 canManage 藏, 维护者本人就又看不到入口。

import { useRouter } from "next/navigation";
import { Button } from "@/components/ds";

export function ProjectEditButton({
  projectId,
  size = "md",
  label = "编辑项目",
}: {
  projectId: string;
  /** 页头用 sm 链接时保持一致; 详情页主操作区用默认 md */
  size?: "sm" | "md";
  label?: string;
}) {
  const router = useRouter();
  return (
    <Button
      variant="default"
      size={size}
      onClick={() => router.push(`/advisor/projects/${encodeURIComponent(projectId)}/edit`)}
    >
      {label}
    </Button>
  );
}
