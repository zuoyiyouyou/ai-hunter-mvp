// AI Hunter · /settings/report
// 报表设置：报表模块入口、统一统计口径说明与自动提醒入口（纯说明与导航页，无表单、无写操作）
// 口径文案与 /reports 下各报表页现有口径保持一致
// 设计：设计系统 v2（PageHeader + Card + Link 按钮），不写内联 style

import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { Card, CardBody, CardHeader, PageHeader, Tag } from "@/components/ds";

export const dynamic = "force-dynamic";

/** 报表模块入口（链接按钮） */
const REPORT_LINKS: { href: string; label: string }[] = [
  { href: "/reports", label: "报表中心" },
  { href: "/reports/team", label: "员工业务统计" },
  { href: "/reports/projects", label: "项目统计" },
  { href: "/reports/hiring", label: "面试与 Offer" },
  { href: "/reports/finance", label: "财务汇总" },
  { href: "/reports/recommend", label: "推荐统计" },
  { href: "/reports/forecast", label: "业绩预测" },
  { href: "/reports/clients", label: "客户业绩" },
  { href: "/reports/targets", label: "目标完成" },
  { href: "/reports/talent", label: "人才分布" },
  { href: "/reports/efficiency", label: "效率分析" },
  { href: "/reports/outcome", label: "淘汰与拒接" },
  { href: "/reports/notes", label: "备注统计" },
  { href: "/settings/report-templates", label: "报告模板" },
  { href: "/advisor/okr", label: "OKR（目标录入）" },
  { href: "/notifications", label: "提醒中心" },
];

/** 统一统计口径分组 */
const SCOPE_GROUPS: { title: string; items: string[] }[] = [
  {
    title: "查看范围与权限",
    items: [
      "查看范围分为全量 / 团队（自己 + 下级）/ 我的，按角色可用范围限制；服务端校验，越权回落默认范围。",
    ],
  },
  {
    title: "推荐与面试",
    items: [
      "推荐数 = Recommendation 记录数（按 sentById 归属；月 / 季按 sentAt 落期）。",
      "面试场次 = Interview 场次（不含 cancelled；月 / 季按 scheduledAt 落期；轮次 round：1 = 初试、2 = 复试、3 = 终试、其余 = 其他）。",
      "面试通过 = 状态 completed 且 recommendation 为 yes / strong-yes。",
    ],
  },
  {
    title: "Offer 与入职",
    items: [
      "Offer = Offer 记录数；已发出 = 排除 draft；已接受 = accepted / invoiced；录用失败 / 已关闭 = closed。",
      "入职 = ProjectCandidate 阶段为 hired / onJob / placed / left 或已填入职日期（admin / 月 / 季按 onboardDate 落期）。",
      "通过保证期 / 未通过保证期 = ProjectCandidate.outcome 为 passed_probation / failed_probation。",
      "逾期未入职 = Offer 已接受、预计上班日期（startDate）已过且尚未入职。",
    ],
  },
  {
    title: "财务与回款",
    items: [
      "回款 = 已到款发票金额（paid，paidAmount 优先，否则 amount；按 paidAt 落期；员工维度优先按 InvoiceAllocation 分配，无分配则归申请顾问）。",
      "未到款 = 已开票未收款（issued）；逾期未到款 = issued 且 dueDate 早于今天。",
      "退款 = 已到款发票的 refundAmount；全部退款 = 退款金额 >= 实收，否则部分退款。",
      "业绩分配未申请发票 = Offer 已接受 / 已开票但未关联任何发票（无主发票且无发票关联记录）。",
    ],
  },
  {
    title: "预测与目标",
    items: [
      "业绩预测 = 已发出及之后的 Offer：承诺费用 fee 优先，否则 年薪 × 费率；已入职 100%、已接受 / 已开票 80%、已发出 50% 加权。",
      "目标完成率 = OKR 模块 Okr.progress 折算（已归档不参与）。",
    ],
  },
  {
    title: "客户维度",
    items: [
      "客户维度包含在招项目 / 推荐 / 面试 / Offer / 入职 / 已开票 / 已回款 / 逾期未回款 / 合同到期。",
    ],
  },
];

export default async function SettingsReportPage() {
  const me = await getSessionFromCookiesAsync();
  if (!me) redirect("/login?from=/settings/report");

  return (
    <div className="misc-page ds-page">
      <PageHeader title="报表设置" description="报表入口与统一统计口径说明" />

      <div className="ai-stack">
        <Card>
          <CardHeader title="报表入口" description="进入各报表页、报告模板与目标录入" />
          <CardBody>
            <div className="ai-row">
              {REPORT_LINKS.map((it) => (
                <Link
                  key={it.href}
                  href={it.href}
                  className="ds-btn ds-btn--default ds-btn--sm"
                >
                  {it.label}
                </Link>
              ))}
            </div>
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="统一统计口径"
            description="各报表页的指标定义，数据按工作区隔离"
          />
          <CardBody>
            <div className="ai-stack">
              {SCOPE_GROUPS.map((group) => (
                <div key={group.title} className="ai-stack ai-stack--tight">
                  <Tag tone="accent" size="sm">
                    {group.title}
                  </Tag>
                  <ul className="ai-stack ai-stack--tight">
                    {group.items.map((line, idx) => (
                      <li key={idx} className="ai-muted">
                        {line}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="自动提醒" description="入职后跟进提醒由定时任务统一执行" />
          <CardBody>
            <div className="ai-stack">
              <div className="ai-muted">
                保证期到期 / 逾期未入职的飞书提醒每天 09:10 由定时任务（post-hire-reminders）执行，聚合入口在提醒中心。
              </div>
              <div className="ai-row">
                <Link
                  href="/notifications"
                  className="ds-btn ds-btn--default ds-btn--sm"
                >
                  提醒中心
                </Link>
                <Link
                  href="/post-hire/summary"
                  className="ds-btn ds-btn--default ds-btn--sm"
                >
                  入职后汇总
                </Link>
              </div>
            </div>
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
