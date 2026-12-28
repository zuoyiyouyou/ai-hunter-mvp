// AI Hunter · Admin AI 安全审计页
// 现状: 安全审计数据源尚未接入, 诚实占位 (不展示虚构的风险/扫描结果)
// 视觉: 设计系统 v2 (ds-* 组件) + pages/admin.css

import { Card, CardBody, EmptyState, PageHeader, StatTile } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";

export default function AdminSecurityPage() {
  return (
    <div className="adm-page adm-stack">
      <PageHeader
        title="AI 安全审计"
        description="安全审计数据源尚未接入 · 暂无真实扫描结果"
      />

      <div className="adm-grid-4">
        <StatTile label="安全评分" value="—" hint="需要接入安全基线数据源" tone="warn" />
        <StatTile label="活跃用户" value="—" hint="需要接入登录审计数据源" tone="neutral" />
        <StatTile label="2FA 启用" value="—" hint="需要接入 2FA 状态数据源" tone="info" />
        <StatTile label="本周登录" value="—" hint="需要接入登录日志数据源" tone="neutral" />
      </div>

      <Card>
        <CardBody>
          <EmptyState
            icon={<Icon name="lock" size={24} />}
            title="安全审计数据源尚未接入"
            description="接入账号登录审计、密码策略与 2FA 状态后，这里会展示真实的安全评分、风险项与异常登录记录。"
          />
        </CardBody>
      </Card>
    </div>
  );
}
