// AI Hunter · Admin AI 配置向导页
// 现状: 权限/模块配置生成能力尚未接入, 诚实占位
// 视觉: 设计系统 v2 (ds-* 组件) + pages/admin.css

import { Card, CardBody, EmptyState, PageHeader } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { NavTabs, AI_CONFIG_TABS } from "@/components/NavTabs";

export default function AdminAIWizardPage() {
  return (
    <div className="adm-page adm-stack">
      <PageHeader
        title="AI 配置向导"
        description="用自然语言生成权限与模块配置建议（即将上线）"
      />

      {/* 2026-12-19: 归入「AI 配置」合并入口, 页内 tab 互切 */}
      <NavTabs items={AI_CONFIG_TABS} active="wizard" />

      <Card>
        <CardBody>
          <EmptyState
            icon={<Icon name="sparkles" size={24} />}
            title="AI 配置向导即将上线"
            description="当前尚未接入实际的权限与模块配置生成能力。可先到「模型与 Key」或「Skills」管理已接入的配置。"
          />
        </CardBody>
      </Card>
    </div>
  );
}
