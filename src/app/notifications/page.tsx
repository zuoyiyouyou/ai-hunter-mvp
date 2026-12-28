// AI Hunter · P2 通知中心页面 (2026-09-02 M5 P4 P2)
// 路径: /notifications
// 用途: 列出当前用户的 FeishuNotification 记录, 状态 + 类型 + 时间 + 错误
// 鉴权: getSessionFromCookiesAsync (跟其他 admin 页面一致), 未登录跳 /login
// 设计: 设计系统 v2 —— PageHeader + StatTile + Tabs(类型分组) + DataTable(图标列)

import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { PageHeader, StatTile, DataTable, Tag, Tabs, EmptyState, Card, CardBody } from "@/components/ds";
import { Icon, type IconName } from "@/components/ui/Icon";
import { ReminderCenter } from "@/components/ReminderCenter";
import { ManualReminders } from "@/components/ManualReminders";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";

export const dynamic = "force-dynamic";
export const revalidate = 0;

// 通知类型 → 中文名 + 功能图标 (零 emoji)
const TYPE_LABEL: Record<string, { label: string; icon: IconName }> = {
  task_due: { label: "任务截止提醒", icon: "bell" },
  interview_remind: { label: "面试提醒", icon: "calendar" },
  calendar_sync: { label: "日历同步", icon: "sync" },
  post_hire_event: { label: "入职事件", icon: "celebrate" },
  candidate_update: { label: "候选人更新", icon: "user" },
  project_progress: { label: "项目进展", icon: "chart" },
  ai_report: { label: "AI 报告", icon: "robot" },
  okr_alert: { label: "OKR 告警", icon: "target" },
  offer_draft: { label: "Offer 草稿", icon: "file" },
  offer_issued: { label: "Offer 已发出", icon: "send" },
  offer_accepted: { label: "Offer 被接受", icon: "check-circle" },
  offer_invoiced: { label: "Offer 已开票", icon: "clipboard" },
  offer_closed: { label: "Offer 已入职", icon: "check-circle" },
};

const STATUS_TONE: Record<string, "ok" | "danger" | "warn" | "neutral"> = {
  sent: "ok",
  failed: "danger",
  pending: "warn",
  skipped: "neutral",
};

const STATUS_LABEL: Record<string, string> = {
  sent: "已发送",
  failed: "失败",
  pending: "待发送",
  skipped: "已跳过",
};

