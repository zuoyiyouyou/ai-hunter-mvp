// AI Hunter · Admin Skills 管理页
// 上传 zip skill 包 → 校验安装 → 动态注册进「小有」的 skill 列表
// 视觉: 设计系统 v2 (ds-* 组件) + pages/admin.css

import { PageHeader } from "@/components/ds";
import { SkillsPanel } from "./SkillsPanel";
import { NavTabs, AI_CONFIG_TABS } from "@/components/NavTabs";

export const dynamic = "force-dynamic";

export default function AdminSkillsPage() {
  return (
    <div className="adm-page adm-stack">
      <PageHeader
        title="Skills 管理"
        description="上传 zip 包为「小有」动态注册只读 skill · 可启用/停用、配置角色权限、删除"
      />

      {/* 2026-12-19: 归入「AI 配置」合并入口, 页内 tab 互切 */}
      <NavTabs items={AI_CONFIG_TABS} active="skills" />
      <SkillsPanel />
    </div>
  );
}
