// AI Hunter · /settings/notifications
// 飞书通知开关
// 视觉: 设计系统 v2 (PageHeader + Card + Tag)

import Link from "next/link";
import { Button, Card, CardBody, CardHeader, PageHeader, Tag } from "@/components/ds";

export const dynamic = 'force-dynamic';

export default function SettingsNotificationsPage() {
  return (
    <div>
      <PageHeader
        title="飞书通知"
        description="配置飞书应用通知通道。重要通知与阶段交付完成时，系统自动推送卡片到飞书私聊。"
        breadcrumb={
          <span className="st-crumb">
            <Link href="/settings">设置</Link>
            <span className="st-crumb__sep">/</span>
            <span className="st-crumb__current">飞书通知</span>
          </span>
        }
      />

      <Card>
        <CardHeader title="飞书应用" />
        <CardBody>
          <div className="st-rows">
            <div className="st-row">
              <span className="st-row__label">App ID</span>
              <span className="st-row__value">
                <Tag tone="ok" size="sm">已配置</Tag>
              </span>
            </div>
            <div className="st-row">
              <span className="st-row__label">App Secret</span>
              <span className="st-row__value">
                <Tag tone="ok" size="sm">已配置</Tag>
              </span>
            </div>
            <div className="st-row">
              <span className="st-row__label">接收人</span>
              <span className="st-row__value">
                <Tag tone="ok" size="sm">已配置</Tag>
              </span>
            </div>
            <div className="st-row">
              <span className="st-row__label">推送通道</span>
              <span className="st-row__value">
                <Tag tone="ok" size="sm">已连接</Tag>
              </span>
            </div>
          </div>
        </CardBody>
      </Card>

      <Card className="st-mt-5">
        <CardHeader title="推送规则" />
        <CardBody>
          <div className="st-rows">
            <div className="st-row">
              <span className="st-row__label">重要通知 (决策 / 异常)</span>
              <span className="st-row__value">
                <Tag tone="ok" size="sm">开启</Tag>
              </span>
            </div>
            <div className="st-row">
              <span className="st-row__label">阶段通知 (阶段交付)</span>
              <span className="st-row__value">
                <Tag tone="ok" size="sm">开启</Tag>
              </span>
            </div>
            <div className="st-row">
              <span className="st-row__label">调试记录 (仅内部记录)</span>
              <span className="st-row__value">
                <Tag tone="neutral" size="sm">关闭 (仅内部记录)</Tag>
              </span>
            </div>
            <div className="st-row">
              <span className="st-row__label">AI 工具结果 (JD 解析 / 简历解析 / Offer 决策等)</span>
              <span className="st-row__value">
                <Tag tone="neutral" size="sm">关闭 (在 AI 工具集面板内看)</Tag>
              </span>
            </div>
          </div>
        </CardBody>
      </Card>

      <Card className="st-mt-5">
        <CardHeader
          title="测试推送"
          description="发送一条测试卡片到飞书私聊, 验证通道正常"
        />
        <CardBody>
          <Button variant="default" disabled>
            发送测试推送
          </Button>
        </CardBody>
      </Card>

      <Card className="st-mt-5">
        <CardHeader title="相关功能" />
        <CardBody>
          <div className="st-quick-row">
            <Link href="/settings/llm" className="ds-btn ds-btn--default ds-btn--sm">
              LLM 模型 &amp; Key
            </Link>
            <Link href="/advisor" className="ds-btn ds-btn--ghost ds-btn--sm">
              AI 工具集
            </Link>
          </div>
        </CardBody>
      </Card>
    </div>
  );
}
