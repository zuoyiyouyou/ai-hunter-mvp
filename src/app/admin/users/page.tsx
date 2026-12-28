// AI Hunter · /admin/users 重定向 (v0.7.7.10.1)
// 之前 /admin/users 404, 修法: redirect 到 /admin (主页含用户管理 UserEditPanel)
// v0.7.7 admin 重构后, 用户管理集成在 /admin 主页 (不是单独子页)

import { redirect } from "next/navigation";

export default function AdminUsersPage() {
  redirect("/admin");
}
