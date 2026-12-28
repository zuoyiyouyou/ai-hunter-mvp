// AI Hunter · 项目 5 列看板页面 (已合并)
// 路径: /projects/[id]/kanban
// 2026-12-15: 与 10 列 Pipeline 重复, 并入 /advisor/projects/[id]/pipeline, 这里只做 307 跳转。

import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default async function KanbanRedirect(props: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await props.params;
  redirect(`/advisor/projects/${encodeURIComponent(id)}/pipeline`);
}
