// AI Hunter · Admin 项目详情页 (已合并)
// 路径: /admin/projects/[id]
// 2026-12-15: 内容并入 /advisor/projects/[id] (唯一项目详情页), 这里只做 307 跳转。

import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default async function AdminProjectDetailRedirect(props: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await props.params;
  redirect(`/advisor/projects/${encodeURIComponent(id)}`);
}
