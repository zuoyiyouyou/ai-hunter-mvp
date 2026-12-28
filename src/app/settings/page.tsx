// AI Hunter · /settings 主页
// 内容: 账号信息 + 修改密码 + 模型与通知快捷入口
// 视觉: 设计系统 v2 (PageHeader + Card + DescList + Tag)

import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { Card, CardBody, CardHeader, DescList, PageHeader, Tag } from "@/components/ds";
import { ROLE_LABEL, labelOf } from "@/lib/labels";

export default async function SettingsHomePage() {
  const session = await getSessionFromCookiesAsync();
  // 2026-11-26 strict: 生产环境无有效 HMAC session ⇒ 跳登录 (旧代码用 session! 非空断言, 会 500)
  if (!session) redirect("/login?from=/settings");
  const user = session;

  return (
    <div>
      <PageHeader
        title="设置"
        description="账号信息、模型密钥与通知通道的集中配置"
        breadcrumb={
          <span className="st-crumb">
            <span className="st-crumb__current">设置</span>
            <span className="st-crumb__sep">/</span>
            <span className="st-crumb__current">主页</span>
          </span>
        }
      />

      <div className="st-grid-2">
        <Card>
          <CardHeader title="账号信息" />
          <CardBody>
            <DescList
              columns={1}
              items={[
                { label: "姓名", value: user.name },
                { label: "邮箱", value: user.email || "(未设)" },
                {
                  label: "角色",
                  value: <Tag tone="accent" size="sm">{labelOf(ROLE_LABEL, user.role)}</Tag>,
                },
                { label: "职位", value: user.title || "(未设)" },
              ]}
            />
            <div className="st-mt-4">
              <Link href="/change-password" className="ds-btn ds-btn--primary ds-btn--md">
                修改密码
              </Link>
            </div>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="模型与通知" />
          <CardBody>
            <p className="st-sub st-sub--flush-top">
              配置 LLM 模型 / Key / 飞书通知。所有 AI 工具 (JD 解析 / 简历解析 / 智能推荐 / 智能面试 /
              Offer 决策 / 入职跟进 / 智能查重 / 智能搜索) 共享。
            </p>
            <div className="st-quick-row">
              <Link href="/settings/llm" className="ds-btn ds-btn--default ds-btn--sm">
                模型 &amp; Key
              </Link>
              <Link href="/settings/notifications" className="ds-btn ds-btn--default ds-btn--sm">
                飞书通知
              </Link>
              <Link href="/admin/llm-settings" className="ds-btn ds-btn--ghost ds-btn--sm" target="_blank">
                完整模型管理 →
              </Link>
            </div>
          </CardBody>
        </Card>
      </div>

      <Card className="st-mt-5">
        <CardHeader title="关于设置" />
        <CardBody>
          <ul className="st-about-list">
            <li>左侧为设置分类导航, 灰显的条目尚未开放</li>
            <li>当前可用: 模型 &amp; Key / 飞书通知 / 用户 / 公司信息 / 本地化 / 主题样式 / 系统参数 / 招聘渠道 / 日历 / 邮件模板</li>
            <li>配置调整由管理员或老板执行, 其他角色为只读</li>
          </ul>
        </CardBody>
      </Card>
    </div>
  );
}