export default async function NotificationsPage(
  props: {
    searchParams?: Promise<{ type?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  let session;
  try {
    session = await getSessionFromCookiesAsync();
  } catch {
    redirect("/login");
  }

  const activeType = searchParams?.type && TYPE_LABEL[searchParams.type] ? searchParams.type : "";

  // 提醒中心按当前用户所属 workspace 隔离, 取不到时回落到默认 workspace
  const dbUser = session
    ? await (prisma as any).user.findUnique({
        where: { id: session.id },
        select: { workspaceId: true },
      })
    : null;
  const workspaceId: string = dbUser?.workspaceId ?? (await resolveDefaultWorkspaceId());

  // 列出当前 user 的通知 (userId 字段直接匹配, 没 userId 的全 workspace 通知也带上)
  const notifications = await prisma.feishuNotification.findMany({
    where: {
      AND: [
        {
          OR: [
            { userId: session.id },
            { userId: null },  // workspace 级通知
          ],
        },
        ...(activeType ? [{ type: activeType }] : []),
      ],
    },
    orderBy: { createdAt: "desc" },
    take: 50,
  });

  // 统计
  const stats = {
    total: notifications.length,
    sent: notifications.filter((n) => n.status === "sent").length,
    failed: notifications.filter((n) => n.status === "failed").length,
    skipped: notifications.filter((n) => n.status === "skipped").length,
    pending: notifications.filter((n) => n.status === "pending").length,
  };

  // 类型分组 tab (只列出实际出现过的类型)
  const typeCounts = new Map<string, number>();
  for (const n of notifications) {
    typeCounts.set(n.type, (typeCounts.get(n.type) || 0) + 1);
  }
  const tabItems = [
    { key: "all", label: "全部", badge: notifications.length },
    ...Array.from(typeCounts.entries())
      .filter(([type]) => TYPE_LABEL[type])
      .map(([type, count]) => ({
        key: type,
        label: TYPE_LABEL[type].label,
        badge: count,
      })),
  ];

  return (
    <div className="ai-page">
      <PageHeader
        title={
          <span className="ntf-title">
            <Icon name="bell" size={20} />
            通知中心
          </span>
        }
        description={`${session?.name} · 最近 50 条 · 提醒中心 + 通知记录`}
      />

      <div className="ai-stack">
        {/* 报表优化项 11: 7 类业务提醒聚合 (对齐品聘「提醒中心」) */}
        <ReminderCenter workspaceId={workspaceId} />

        {/* 品聘借鉴第 3 项: 手动提醒 (自建 / 指派同事, 与上面 7 类自动提醒互补) */}
        <ManualReminders workspaceId={workspaceId} currentUserId={session.id} role={session.role} />

        {/* 统计条 */}
        <div className="ai-stat-row">
          <StatTile label="总数" value={stats.total} />
          <StatTile label="已发送" value={stats.sent} tone="ok" />
          <StatTile label="失败" value={stats.failed} tone="danger" />
          <StatTile label="跳过" value={stats.skipped} />
          <StatTile label="待发送" value={stats.pending} tone="warn" />
        </div>

        {/* 类型分组 */}
        {notifications.length > 0 && (
          <Tabs
            items={tabItems}
            active={activeType || "all"}
            render={(item) => (
              <Link
                href={item.key === "all" ? "/notifications" : `/notifications?type=${item.key}`}
                className="ai-tab-link"
                aria-current={(activeType || "all") === item.key ? "page" : undefined}
              >
                <span>{item.label}</span>
                {item.badge != null && <span className="ds-tabs__badge">{item.badge}</span>}
              </Link>
            )}
          />
        )}

        {notifications.length === 0 ? (
          <Card>
            <CardBody>
              <EmptyState
                icon={<Icon name="inbox" size={24} />}
                title="暂无通知记录"
                description="任务截止提醒每日扫描后写入这里。"
              />
            </CardBody>
          </Card>
        ) : (
          <DataTable
            minWidth={960}
            head={
              <>
                <th>类型</th>
                <th>内容</th>
                <th>状态</th>
                <th>时间</th>
                <th>错误</th>
                <th>操作</th>
              </>
            }
            footer={`共 ${notifications.length} 条`}
          >
            {notifications.map((n) => {
              const typeInfo = TYPE_LABEL[n.type] ?? { label: n.type, icon: "bell" as IconName };
              let payload: any = {};
              try { payload = JSON.parse(n.payload); } catch { /* ignore */ }
              const payloadEntries = Object.entries(payload).slice(0, 3);
              return (
                <tr key={n.id}>
                  <td data-label="类型">
                    <span className="ntf-type">
                      <Icon name={typeInfo.icon} size={16} />
                      {typeInfo.label}
                    </span>
                  </td>
                  <td data-label="内容" className="ai-cell-sub ai-cell-wrap">
                    {payloadEntries.length > 0 ? (
                      <div className="ntf-payload">
                        {payloadEntries.map(([k, v]) => (
                          <div key={k}>
                            <b>{k}</b>: {String(v).slice(0, 100)}
                          </div>
                        ))}
                        <div className="ntf-receiver">
                          接收者: {n.userId || "全员"}
                          {n.feishuMsgId ? ` · 消息 ${n.feishuMsgId.slice(0, 16)}` : ""}
                        </div>
                      </div>
                    ) : (
                      <span>
                        接收者: {n.userId || "全员"}
                        {n.feishuMsgId ? ` · 消息 ${n.feishuMsgId.slice(0, 16)}` : ""}
                      </span>
                    )}
                  </td>
                  <td data-label="状态">
                    <Tag tone={STATUS_TONE[n.status] || "neutral"} size="sm">
                      {STATUS_LABEL[n.status] ?? n.status}
                    </Tag>
                  </td>
                  <td data-label="时间" className="ai-cell-sub">
                    {new Date(n.createdAt).toLocaleString("zh-CN")}
                  </td>
                  <td data-label="错误">
                    {n.errorMsg ? (
                      <span className="ntf-error">
                        <Icon name="alert" size={14} />
                        {n.errorMsg}
                      </span>
                    ) : (
                      <span className="ai-cell-muted">—</span>
                    )}
                  </td>
                  <td data-label="操作">
                    {n.type === "task_due" && payload.taskId ? (
                      <Link
                        href={`/tasks?status=${n.status === "sent" ? "IN-PROCESS" : "NEEDS-ACTION"}`}
                        className="ai-link"
                      >
                        查看 →
                      </Link>
                    ) : (
                      <span className="ai-cell-muted">—</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </DataTable>
        )}
      </div>
    </div>
  );
}
